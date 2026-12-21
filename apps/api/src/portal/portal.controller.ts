import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Inject, Logger, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ConfiguracoesService } from '../configuracoes/configuracoes.service';
import { disponivelParaPedido, filtrosCatalogo, RegrasCatalogo } from './catalogo-regras';
import { situacaoPagamento } from '../financeiro/situacao-pagamento';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, Publico, Representante, RotaPortal, Usuario, type RepresentanteLogada, type UsuarioLogado } from '../comum/auth';
import { validar } from '../comum/validacao';
import { cpfValido, soDigitos } from '../comum/documentos';
import { Limitador } from '../comum/limitador';
import { AuditoriaService } from '../comum/auditoria.service';
import { EmailService } from '../integracoes/email.service';
import { AsaasService } from '../integracoes/asaas.service';
import { MaletasService, hoje } from '../maletas/maletas.service';
import { PontosService } from '../pontos/pontos.service';
import { DistribuicaoService } from '../crm/distribuicao.service';
import { AgendaService } from '../agenda/agenda.service';
import { PedidosLinkService } from '../catalogo/pedidos.service';
import { PushService } from './push.service';
import { normalizarBusca } from '../comum/busca-nome';
import { EnvioDocumentoService } from '../documentos/envio-documento.service';
import { acertos, catalogoEscolhas, categorias, crmContatos, crmFunis, crmLeads, documentos, locaisEstoque, maletas, niveis, pedidosPecas, pessoas, portalAcessos, premios, produtos, resgates, saldos, titulos } from '../db/schema';

const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');
const pedidosDeCodigo = new Limitador(5, 30 * 60_000, 'Muitos pedidos de código.');
const tentativasPorIp = new Limitador(30, 15 * 60_000, 'Muitas tentativas.');
const pedidosAvulsosPorIp = new Limitador(15, 60 * 60_000, 'Muitos pedidos deste aparelho. Tente de novo mais tarde ou fale com a Aritana.');

/**
 * Portal da representante (abre no celular e pode ser instalado como app).
 * Entrada: CPF + código de 6 dígitos enviado ao e-mail do cadastro, ou link de acesso que a matriz manda pelo WhatsApp.
 * A representante só enxerga os próprios dados; nunca custo, nem dados de outras pessoas.
 */
@Controller('portal')
export class PortalController {
  private readonly log = new Logger('Portal');
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jwt: JwtService,
    private readonly email: EmailService,
    private readonly asaas: AsaasService,
    private readonly maletasSvc: MaletasService,
    private readonly auditoria: AuditoriaService,
    private readonly pontosSvc: PontosService,
    private readonly distribuicao: DistribuicaoService,
    private readonly agenda: AgendaService,
    private readonly pedidosLink: PedidosLinkService,
    private readonly push: PushService,
    private readonly envio: EnvioDocumentoService,
    private readonly config: ConfiguracoesService,
  ) {}

  private sessao(p: { id: string; nome: string }) {
    return { token: this.jwt.sign({ tipo: 'portal', rep: p.id, nome: p.nome }, { expiresIn: '30d' }), nome: p.nome };
  }

  // ───── Entrada ─────

  @Publico()
  @Post('entrar')
  async entrar(@Body() body: unknown, @Req() req: Request) {
    const d = validar(z.object({ login: z.string().trim().min(3).max(120).optional(), cpf: z.string().optional() }), body);
    const login = (d.login ?? d.cpf ?? '').trim();
    tentativasPorIp.usar(req.ip ?? '?');
    pedidosDeCodigo.usar(login.toLowerCase());
    const p = await this.consultoraPorLogin(login);
    // Resposta sempre igual (exista ou não o cadastro, funcione ou não o envio),
    // para ninguém descobrir pelo formulário quem é consultora da Aritana.
    const generica = { enviado: true, mensagem: 'Se o cadastro existir, mandamos um código de 6 números no seu WhatsApp (ou no e-mail, se não houver WhatsApp no cadastro).' };
    if (!p || ['inativo', 'recusado'].includes(p.status) || (!p.telefone1 && !p.email)) return generica;
    const codigo = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db.insert(portalAcessos).values({ pessoaId: p.id, tipo: 'codigo', hash: sha256(`${p.id}:${codigo}`), expiraEm: new Date(Date.now() + 15 * 60_000) });
    try {
      if (p.telefone1) {
        // WhatsApp primeiro; se não sair (sem número ligado no CRM, celular desconectado), vai por e-mail.
        const foi = await this.envio
          .whatsapp(p.id, p.telefone1, p.nome, `Seu código de acesso ao app da Aritana é: *${codigo}*\n\nEle vale por 15 minutos. Não passe este código para ninguém.`)
          .then(() => true)
          .catch((e) => (this.log.warn(`Código do portal pelo WhatsApp não saiu (${p.id}): ${(e as Error).message}`), false));
        if (foi || !p.email) return generica;
      }
      const r = await this.email.enviar(p.email!, 'Seu código de acesso · Aritana', `Olá, ${p.nome.split(' ')[0]}!\n\nSeu código para entrar no portal da Aritana é: ${codigo}\nEle vale por 15 minutos.`);
      if (r.simulado && process.env.NODE_ENV !== 'production') return { ...generica, codigoDev: codigo };
    } catch (e) {
      this.log.warn(`Código do portal não enviado para a consultora ${p.id}: ${(e as Error).message}`);
    }
    return generica;
  }

  /** Consultora pelo e-mail (sem diferença de maiúsculas) ou pelo CPF. */
  private async consultoraPorLogin(login: string) {
    const cpf = soDigitos(login);
    const porEmail = login.includes('@');
    if (!porEmail && !cpfValido(cpf)) return null;
    const lista = await this.db
      .select()
      .from(pessoas)
      .where(and(eq(pessoas.tipo, 'representante'), porEmail ? sql`lower(${pessoas.email}) = ${login.toLowerCase()}` : eq(pessoas.documento, cpf)))
      .orderBy(sql`${pessoas.status} = 'ativo' desc`)
      .limit(1);
    return lista[0] ?? null;
  }

  @Publico()
  @Post('confirmar')
  async confirmar(@Body() body: unknown, @Req() req: Request) {
    const d = validar(z.object({ login: z.string().optional(), cpf: z.string().optional(), codigo: z.string().regex(/^\d{6}$/, 'O código tem 6 números') }), body);
    tentativasPorIp.usar(req.ip ?? '?');
    const p = await this.consultoraPorLogin((d.login ?? d.cpf ?? '').trim());
    if (!p) throw new BadRequestException('Código incorreto ou vencido.');
    const [a] = await this.db
      .select()
      .from(portalAcessos)
      .where(and(eq(portalAcessos.pessoaId, p.id), eq(portalAcessos.tipo, 'codigo'), isNull(portalAcessos.usadoEm), gt(portalAcessos.expiraEm, new Date())))
      .orderBy(desc(portalAcessos.criadoEm))
      .limit(1);
    if (!a || a.tentativas >= 5) throw new BadRequestException('Código incorreto ou vencido. Peça um novo.');
    const ok = timingSafeEqual(Buffer.from(a.hash, 'hex'), Buffer.from(sha256(`${p.id}:${d.codigo}`), 'hex'));
    if (!ok) {
      await this.db.update(portalAcessos).set({ tentativas: a.tentativas + 1 }).where(eq(portalAcessos.id, a.id));
      throw new BadRequestException('Código incorreto.');
    }
    await this.db.update(portalAcessos).set({ usadoEm: new Date() }).where(eq(portalAcessos.id, a.id));
    await this.auditoria.registrar({ acao: 'entrar_portal', entidade: 'pessoa', entidadeId: p.id, dados: { via: 'codigo', ip: req.ip } });
    return this.sessao(p);
  }

  /** Link de acesso enviado pela matriz (vale 7 dias, uso único). */
  @Publico()
  @Post('link/:token')
  async porLink(@Param('token') token: string, @Req() req: Request) {
    tentativasPorIp.usar(req.ip ?? '?');
    if (!/^[A-Za-z0-9_-]{30,60}$/.test(token)) throw new NotFoundException('Link inválido.');
    const [a] = await this.db.select().from(portalAcessos).where(and(eq(portalAcessos.hash, sha256(token)), eq(portalAcessos.tipo, 'link')));
    if (!a || a.usadoEm || a.expiraEm < new Date()) throw new BadRequestException('Este link já foi usado ou venceu. Entre com o seu CPF ou peça um link novo à Aritana.');
    const [p] = await this.db.select().from(pessoas).where(eq(pessoas.id, a.pessoaId));
    if (!p || ['inativo', 'recusado'].includes(p.status)) throw new ForbiddenException('Acesso desativado. Fale com a Aritana.');
    await this.db.update(portalAcessos).set({ usadoEm: new Date() }).where(eq(portalAcessos.id, a.id));
    await this.auditoria.registrar({ acao: 'entrar_portal', entidade: 'pessoa', entidadeId: p.id, dados: { via: 'link', ip: req.ip } });
    return this.sessao(p);
  }

  /** Matriz gera o link de acesso para mandar pelo WhatsApp. */
  @Post('gerar-link/:pessoaId')
  @Permissao('rede', 'editar')
  async gerarLink(@Usuario() u: UsuarioLogado, @Param('pessoaId', ParseUUIDPipe) pessoaId: string) {
    const [p] = await this.db.select().from(pessoas).where(and(eq(pessoas.id, pessoaId), eq(pessoas.tipo, 'representante')));
    if (!p) throw new NotFoundException('Representante não encontrada.');
    const token = randomBytes(30).toString('base64url');
    await this.db.insert(portalAcessos).values({ pessoaId, tipo: 'link', hash: sha256(token), expiraEm: new Date(Date.now() + 7 * 86_400_000), criadoPor: u.id });
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'gerar_link_portal', entidade: 'pessoa', entidadeId: pessoaId });
    return { token, caminho: `/portal/entrar/${token}`, telefone: p.telefone1, nome: p.nome };
  }

  // ───── App do celular: notificações ─────

  /** O app avisa o token de notificação deste celular (Firebase no Android, Apple no iPhone). */
  @RotaPortal()
  @Post('dispositivos')
  async registrarDispositivo(@Representante() r: RepresentanteLogada, @Body() body: unknown) {
    const d = validar(z.object({ token: z.string().min(20).max(4096).regex(/^[A-Za-z0-9:_\-]+$/, 'Token inválido'), plataforma: z.enum(['android', 'ios']) }), body);
    await this.push.registrar(r.rep, d.token, d.plataforma);
    return { ok: true };
  }

  /** Ao sair do app, este celular para de receber as notificações dela. */
  @RotaPortal()
  @Post('dispositivos/sair')
  async sairDispositivo(@Representante() r: RepresentanteLogada, @Body() body: unknown) {
    const d = validar(z.object({ token: z.string().min(20).max(4096) }), body);
    await this.push.remover(d.token, r.rep);
    return { ok: true };
  }

  // ───── Pedidos das clientes pelo catálogo dela ─────

  @RotaPortal()
  @Get('pedidos-link')
  async pedidosDoLink(@Representante() r: RepresentanteLogada) {
    return (await this.pedidosLink.daConsultora(r.rep)).map((p) => ({
      id: p.id, numero: p.numero, origem: p.origem, status: p.status, clienteNome: p.clienteNome, clienteTelefone: p.clienteTelefone, clienteCidade: p.clienteCidade,
      entrega: p.entrega, endereco: p.endereco, observacao: p.observacao, itens: p.itens, total: p.total, criadoEm: p.criadoEm, motivoCancelamento: p.motivoCancelamento,
    }));
  }

  @RotaPortal()
  @Post('pedidos-link/:id/confirmar')
  async confirmarPedido(@Representante() r: RepresentanteLogada, @Param('id', ParseUUIDPipe) id: string) {
    await this.pedidosLink.confirmar(id, { pessoaId: r.rep });
    return { ok: true };
  }

  @RotaPortal()
  @Post('pedidos-link/:id/entregue')
  async entreguePedido(@Representante() r: RepresentanteLogada, @Param('id', ParseUUIDPipe) id: string) {
    await this.pedidosLink.entregarDaMaleta(id, r.rep);
    return { ok: true };
  }

  @RotaPortal()
  @Post('pedidos-link/:id/cancelar')
  async cancelarPedido(@Representante() r: RepresentanteLogada, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ motivo: z.string().trim().max(300).nullable().optional() }), body ?? {});
    await this.pedidosLink.cancelar(id, d.motivo ?? null, { pessoaId: r.rep });
    return { ok: true };
  }

  // ───── Compromissos da representante (acerto por vídeo, retirada, reunião) ─────

  @RotaPortal()
  @Get('agenda')
  async meusCompromissos(@Representante() r: RepresentanteLogada) {
    const lista = await this.agenda.listar({ pessoaId: r.rep, de: new Date(Date.now() - 2 * 86_400_000), ate: new Date(Date.now() + 60 * 86_400_000) });
    // O título leva o nome dela ("Acerto por vídeo · Ana"); no portal dela, só o que é.
    return lista.filter((c) => c.status !== 'cancelado').map((c) => ({ id: c.id, titulo: c.quem && c.titulo.endsWith(` · ${c.quem}`) ? c.titulo.slice(0, -(` · ${c.quem}`.length)) : c.titulo, tipo: c.tipo, inicio: c.inicio, fim: c.fim, online: c.online, local: c.local, link: c.link, status: c.status, confirmadoEm: c.confirmadoEm }));
  }

  @RotaPortal()
  @Post('agenda/:id/confirmar')
  async confirmarCompromisso(@Representante() r: RepresentanteLogada, @Param('id', ParseUUIDPipe) id: string) {
    const c = await this.agenda.obter(id);
    if (c.pessoaId !== r.rep) throw new NotFoundException('Compromisso não encontrado.');
    if (c.status !== 'marcado') return { ok: true };
    await this.agenda.situacao(id, 'confirmado', null);
    return { ok: true };
  }

  // ───── Clientes e candidatas que a matriz mandou (distribuição por localização) ─────

  /** Enquanto não aceita, ela vê só o primeiro nome e a cidade; depois de aceitar, o telefone. */
  @RotaPortal()
  @Get('leads')
  async leads(@Representante() r: RepresentanteLogada) {
    const ls = await this.db
      .select({ l: crmLeads, nome: crmContatos.nome, telefone: crmContatos.telefone, extras: crmContatos.camposExtras, funilTipo: crmFunis.tipo })
      .from(crmLeads)
      .innerJoin(crmContatos, eq(crmContatos.id, crmLeads.contatoId))
      .innerJoin(crmFunis, eq(crmFunis.id, crmLeads.funilId))
      .where(and(eq(crmLeads.consultoraId, r.rep), sql`(${crmLeads.distribuicao} in ('aguardando', 'aceito') or (${crmLeads.distribuicao} = 'concluido' and ${crmLeads.atualizadoEm} > now() - interval '30 days'))`))
      .orderBy(desc(crmLeads.distribuidoEm))
      .limit(100);
    const prazos = new Map<string, number>();
    for (const x of ls) if (!prazos.has(x.l.funilId)) prazos.set(x.l.funilId, (await this.distribuicao.config(x.l.funilId))?.prazoMinutos ?? 60);
    return ls.map(({ l, nome, telefone, extras, funilTipo }) => {
      const aberto = l.distribuicao !== 'aguardando';
      const cidade = Object.entries({ ...extras, ...l.camposExtras }).find(([k]) => /^cidade$/i.test(k))?.[1] ?? null;
      return {
        id: l.id,
        tipo: funilTipo === 'recrutamento' ? 'candidata' : 'cliente',
        situacao: l.distribuicao,
        nome: aberto ? nome : nome.split(' ')[0],
        telefone: aberto ? telefone : null,
        cidade,
        distanciaKm: l.distanciaKm,
        recebidoEm: l.distribuidoEm,
        aceitarAte: l.distribuicao === 'aguardando' && l.distribuidoEm ? new Date(l.distribuidoEm.getTime() + (prazos.get(l.funilId) ?? 60) * 60_000) : null,
        status: l.status,
        // Só o que ajuda a atender: documento, renda, endereço e anotações internas da equipe não vão para a consultora.
        interesse: aberto ? Object.entries(l.camposExtras).filter(([k, v]) => v && !/^(cidade|uf|estado)$/i.test(k) && !/cpf|cnpj|\brg\b|documento|renda|sal[aá]rio|nascimento|endere[cç]o|cep|e-?mail|score|serasa|cr[eé]dito|limite|observa|interno|anota/i.test(k)).slice(0, 6) : [],
      };
    });
  }

  @RotaPortal()
  @Post('leads/:id/aceitar')
  async aceitarLead(@Representante() r: RepresentanteLogada, @Param('id', ParseUUIDPipe) id: string) {
    await this.distribuicao.aceitar(id, r.rep);
    return { ok: true };
  }

  @RotaPortal()
  @Post('leads/:id/recusar')
  async recusarLead(@Representante() r: RepresentanteLogada, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ motivo: z.string().trim().max(200).nullable().optional() }), body ?? {});
    await this.distribuicao.recusar(id, r.rep, d.motivo);
    return { ok: true };
  }

  @RotaPortal()
  @Post('leads/:id/resultado')
  async resultadoLead(@Representante() r: RepresentanteLogada, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ deuCerto: z.boolean(), motivo: z.string().trim().max(200).nullable().optional() }), body);
    return this.distribuicao.resultado(id, r.rep, d.deuCerto, d.motivo);
  }

  // ───── Área da representante ─────

  @RotaPortal()
  @Get('eu')
  async eu(@Representante() r: RepresentanteLogada) {
    const [p] = await this.db.select({ p: pessoas, nivel: niveis.nome }).from(pessoas).leftJoin(niveis, eq(niveis.id, pessoas.nivelId)).where(eq(pessoas.id, r.rep));
    const sit = await this.maletasSvc.situacao(r.rep);
    const proximas = await this.db
      .select({ id: titulos.id, descricao: titulos.descricao, valor: titulos.valor, vencimento: titulos.vencimento })
      .from(titulos)
      .where(and(eq(titulos.pessoaId, r.rep), eq(titulos.tipo, 'receber'), eq(titulos.status, 'aberto')))
      .orderBy(asc(titulos.vencimento))
      .limit(3);
    const docs = await this.db.select({ id: documentos.id, titulo: documentos.titulo, token: documentos.token }).from(documentos).where(and(eq(documentos.pessoaId, r.rep), eq(documentos.status, 'pendente')));
    const abertas = await this.db.select({ id: maletas.id, numero: maletas.numero, dataLimite: maletas.dataLimite }).from(maletas).where(and(eq(maletas.representanteId, r.rep), eq(maletas.status, 'aberta'))).orderBy(asc(maletas.dataLimite));
    return {
      nome: p.p.nome,
      primeiroNome: p.p.nome.split(' ')[0],
      nivel: p.nivel,
      status: p.p.status,
      modeloTrabalho: p.p.modeloTrabalho,
      catalogo: p.p.slug && p.p.status === 'ativo' ? `/catalogo/${p.p.slug}` : null,
      credito: { limite: sit.limite, emMaletas: sit.emMaletas, livre: sit.creditoLivre, saldoCredito: sit.saldoCredito, bloqueado: sit.bloqueado, maiorAtrasoDias: sit.maiorAtrasoDias, vencido: sit.titulosVencidos },
      maletas: abertas,
      proximasParcelas: proximas,
      documentosPendentes: docs,
      // Aviso na tela inicial: ainda sem carteira Asaas (ou com a conta aberta pelo app, mas sem os documentos).
      contaAsaas: p.p.asaasContaStatus ?? (p.p.asaasWalletId ? 'manual' : 'sem_conta'),
      // Quem usa o app toda semana não precisa pedir código de novo a cada 30 dias: sessão com mais de 7 dias é renovada.
      ...(r.emitidaEm && Date.now() / 1000 - r.emitidaEm > 7 * 86_400 ? { sessaoNova: this.sessao({ id: r.rep, nome: p.p.nome }) } : {}),
    };
  }

  @RotaPortal()
  @Get('maletas')
  async maletas(@Representante() r: RepresentanteLogada) {
    return this.db
      .select({
        id: maletas.id,
        numero: maletas.numero,
        status: maletas.status,
        dataRetirada: maletas.dataRetirada,
        dataLimite: maletas.dataLimite,
        acertadaEm: maletas.acertadaEm,
        valor: sql<number>`coalesce((select sum(mi.preco * mi.enviada) from maleta_itens mi where mi.maleta_id = "maletas"."id"),0)::int`,
      })
      .from(maletas)
      .where(and(eq(maletas.representanteId, r.rep), inArray(maletas.status, ['aberta', 'acertada'])))
      .orderBy(desc(maletas.numero))
      .limit(24);
  }

  private async minhaMaleta(r: RepresentanteLogada, id: string) {
    const m = await this.maletasSvc.obter(id);
    if (m.representanteId !== r.rep) throw new NotFoundException('Maleta não encontrada.');
    return m;
  }

  @RotaPortal()
  @Get('maletas/:id')
  async maleta(@Representante() r: RepresentanteLogada, @Param('id', ParseUUIDPipe) id: string) {
    const m = await this.minhaMaleta(r, id);
    return {
      id: m.id,
      numero: m.numero,
      status: m.status,
      dataRetirada: m.dataRetirada,
      dataLimite: m.dataLimite,
      diasAtraso: m.diasAtraso,
      recebidaEm: m.recebidaEm,
      prebaixaEm: m.prebaixaEm,
      codigoRastreio: m.codigoRastreio,
      etapa: m.etapa,
      totais: m.totais,
      // sem custo: a representante vê só o preço de etiqueta
      itens: m.itens.map((i) => ({ produtoId: i.produtoId, referencia: i.referencia, descricao: i.descricao, foto: i.foto, preco: i.preco, enviada: i.enviada, vendida: i.vendida, devolvida: i.devolvida, naMaleta: i.naMaleta, prebaixaVendida: i.prebaixaVendida })),
      acertos: m.acertos.map((a) => ({ data: a.data, forma: a.forma, totalAPagar: a.totalAPagar, parcial: a.parcial, vendido: (a.resultado as { totalVendido?: number }).totalVendido ?? 0, comissao: (a.resultado as { comissao?: number }).comissao ?? 0 })),
    };
  }

  @RotaPortal()
  @Post('maletas/:id/recebida')
  async recebida(@Representante() r: RepresentanteLogada, @Param('id', ParseUUIDPipe) id: string) {
    await this.minhaMaleta(r, id);
    await this.db.update(maletas).set({ recebidaEm: new Date() }).where(and(eq(maletas.id, id), isNull(maletas.recebidaEm)));
    return { ok: true };
  }

  /** Pré-baixa: a representante marca o que vendeu; a matriz confere no acerto. */
  @RotaPortal()
  @Post('maletas/:id/prebaixa')
  async prebaixa(@Representante() r: RepresentanteLogada, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const m = await this.minhaMaleta(r, id);
    const d = validar(z.object({ itens: z.array(z.object({ produtoId: z.string().uuid(), vendida: z.number().int().min(0) })) }), body);
    const itens = d.itens.map((i) => {
      const it = m.itens.find((x) => x.produtoId === i.produtoId);
      if (!it) throw new NotFoundException('Peça não está nesta maleta.');
      const vendida = Math.min(i.vendida, it.naMaleta);
      return { produtoId: i.produtoId, vendida, devolvida: it.naMaleta - vendida };
    });
    return this.maletasSvc.prebaixa(id, itens, null);
  }

  @RotaPortal()
  @Get('financeiro')
  async financeiro(@Representante() r: RepresentanteLogada) {
    const lista = await this.db
      .select({ id: titulos.id, descricao: titulos.descricao, valor: titulos.valor, vencimento: titulos.vencimento, status: titulos.status, pagoEm: titulos.pagoEm, valorPago: titulos.valorPago, cobrancaTipo: titulos.cobrancaTipo, cobrancaUrl: titulos.cobrancaUrl, pixCopiaCola: titulos.pixCopiaCola })
      .from(titulos)
      .where(and(eq(titulos.pessoaId, r.rep), eq(titulos.tipo, 'receber'), inArray(titulos.status, ['aberto', 'pago'])))
      .orderBy(desc(titulos.vencimento))
      .limit(60);
    const desempenho = await this.db.execute<{ mes: string; acertos: number; vendido: string; comissao: string }>(sql`
      select to_char(a.data, 'YYYY-MM') as mes, count(*)::int as acertos, sum((a.resultado->>'totalVendido')::int)::bigint as vendido, sum((a.resultado->>'comissao')::int)::bigint as comissao
      from acertos a join maletas m on m.id = a.maleta_id
      where m.representante_id = ${r.rep} and a.data >= (current_date - interval '12 months')
      group by 1 order by 1 desc`);
    return { titulos: lista, asaasLigado: this.asaas.configurado, desempenho: desempenho.rows.map((x) => ({ mes: x.mes, acertos: x.acertos, vendido: Number(x.vendido), comissao: Number(x.comissao) })) };
  }

  /** Gera Pix (ou devolve o já gerado) para uma parcela dela. */
  @RotaPortal()
  @Post('financeiro/:id/pix')
  async pix(@Representante() r: RepresentanteLogada, @Param('id', ParseUUIDPipe) id: string) {
    const [t] = await this.db.select().from(titulos).where(and(eq(titulos.id, id), eq(titulos.pessoaId, r.rep)));
    if (!t) throw new NotFoundException('Parcela não encontrada.');
    return this.asaas.cobrar(id, 'PIX', null);
  }

  /**
   * Peças liberadas pela matriz (marcadas para o catálogo e com estoque), de 60 em 60.
   * Serve para pedir peças e para a consultora montar o catálogo online dela (`noCatalogo`).
   */
  @RotaPortal()
  @Get('catalogo')
  async catalogo(@Representante() r: RepresentanteLogada, @Query('busca') busca?: string, @Query('categoria') categoria?: string, @Query('pagina') pagina?: string, @Query('escolhidas') escolhidas?: string) {
    const POR_PAGINA = 60;
    const pg = Math.max(1, Math.min(500, Number(pagina) || 1));
    const disponivel = disponivelParaPedido;
    const escolhida = sql<boolean>`exists (select 1 from ${catalogoEscolhas} e where e.pessoa_id = ${r.rep} and e.produto_id = ${produtos.id})`;
    const base = filtrosCatalogo((await this.config.ler('catalogo_revendedoras')) as RegrasCatalogo);
    const f = [...base];
    const b = normalizarBusca(busca ?? '');
    if (b) f.push(sql`(busca_norm(${produtos.descricao}) like ${'%' + b + '%'} or ${produtos.referencia} ilike ${'%' + b + '%'} or ${produtos.codigoBarras} = ${b})`);
    if (categoria === 'Sem categoria') f.push(sql`${produtos.categoriaId} is null`);
    else if (categoria) f.push(eq(categorias.nome, categoria));
    if (escolhidas === '1') f.push(escolhida);
    const linhas = await this.db
      .select({ id: produtos.id, referencia: produtos.referencia, descricao: produtos.descricao, categoria: categorias.nome, cor: produtos.cor, tamanho: produtos.tamanho, preco: produtos.preco, foto: sql<string | null>`${produtos.fotos}->>0`, poucas: sql<boolean>`${disponivel} <= 2`, noCatalogo: escolhida })
      .from(produtos)
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .where(and(...f))
      .orderBy(asc(categorias.nome), asc(produtos.descricao), asc(produtos.id))
      .limit(POR_PAGINA + 1)
      .offset((pg - 1) * POR_PAGINA);
    const [{ total }] = await this.db.select({ total: sql<number>`count(*)::int` }).from(produtos).leftJoin(categorias, eq(categorias.id, produtos.categoriaId)).where(and(...f));
    // Só as categorias que têm peça liberada (com quantas), para não abrir categoria vazia.
    const cats = await this.db
      .select({ nome: sql<string>`coalesce(${categorias.nome}, 'Sem categoria')`, n: sql<number>`count(*)::int` })
      .from(produtos)
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .where(and(...base))
      .groupBy(sql`1`)
      .orderBy(sql`1`);
    const [eu] = await this.db.select({ manual: pessoas.catalogoManual }).from(pessoas).where(eq(pessoas.id, r.rep));
    const [{ escolhidasN }] = await this.db.select({ escolhidasN: sql<number>`count(*)::int` }).from(catalogoEscolhas).where(eq(catalogoEscolhas.pessoaId, r.rep));
    return {
      itens: linhas.slice(0, POR_PAGINA),
      temMais: linhas.length > POR_PAGINA,
      pagina: pg,
      total,
      categorias: cats.map((c) => c.nome),
      porCategoria: cats,
      meuCatalogo: { manual: eu?.manual ?? false, escolhidas: escolhidasN },
    };
  }

  /** Catálogo online da consultora: padrão (tudo o que a matriz libera) ou só as peças que ela escolher. */
  @RotaPortal()
  @Post('meu-catalogo/modo')
  async modoCatalogo(@Representante() r: RepresentanteLogada, @Body() body: unknown) {
    const d = validar(z.object({ manual: z.boolean() }), body);
    await this.db.update(pessoas).set({ catalogoManual: d.manual, atualizadoEm: new Date() }).where(eq(pessoas.id, r.rep));
    return { ok: true, manual: d.manual };
  }

  /** Põe ou tira peças do catálogo dela (uma, várias ou a categoria inteira). */
  @RotaPortal()
  @Post('meu-catalogo/pecas')
  async escolherPecas(@Representante() r: RepresentanteLogada, @Body() body: unknown) {
    const d = validar(z.object({ incluir: z.boolean(), produtoIds: z.array(z.string().uuid()).max(2000).optional(), categoria: z.string().max(120).optional(), todas: z.boolean().optional() }), body);
    let ids = d.produtoIds ?? [];
    if (d.categoria || d.todas) {
      const f = [eq(produtos.ativo, true), eq(produtos.exibeCatalogo, true)];
      if (d.categoria === 'Sem categoria') f.push(sql`${produtos.categoriaId} is null`);
      else if (d.categoria) f.push(eq(categorias.nome, d.categoria));
      ids = (await this.db.select({ id: produtos.id }).from(produtos).leftJoin(categorias, eq(categorias.id, produtos.categoriaId)).where(and(...f))).map((x) => x.id);
    }
    if (!d.incluir) {
      if (d.todas) await this.db.delete(catalogoEscolhas).where(eq(catalogoEscolhas.pessoaId, r.rep));
      else if (ids.length) await this.db.delete(catalogoEscolhas).where(and(eq(catalogoEscolhas.pessoaId, r.rep), inArray(catalogoEscolhas.produtoId, ids)));
    } else if (ids.length) {
      // Só entra peça que a matriz liberou para o catálogo.
      const liberadas = (await this.db.select({ id: produtos.id }).from(produtos).where(and(inArray(produtos.id, ids), eq(produtos.ativo, true), eq(produtos.exibeCatalogo, true)))).map((x) => x.id);
      for (let i = 0; i < liberadas.length; i += 500) {
        await this.db.insert(catalogoEscolhas).values(liberadas.slice(i, i + 500).map((produtoId) => ({ pessoaId: r.rep, produtoId }))).onConflictDoNothing();
      }
    }
    const [{ n }] = await this.db.select({ n: sql<number>`count(*)::int` }).from(catalogoEscolhas).where(eq(catalogoEscolhas.pessoaId, r.rep));
    return { ok: true, escolhidas: n };
  }

  /**
   * Confere as peças do pedido contra o que ainda está livre (estoque da matriz menos o separado em outros pedidos).
   * Assim duas revendedoras não ficam com a mesma peça: quem pede primeiro leva.
   */
  private async itensDisponiveis(pedidas: { produtoId: string; quantidade: number }[]) {
    const juntas = new Map<string, number>();
    for (const i of pedidas) juntas.set(i.produtoId, (juntas.get(i.produtoId) ?? 0) + i.quantidade);
    const ps = await this.db
      .select({ id: produtos.id, referencia: produtos.referencia, descricao: produtos.descricao, livre: disponivelParaPedido })
      .from(produtos)
      .where(and(inArray(produtos.id, [...juntas.keys()]), eq(produtos.ativo, true)));
    const faltam: string[] = [];
    const itens = [...juntas].map(([produtoId, quantidade]) => {
      const p = ps.find((x) => x.id === produtoId);
      if (!p) throw new BadRequestException('Uma das peças não está mais disponível. Atualize a página e escolha de novo.');
      if (quantidade > p.livre) faltam.push(`${p.descricao} (ref. ${p.referencia}): ${p.livre > 0 ? `só ${p.livre} disponível` : 'já foi pedida por outra revendedora'}`);
      return { produtoId: p.id, referencia: p.referencia, descricao: p.descricao, quantidade };
    });
    if (faltam.length) throw new BadRequestException(`Algumas peças não estão mais disponíveis. Tire do pedido e envie de novo: ${faltam.slice(0, 10).join('; ')}${faltam.length > 10 ? ` e mais ${faltam.length - 10}` : ''}.`);
    return itens;
  }

  @RotaPortal()
  @Get('pedidos')
  pedidos(@Representante() r: RepresentanteLogada) {
    return this.db.select().from(pedidosPecas).where(eq(pedidosPecas.pessoaId, r.rep)).orderBy(desc(pedidosPecas.criadoEm)).limit(30);
  }

  @RotaPortal()
  @Post('pedidos')
  async pedir(@Representante() r: RepresentanteLogada, @Body() body: unknown) {
    const d = validar(z.object({ itens: z.array(z.object({ produtoId: z.string().uuid(), quantidade: z.number().int().min(1).max(50, 'No máximo 50 unidades da mesma peça') })).min(1, 'Escolha ao menos uma peça').max(400, 'No máximo 400 modelos diferentes por pedido: divida em dois pedidos'), observacao: z.string().max(500).nullable().optional() }), body);
    const abertos = await this.db.select({ n: sql<number>`count(*)::int` }).from(pedidosPecas).where(and(eq(pedidosPecas.pessoaId, r.rep), eq(pedidosPecas.status, 'novo')));
    if (abertos[0].n >= 3) throw new BadRequestException('Você já tem 3 pedidos aguardando a Aritana. Espere o retorno antes de pedir de novo.');
    const itens = await this.itensDisponiveis(d.itens);
    const [ped] = await this.db.insert(pedidosPecas).values({ pessoaId: r.rep, itens, observacao: d.observacao ?? null }).returning();
    await this.auditoria.registrar({ acao: 'pedido_pecas', entidade: 'pessoa', entidadeId: r.rep, dados: { pedido: ped.numero, pecas: itens.length } });
    return ped;
  }

  // ───── Link avulso de pedido de peças (para quem ainda não usa o portal) ─────

  /** Peças do estoque da matriz liberadas no catálogo, para o link avulso (sem login). */
  @Publico()
  @Get('pedido-avulso/catalogo')
  async catalogoAvulso(@Query('busca') busca?: string, @Query('categoria') categoria?: string, @Query('pagina') pagina?: string) {
    const POR_PAGINA = 60;
    const pg = Math.max(1, Math.min(500, Number(pagina) || 1));
    const base = filtrosCatalogo((await this.config.ler('catalogo_revendedoras')) as RegrasCatalogo);
    const f = [...base];
    const b = normalizarBusca(busca ?? '');
    if (b) f.push(sql`(busca_norm(${produtos.descricao}) like ${'%' + b + '%'} or ${produtos.referencia} ilike ${'%' + b + '%'} or ${produtos.codigoBarras} = ${b})`);
    if (categoria === 'Sem categoria') f.push(sql`${produtos.categoriaId} is null`);
    else if (categoria) f.push(eq(categorias.nome, categoria));
    const linhas = await this.db
      .select({ id: produtos.id, referencia: produtos.referencia, descricao: produtos.descricao, categoria: categorias.nome, preco: produtos.preco, foto: sql<string | null>`${produtos.fotos}->>0` })
      .from(produtos)
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .where(and(...f))
      .orderBy(asc(categorias.nome), asc(produtos.descricao), asc(produtos.id))
      .limit(POR_PAGINA + 1)
      .offset((pg - 1) * POR_PAGINA);
    const cats = await this.db
      .select({ nome: sql<string>`coalesce(${categorias.nome}, 'Sem categoria')` })
      .from(produtos)
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .where(and(...base))
      .groupBy(sql`1`)
      .orderBy(sql`1`);
    return { itens: linhas.slice(0, POR_PAGINA), temMais: linhas.length > POR_PAGINA, pagina: pg, categorias: cats.map((c) => c.nome) };
  }

  /**
   * Pedido de peças pelo link avulso: a representante se identifica com nome e CPF (tem que bater com o cadastro dela)
   * e o pedido cai em "Solicitações das representantes", como se fosse pelo portal.
   */
  @Publico()
  @Post('pedido-avulso')
  async pedidoAvulso(@Body() body: unknown, @Req() req: Request) {
    const d = validar(
      z.object({
        nome: z.string().trim().min(3, 'Escreva seu nome completo').max(120),
        cpf: z.string().trim().min(11).max(20),
        itens: z.array(z.object({ produtoId: z.string().uuid(), quantidade: z.number().int().min(1).max(50, 'No máximo 50 unidades da mesma peça') })).min(1, 'Escolha ao menos uma peça').max(400, 'No máximo 400 modelos diferentes por pedido: divida em dois pedidos'),
        observacao: z.string().max(500).nullable().optional(),
      }),
      body,
    );
    pedidosAvulsosPorIp.usar(req.ip ?? '?');
    const cpf = soDigitos(d.cpf);
    if (!cpfValido(cpf)) throw new BadRequestException('CPF inválido. Confira os números.');
    const [rep] = await this.db
      .select({ id: pessoas.id, nome: pessoas.nome, status: pessoas.status })
      .from(pessoas)
      .where(and(eq(pessoas.tipo, 'representante'), sql`regexp_replace(coalesce(${pessoas.documento}, ''), '\\D', '', 'g') = ${cpf}`))
      .limit(1);
    // O primeiro nome tem que bater com o cadastro (resposta igual nos dois casos, para não revelar quem é consultora).
    const primeiro = (t: string) => normalizarBusca(t).split(' ')[0];
    if (!rep || ['inativo', 'recusado'].includes(rep.status) || primeiro(rep.nome) !== primeiro(d.nome))
      throw new BadRequestException('Não encontramos uma representante da Aritana com esse nome e CPF. Confira os dados ou fale com a equipe.');
    const abertos = await this.db.select({ n: sql<number>`count(*)::int` }).from(pedidosPecas).where(and(eq(pedidosPecas.pessoaId, rep.id), eq(pedidosPecas.status, 'novo')));
    if (abertos[0].n >= 3) throw new BadRequestException('Você já tem 3 pedidos aguardando a Aritana. Espere o retorno antes de pedir de novo.');
    const itens = await this.itensDisponiveis(d.itens);
    const obs = ['Pedido pelo link avulso.', d.observacao?.trim()].filter(Boolean).join(' ');
    const [ped] = await this.db.insert(pedidosPecas).values({ pessoaId: rep.id, itens, observacao: obs }).returning();
    await this.auditoria.registrar({ acao: 'pedido_pecas_link', entidade: 'pessoa', entidadeId: rep.id, dados: { pedido: ped.numero, pecas: itens.length } });
    return { numero: ped.numero, pecas: itens.reduce((t, i) => t + i.quantidade, 0) };
  }

  /** Pontos, prêmios e ranking do mês (no ranking, só o primeiro nome e a cidade das outras). */
  @RotaPortal()
  @Get('pontos')
  async pontos(@Representante() r: RepresentanteLogada) {
    await this.pontosSvc.apurar(true);
    const [saldo, extrato, ranking] = await Promise.all([this.pontosSvc.saldo(r.rep), this.pontosSvc.extrato(r.rep), this.pontosSvc.ranking(hoje().slice(0, 7))]);
    const ps = await this.db.select({ id: premios.id, nome: premios.nome, descricao: premios.descricao, pontos: premios.pontos, foto: premios.foto, esgotado: sql<boolean>`${premios.estoque} is not null and ${premios.estoque} <= 0` }).from(premios).where(eq(premios.ativo, true)).orderBy(asc(premios.pontos));
    const meus = await this.db.select({ id: resgates.id, numero: resgates.numero, premio: premios.nome, pontos: resgates.pontos, status: resgates.status, observacao: resgates.observacao, criadoEm: resgates.criadoEm }).from(resgates).innerJoin(premios, eq(premios.id, resgates.premioId)).where(eq(resgates.pessoaId, r.rep)).orderBy(desc(resgates.criadoEm)).limit(20);
    const eu = ranking.find((x) => x.pessoaId === r.rep);
    return {
      saldo,
      extrato,
      premios: ps,
      resgates: meus,
      ranking: {
        minhaPosicao: eu?.posicao ?? null,
        participantes: ranking.length,
        top: ranking.slice(0, 10).map((x) => ({ posicao: x.posicao, nome: x.pessoaId === r.rep ? 'Você' : x.nome.split(' ')[0], cidade: x.cidade, eu: x.pessoaId === r.rep })),
      },
    };
  }

  @RotaPortal()
  @Post('pontos/resgatar')
  resgatar(@Representante() r: RepresentanteLogada, @Body() body: unknown) {
    return this.pontosSvc.resgatar(r.rep, validar(z.object({ premioId: z.string().uuid() }), body).premioId);
  }

  // ───── Matriz: pedidos das representantes ─────

  /** Situação de pagamento das revendedoras (vencido não pago, a vencer ou em dia), em lote. */
  @Get('admin/situacao-pagamento')
  @Permissao('maletas', 'ver')
  async situacaoPagamentoLote(@Query('ids') ids?: string) {
    const lista = (ids ?? '').split(',').filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 300);
    return Object.fromEntries(await situacaoPagamento(this.db, lista));
  }

  /** Quantas peças aparecem no catálogo das revendedoras com as regras informadas (para conferir antes de salvar). */
  @Post('admin/catalogo/previa')
  @Permissao('configuracoes', 'ver')
  async previaCatalogo(@Body() body: unknown) {
    const r = validar(z.object({ estoqueMinimo: z.number().int().min(1).max(1000), categoriasOcultas: z.array(z.string().uuid()).max(500), exigeFoto: z.boolean(), cadastradoDesde: z.string().nullable(), cadastradoAte: z.string().nullable(), precoMinimo: z.number().int().min(0).nullable(), precoMaximo: z.number().int().min(0).nullable() }), body);
    const [{ pecas, unidades }] = await this.db.select({ pecas: sql<number>`count(*)::int`, unidades: sql<number>`coalesce(sum(${disponivelParaPedido}),0)::int` }).from(produtos).where(and(...filtrosCatalogo(r)));
    const [{ semFoto }] = await this.db.select({ semFoto: sql<number>`count(*)::int` }).from(produtos).where(and(...filtrosCatalogo({ ...r, exigeFoto: false }), sql`jsonb_array_length(${produtos.fotos}) = 0`));
    const [{ separadas }] = await this.db.select({ separadas: sql<number>`coalesce(sum((i->>'quantidade')::int),0)::int` }).from(sql`${pedidosPecas} pp, jsonb_array_elements(pp.itens) i`).where(sql`pp.status = 'novo'`);
    return { pecas, unidades, semFoto, separadas };
  }

  @Get('admin/pedidos')
  @Permissao('maletas', 'ver')
  async listarPedidos(@Query('status') status = 'novo') {
    const lista = await this.db
      .select({ id: pedidosPecas.id, numero: pedidosPecas.numero, pessoaId: pedidosPecas.pessoaId, representante: pessoas.nome, telefone: pessoas.telefone1, itens: pedidosPecas.itens, observacao: pedidosPecas.observacao, status: pedidosPecas.status, resposta: pedidosPecas.resposta, criadoEm: pedidosPecas.criadoEm, atendidoEm: pedidosPecas.atendidoEm, tipo: pedidosPecas.tipo, entrega: pedidosPecas.entrega, enderecoEntrega: pedidosPecas.enderecoEntrega })
      .from(pedidosPecas)
      .innerJoin(pessoas, eq(pessoas.id, pedidosPecas.pessoaId))
      .where(status === 'todos' ? undefined : eq(pedidosPecas.status, status))
      .orderBy(desc(pedidosPecas.criadoEm))
      .limit(200);
    // Foto de cada peça (para separar no estoque olhando a peça).
    const ids = [...new Set(lista.flatMap((p) => p.itens.map((i) => i.produtoId)))];
    const fotos = new Map<string, { foto: string | null; codigoBarras: string; preco: number }>();
    if (ids.length) for (const x of await this.db.select({ id: produtos.id, fotos: produtos.fotos, codigoBarras: produtos.codigoBarras, preco: produtos.preco }).from(produtos).where(inArray(produtos.id, ids))) fotos.set(x.id, { foto: x.fotos?.[0] ?? null, codigoBarras: x.codigoBarras, preco: x.preco });
    return lista.map((p) => ({ ...p, itens: p.itens.map((i) => ({ ...i, foto: fotos.get(i.produtoId)?.foto ?? null, codigoBarras: fotos.get(i.produtoId)?.codigoBarras ?? null, preco: fotos.get(i.produtoId)?.preco ?? null })) }));
  }

  /** Marca (ou desmarca) a peça do pedido como já separada fisicamente no estoque. */
  @Post('admin/pedidos/:id/separado')
  @Permissao('maletas', 'editar')
  async separarPeca(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ produtoId: z.string().uuid().optional(), todos: z.boolean().optional(), separado: z.boolean() }), body);
    return this.db.transaction(async (tx) => {
      const [p] = await tx.select().from(pedidosPecas).where(eq(pedidosPecas.id, id)).for('update');
      if (!p) throw new NotFoundException('Pedido não encontrado.');
      const agora = new Date().toISOString();
      const itens = p.itens.map((i) => (d.todos || i.produtoId === d.produtoId ? { ...i, separado: d.separado, separadoPor: d.separado ? u.nome : null, separadoEm: d.separado ? agora : null } : i));
      await tx.update(pedidosPecas).set({ itens }).where(eq(pedidosPecas.id, id));
      return { itens };
    });
  }

  /** Peças que a representante escolheu no pedido, prontas para entrar na maleta nova (com preço e foto). */
  @Get('admin/pedidos/:id/pecas')
  @Permissao('maletas', 'ver')
  async pecasDoPedido(@Param('id', ParseUUIDPipe) id: string, @Query('separadas') separadas?: string) {
    const [p] = await this.db.select().from(pedidosPecas).where(eq(pedidosPecas.id, id));
    if (!p) throw new NotFoundException('Pedido não encontrado.');
    // separadas=1: só as já separadas no estoque.
    const itens = (p.itens ?? []).filter((i) => !separadas || i.separado);
    const ps = itens.length
      ? await this.db.select({ id: produtos.id, codigoBarras: produtos.codigoBarras, referencia: produtos.referencia, descricao: produtos.descricao, preco: produtos.preco, custo: produtos.custo, precoAtacado: produtos.precoAtacado, fotos: produtos.fotos, ativo: produtos.ativo }).from(produtos).where(inArray(produtos.id, itens.map((i) => i.produtoId)))
      : [];
    const pecas = itens.flatMap((i) => {
      const x = ps.find((y) => y.id === i.produtoId);
      return x && x.ativo ? [{ produtoId: x.id, codigoBarras: x.codigoBarras, referencia: x.referencia, descricao: x.descricao, preco: x.preco, custo: x.custo, precoAtacado: x.precoAtacado, foto: x.fotos?.[0] ?? null, quantidade: i.quantidade }] : [];
    });
    return { id: p.id, numero: p.numero, pessoaId: p.pessoaId, status: p.status, observacao: p.observacao, pecas, indisponiveis: itens.length - pecas.length, totalPedido: p.itens.length };
  }

  @Post('admin/pedidos/:id')
  @Permissao('maletas', 'editar')
  async responderPedido(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ status: z.enum(['atendido', 'recusado']), resposta: z.string().max(500).nullable().optional() }), body);
    const [p] = await this.db.update(pedidosPecas).set({ status: d.status, resposta: d.resposta ?? null, atendidoPor: u.id, atendidoEm: new Date() }).where(and(eq(pedidosPecas.id, id), eq(pedidosPecas.status, 'novo'))).returning();
    if (!p) throw new BadRequestException('Pedido não encontrado ou já respondido.');
    await this.auditoria.registrar({ usuarioId: u.id, acao: d.status, entidade: 'pedido_pecas', entidadeId: id });
    return p;
  }

  /** Exclui o pedido de peças (depois de montar a maleta, por exemplo). Não mexe no estoque: o pedido nunca reservou peças. */
  @Delete('admin/pedidos/:id')
  @Permissao('maletas', 'excluir')
  async excluirPedido(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    const [p] = await this.db.select().from(pedidosPecas).where(eq(pedidosPecas.id, id));
    if (!p) throw new NotFoundException('Pedido não encontrado.');
    if (p.tipo === 'venda' && p.status === 'atendido') throw new BadRequestException('Este pedido é de uma venda já lançada na maleta: não dá para excluir.');
    await this.db.delete(pedidosPecas).where(eq(pedidosPecas.id, id));
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'excluir', entidade: 'pedido_pecas', entidadeId: id, dados: { numero: p.numero, pessoaId: p.pessoaId, status: p.status, itens: p.itens.length } });
    return { ok: true };
  }

  /** Volta o pedido para "Aguardando" (marcado como atendido ou recusado por engano). As peças separadas continuam marcadas. */
  @Post('admin/pedidos/:id/reabrir')
  @Permissao('maletas', 'editar')
  async reabrirPedido(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    const [p] = await this.db.update(pedidosPecas).set({ status: 'novo', resposta: null, atendidoPor: null, atendidoEm: null }).where(and(eq(pedidosPecas.id, id), inArray(pedidosPecas.status, ['atendido', 'recusado']))).returning();
    if (!p) throw new BadRequestException('Este pedido já está aguardando.');
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'reabrir', entidade: 'pedido_pecas', entidadeId: id });
    return p;
  }
}

export { acertos };
