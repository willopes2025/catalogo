import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { eq, sql } from 'drizzle-orm';
import type { Acao, ChaveModulo } from '@aritana/regras';
import { DB, type Db } from './db.module';
import { grupos, pessoas, usuarios } from '../db/schema';

export interface UsuarioLogado {
  id: string;
  nome: string;
  email: string;
  grupo: string;
  permissoes: Record<string, string[]>;
}

const CHAVE_PUBLICO = 'publico';
const CHAVE_PERMISSAO = 'permissao';

/** Rota do portal da representante: exige o token do portal (não o da equipe). */
const CHAVE_PORTAL = 'portal';
export const RotaPortal = () => SetMetadata(CHAVE_PORTAL, true);
export interface RepresentanteLogada {
  tipo: 'portal';
  rep: string;
  nome: string;
  /** Quando a sessão foi criada (segundos); o portal renova sozinho a sessão antiga de quem continua usando. */
  emitidaEm?: number;
}
export const Representante = createParamDecorator((_: unknown, ctx: ExecutionContext): RepresentanteLogada => ctx.switchToHttp().getRequest().representante);

/** Rota aberta, sem login (ex.: link do pedido da representante). */
export const Publico = () => SetMetadata(CHAVE_PUBLICO, true);
/** Exige permissão no módulo para a ação. */
export const Permissao = (modulo: ChaveModulo, acao: Acao) => SetMetadata(CHAVE_PERMISSAO, { modulo, acao });
/**
 * Basta ter UMA das permissões (para listas de apoio usadas em várias telas: locais de estoque, atendentes,
 * funis, formulários...). Sem isso, um setor com acesso só a "Pedidos" não conseguia nem escolher o estoque.
 */
const CHAVE_ALGUMA = 'permissao_alguma';
export const PermissaoAlguma = (...opcoes: [ChaveModulo, Acao][]) => SetMetadata(CHAVE_ALGUMA, opcoes);

export const Usuario = createParamDecorator((_: unknown, ctx: ExecutionContext): UsuarioLogado => ctx.switchToHttp().getRequest().usuario);

export function temPermissao(p: Record<string, string[]>, modulo: string, acao: string): boolean {
  const todos = p['*'] ?? [];
  // "Minha mesa" virou módulo próprio: grupo que ainda não tem a linha dela segue o "Início", como antes.
  const doModulo = p[modulo] ?? (modulo === 'mesa' ? p.inicio : undefined) ?? [];
  return todos.includes('*') || todos.includes(acao) || doModulo.includes('*') || doModulo.includes(acao);
}

/** `quem` tem todas as permissões de `pedidas`? (para ninguém dar a outro mais do que tem) */
export function contemPermissoes(quem: Record<string, string[]>, pedidas: Record<string, string[]>): boolean {
  for (const [modulo, acoes] of Object.entries(pedidas)) {
    for (const a of acoes) {
      if (modulo === '*' || a === '*') {
        if (!(quem['*'] ?? []).includes('*') && !(modulo !== '*' && (quem[modulo] ?? []).includes('*'))) return false;
      } else if (!temPermissao(quem, modulo, a)) return false;
    }
  }
  return true;
}

interface Atual {
  ativo: boolean;
  senhaProvisoria: boolean;
  nome: string;
  grupo: string;
  permissoes: Record<string, string[]>;
  lidoEm: number;
}
/** Situação atual de cada usuário, relida do banco a cada 30 s (ou na hora, quando um usuário ou grupo muda). */
const cache = new Map<string, Atual>();
export const invalidarSessoes = () => cache.clear();

/** Presença: grava no banco no máximo uma vez por minuto por usuário. */
const presencaGravadaEm = new Map<string, number>();
const MINUTO = 60_000;
/** Depois de 30 min sem falar com o servidor, a próxima chamada abre uma sessão nova. */
export const SESSAO_PARADA_MS = 30 * MINUTO;
export const esquecerPresenca = (id: string) => presencaGravadaEm.delete(id);

/** Rotas liberadas enquanto a senha provisória não é trocada. */
const LIVRES_COM_SENHA_PROVISORIA = ['/api/auth/eu', '/api/auth/trocar-senha'];

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly reflector: Reflector, @Inject(DB) private readonly db: Db) {}

  private async atual(id: string): Promise<Atual | null> {
    const c = cache.get(id);
    if (c && Date.now() - c.lidoEm < 30_000) return c;
    const [r] = await this.db
      .select({ ativo: usuarios.ativo, senhaProvisoria: usuarios.senhaProvisoria, nome: usuarios.nome, grupo: grupos.nome, permissoes: grupos.permissoes })
      .from(usuarios)
      .innerJoin(grupos, eq(grupos.id, usuarios.grupoId))
      .where(eq(usuarios.id, id));
    if (!r) {
      cache.delete(id);
      return null;
    }
    const v = { ...r, lidoEm: Date.now() };
    cache.set(id, v);
    return v;
  }

  private marcarPresenca(id: string) {
    const agora = Date.now();
    if (agora - (presencaGravadaEm.get(id) ?? 0) < MINUTO) return;
    presencaGravadaEm.set(id, agora);
    const parada = new Date(agora - SESSAO_PARADA_MS);
    this.db
      .update(usuarios)
      .set({
        sessaoInicioEm: sql`case when ${usuarios.ultimaAtividadeEm} is null or ${usuarios.ultimaAtividadeEm} < ${parada} or ${usuarios.sessaoInicioEm} is null then now() else ${usuarios.sessaoInicioEm} end`,
        ultimaAtividadeEm: sql`now()`,
      })
      .where(eq(usuarios.id, id))
      .catch(() => presencaGravadaEm.delete(id));
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const alvo = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(CHAVE_PUBLICO, alvo)) return true;

    const req = ctx.switchToHttp().getRequest();
    const [tipo, token] = String(req.headers.authorization ?? '').split(' ');
    if (tipo !== 'Bearer' || !token) throw new UnauthorizedException('Faça login para continuar.');
    let doToken: UsuarioLogado & { tipo?: string; rep?: string };
    try {
      doToken = this.jwt.verify(token);
    } catch {
      throw new UnauthorizedException('Sessão expirada. Faça login de novo.');
    }
    const rotaPortal = this.reflector.getAllAndOverride<boolean>(CHAVE_PORTAL, alvo);
    if (rotaPortal) {
      if (doToken.tipo !== 'portal' || !doToken.rep) throw new UnauthorizedException('Entre pelo portal da representante.');
      const [p] = await this.db.select({ status: pessoas.status, tipo: pessoas.tipo, nome: pessoas.nome }).from(pessoas).where(eq(pessoas.id, doToken.rep));
      if (!p || p.tipo !== 'representante' || ['inativo', 'recusado'].includes(p.status)) throw new UnauthorizedException('Seu acesso ao portal está desativado. Fale com a Aritana.');
      req.representante = { tipo: 'portal', rep: doToken.rep, nome: p.nome, emitidaEm: (doToken as { iat?: number }).iat } satisfies RepresentanteLogada;
      return true;
    }
    // Token do portal não abre as telas da equipe.
    if (doToken.tipo === 'portal' || !doToken.id) throw new UnauthorizedException('Faça login para continuar.');
    // Usuário desativado perde o acesso na hora; mudança de grupo vale sem precisar sair e entrar.
    const a = await this.atual(doToken.id);
    if (!a || !a.ativo) throw new UnauthorizedException('Seu acesso foi desativado. Fale com a gerência.');
    req.usuario = { id: doToken.id, email: doToken.email, nome: a.nome, grupo: a.grupo, permissoes: a.permissoes } satisfies UsuarioLogado;
    const caminho = String(req.originalUrl ?? req.url ?? '').split('?')[0];
    if (caminho !== '/api/auth/sair') this.marcarPresenca(doToken.id);
    if (a.senhaProvisoria && !LIVRES_COM_SENHA_PROVISORIA.includes(caminho)) {
      throw new ForbiddenException({ mensagem: 'Troque a senha provisória antes de continuar.', trocarSenha: true });
    }

    const exigida = this.reflector.getAllAndOverride<{ modulo: string; acao: string }>(CHAVE_PERMISSAO, alvo);
    if (exigida && !temPermissao(req.usuario.permissoes, exigida.modulo, exigida.acao)) {
      throw new ForbiddenException('Você não tem permissão para esta ação.');
    }
    const alguma = this.reflector.getAllAndOverride<[string, string][]>(CHAVE_ALGUMA, alvo);
    if (alguma && !alguma.some(([m, a]) => temPermissao(req.usuario.permissoes, m, a))) {
      throw new ForbiddenException('Você não tem permissão para esta ação.');
    }
    return true;
  }
}
