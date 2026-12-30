import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpException, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { DB, type Db } from '../comum/db.module';
import { consultasCpf, usuarios } from '../db/schema';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { validar } from '../comum/validacao';
import { SegredosService } from '../segredos/segredos.service';
import { INTEGRACOES, NOMES_PERMITIDOS, SECRETOS } from '../segredos/campos';
import { AsaasService } from './asaas.service';
import { PagBankService } from './pagbank.service';
import { FiscalService } from '../fiscal/fiscal.service';
import { Permissao, Usuario, temPermissao, type UsuarioLogado } from '../comum/auth';
import { cpfValido, soDigitos } from '../comum/documentos';
import { AuditoriaService } from '../comum/auditoria.service';
import { AssertivaService, type DadosCredito } from './assertiva.service';
import { EmailService } from './email.service';
import { JueriService } from '../jueri/jueri.service';
import { ErroIa, IaService } from '../ia/ia.service';
import { GoogleService } from '../agenda/google.service';
import { MlClienteService } from '../marketplace/ml-cliente.service';

@Controller('integracoes')
export class IntegracoesController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly assertiva: AssertivaService,
    private readonly email: EmailService,
    private readonly auditoria: AuditoriaService,
    private readonly segredos: SegredosService,
    private readonly asaas: AsaasService,
    private readonly fiscal: FiscalService,
    private readonly jueri: JueriService,
    private readonly ia: IaService,
    private readonly google: GoogleService,
    private readonly pagbank: PagBankService,
    private readonly ml: MlClienteService,
  ) {}

  private ligada(chave: string) {
    const v = (n: string) => !!this.segredos.v(n);
    if (chave === 'ia') return this.ia.texto || this.ia.imagem;
    if (chave === 'cra') return ['CRA_URL', 'CRA_USUARIO', 'CRA_SENHA', 'CRA_CODIGO'].every(v);
    if (chave === 'google') return v('GOOGLE_CLIENT_ID') && v('GOOGLE_CLIENT_SECRET');
    if (chave === 'mercado_livre') return this.ml.configurado;
    if (chave === 'push') return v('FIREBASE_CONTA_SERVICO') || (v('APNS_CHAVE_P8') && v('APNS_KEY_ID') && v('APNS_TEAM_ID'));
    if (chave === 'meta_ads') return !!(this.segredos.v('META_ADS_TOKEN') && this.segredos.v('META_ADS_CONTA'));
    if (chave === 'jueri') return this.jueri.configurado;
    return chave === 'email' ? this.email.configurado : chave === 'asaas' ? this.asaas.configurado : chave === 'fiscal' ? this.fiscal.configurado : chave === 'assertiva' ? this.assertiva.configurada : false;
  }

  /** Campos de cada integração para a tela. Senhas nunca voltam: só se estão preenchidas e os últimos caracteres. */
  @Get()
  @Permissao('configuracoes', 'ver')
  listar(@Usuario() u: UsuarioLogado) {
    const podeVer = temPermissao(u.permissoes, 'configuracoes', 'editar');
    const dominio = process.env.PAINEL_URL ?? (process.env.DOMINIO ? `https://${process.env.DOMINIO}` : '');
    return INTEGRACOES.map((i) => ({
      ...i,
      ligada: this.ligada(i.chave),
      ambiente: i.chave === 'asaas' ? this.asaas.ambiente : i.chave === 'fiscal' ? this.fiscal.ambiente : i.chave === 'ia' ? ([this.ia.texto && 'Claude', this.ia.imagem && 'OpenAI'].filter(Boolean).join(' e ') || null) : null,
      extra: i.chave === 'asaas' ? { webhookUrl: `${dominio}/api/webhooks/asaas` } : null,
      campos: i.campos.map((c) => {
        const v = this.segredos.v(c.nome);
        return {
          ...c,
          preenchido: !!v,
          origem: this.segredos.origem(c.nome),
          ilegivel: this.segredos.ilegivel(c.nome),
          valor: !c.secreto || (c.mostrar && podeVer) ? v ?? '' : null,
          final: c.secreto && v && v.length > 8 ? v.slice(-4) : null,
        };
      }),
    }));
  }

  /** Grava os campos de uma integração. Campo omitido fica como está; null apaga o que foi salvo pela tela. */
  @Put(':chave')
  @Permissao('configuracoes', 'editar')
  async salvar(@Usuario() u: UsuarioLogado, @Param('chave') chave: string, @Body() body: unknown) {
    const integ = INTEGRACOES.find((i) => i.chave === chave);
    if (!integ) throw new NotFoundException('Integração desconhecida.');
    const { valores } = validar(z.object({ valores: z.record(z.string(), z.string().max(8000, 'Valor grande demais').nullable()) }), body);
    const mudou: string[] = [];
    for (const [nome, valor] of Object.entries(valores)) {
      if (!NOMES_PERMITIDOS.has(nome) || !integ.campos.some((c) => c.nome === nome)) throw new BadRequestException(`Campo desconhecido: ${nome}`);
      const campo = integ.campos.find((c) => c.nome === nome)!;
      const v = valor === null ? null : valor.trim();
      if (v && campo.opcoes && !campo.opcoes.some(([o]) => o === v)) throw new BadRequestException(`Valor inválido em ${campo.rotulo}.`);
      if (SECRETOS.has(nome) && v === '') continue; // senha em branco = manter a atual
      await this.segredos.salvar(nome, v || null, u.id);
      mudou.push(nome);
    }
    // Nunca registra o valor na auditoria, só quais campos mudaram.
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: `integracao:${chave}`, dados: { campos: mudou } });
    return { ok: true, ligada: this.ligada(chave) };
  }

  /** Gera um token aleatório (ex.: token do webhook do Asaas). */
  @Post(':chave/gerar/:nome')
  @Permissao('configuracoes', 'editar')
  async gerar(@Usuario() u: UsuarioLogado, @Param('chave') chave: string, @Param('nome') nome: string) {
    const campo = INTEGRACOES.find((i) => i.chave === chave)?.campos.find((c) => c.nome === nome);
    if (!campo?.gerar) throw new BadRequestException('Este campo não é gerado pelo sistema.');
    const valor = randomBytes(24).toString('hex');
    await this.segredos.salvar(nome, valor, u.id);
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'gerar_token', entidade: `integracao:${chave}`, dados: { campo: nome } });
    return { valor };
  }

  /** Testa a conexão com as credenciais atuais. */
  @Post(':chave/testar')
  @Permissao('configuracoes', 'editar')
  async testar(@Usuario() u: UsuarioLogado, @Param('chave') chave: string) {
    if (chave === 'email') return this.email.testar(u.email);
    if (chave === 'asaas') return this.asaas.testar();
    if (chave === 'pagbank') return this.pagbank.testar();
    if (chave === 'fiscal') return this.fiscal.testar();
    if (chave === 'assertiva') return this.assertiva.testar();
    if (chave === 'jueri') return this.jueri.testar();
    if (chave === 'google') return this.google.testar();
    if (chave === 'mercado_livre') return this.ml.testar();
    if (chave === 'ia') {
      if (!this.ia.texto) return { ok: true, mensagem: 'Só a chave da OpenAI está preenchida: as fotos de catálogo ficam ligadas. Para testar o Claude, cole a chave dele.' };
      try {
        await this.ia.perguntar({ recurso: 'teste', sistema: 'Responda só com a palavra: ok', mensagens: [{ role: 'user', content: 'Teste de conexão.' }], maxTokens: 10, usuarioId: u.id });
      } catch (e) {
        if (e instanceof ErroIa) throw new BadRequestException(e.message);
        throw e;
      }
      return { ok: true, mensagem: `O Claude respondeu (modelo ${this.ia.modelo}). O agente, a sugestão de resposta, a maleta e o reconhecimento da peça já podem ser usados.` };
    }
    if (chave === 'meta_ads') {
      const conta = (this.segredos.v('META_ADS_CONTA') ?? '').replace(/^act_/, '');
      const base = (process.env.META_ADS_URL ?? 'https://graph.facebook.com/v21.0').replace(/\/$/, '');
      const res = await fetch(`${base}/act_${conta}?fields=name,currency`, { headers: { authorization: `Bearer ${this.segredos.v('META_ADS_TOKEN')}` } });
      const j = (await res.json().catch(() => ({}))) as { name?: string; currency?: string; error?: { message?: string } };
      if (!res.ok) throw new BadRequestException(`O Meta recusou: ${j.error?.message ?? res.status}`);
      return { ok: true, mensagem: `Conectado à conta de anúncios "${j.name}" (${j.currency}).` };
    }
    if (INTEGRACOES.some((i) => i.chave === chave)) return { ok: true, mensagem: 'Credenciais salvas. Esta integração é conferida na primeira vez que for usada.' };
    throw new NotFoundException('Integração desconhecida.');
  }

  /** Situação de cada integração, para a tela Configurações › Integrações. */
  @Get('status')
  @Permissao('configuracoes', 'ver')
  status() {
    return [
      { chave: 'assertiva', nome: 'Assertiva (consulta de CPF)', ligada: this.assertiva.configurada, versao: 1 },
      { chave: 'email', nome: 'E-mail (códigos de assinatura e avisos)', ligada: this.email.configurado, versao: 1 },
      { chave: 'asaas', nome: 'Asaas (boletos e Pix)', ligada: this.asaas.configurado, versao: 1 },
      { chave: 'fiscal', nome: 'Emissor fiscal (NF-e e NFC-e)', ligada: this.fiscal.configurado, versao: 1 },
      { chave: 'whatsapp', nome: 'WhatsApp oficial', ligada: false, versao: 2 },
      { chave: 'serasa', nome: 'Serasa', ligada: false, versao: 2 },
    ];
  }

  /** Cada consulta custa dinheiro e envolve dado pessoal: exige permissão de cadastro e fica registrada. */
  @Get('assertiva/cpf/:cpf')
  async consultarCpf(@Usuario() u: UsuarioLogado, @Param('cpf') cpfBruto: string) {
    if (!temPermissao(u.permissoes, 'rede', 'criar') && !temPermissao(u.permissoes, 'cadastros', 'criar')) {
      throw new ForbiddenException('Você não tem permissão para consultar CPF.');
    }
    const cpf = soDigitos(cpfBruto);
    if (!cpfValido(cpf)) throw new BadRequestException('CPF inválido.');
    const { bruto, ...dados } = await this.assertiva.consultarCpf(cpf);
    // Na mesma busca: análise de crédito (score, protestos, débitos, cheques, ações, renda). Se falhar, o cadastro sai igual.
    let credito: Omit<DadosCredito, 'bruto'> | { erro: string } | null = null;
    let brutoCredito: unknown = null;
    if (process.env.ASSERTIVA_CREDITO !== '0') {
      try {
        const { bruto: b, ...c } = await this.assertiva.consultarCredito(cpf);
        credito = c;
        brutoCredito = b;
      } catch (e) {
        credito = { erro: e instanceof HttpException ? String((e.getResponse() as { mensagem?: string })?.mensagem ?? e.message) : (e as Error).message };
      }
    }
    const tudo = { ...dados, credito };
    const [c] = await this.db.insert(consultasCpf).values({ cpf, protocolo: dados.completo.protocolo, dados: tudo, bruto: { localize: bruto, credito: brutoCredito } as object, usuarioId: u.id }).returning({ id: consultasCpf.id, criadoEm: consultasCpf.criadoEm });
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'consulta_cpf', entidade: 'assertiva', entidadeId: cpf.slice(0, 3) + '*****' + cpf.slice(-3) });
    return { ...tudo, consultaId: c.id, consultadoEm: c.criadoEm };
  }

  /** Histórico de todas as consultas de CPF (quem consultou, quando e o nome que veio). */
  @Get('assertiva/consultas')
  async historico(@Usuario() u: UsuarioLogado, @Query('busca') busca?: string, @Query('pagina') paginaTxt?: string) {
    if (!['rede', 'cadastros'].some((m) => temPermissao(u.permissoes, m, 'ver'))) throw new ForbiddenException('Sem permissão.');
    const pagina = Math.max(1, Number(paginaTxt) || 1);
    const f: SQL[] = [];
    const b = (busca ?? '').trim();
    if (b) {
      const dig = b.replace(/\D/g, '');
      f.push(or(...(dig.length >= 3 ? [ilike(consultasCpf.cpf, `%${dig}%`)] : []), sql`${consultasCpf.dados}->>'nome' ilike ${'%' + b + '%'}`)!);
    }
    const itens = await this.db
      .select({ id: consultasCpf.id, cpf: consultasCpf.cpf, nome: sql<string | null>`${consultasCpf.dados}->>'nome'`, criadoEm: consultasCpf.criadoEm, por: usuarios.nome, pessoaId: sql<string | null>`(select p.id from pessoas p where p.documento = ${consultasCpf.cpf} order by (p.tipo = 'representante') desc limit 1)`, pessoaTipo: sql<string | null>`(select p.tipo from pessoas p where p.documento = ${consultasCpf.cpf} order by (p.tipo = 'representante') desc limit 1)` })
      .from(consultasCpf)
      .leftJoin(usuarios, eq(usuarios.id, consultasCpf.usuarioId))
      .where(f.length ? and(...f) : undefined)
      .orderBy(desc(consultasCpf.criadoEm))
      .limit(50)
      .offset((pagina - 1) * 50);
    return { itens, pagina };
  }

  @Get('assertiva/consultas/:id')
  async consulta(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    if (!['rede', 'cadastros'].some((m) => temPermissao(u.permissoes, m, 'ver'))) throw new ForbiddenException('Sem permissão.');
    const [c] = await this.db.select({ c: consultasCpf, por: usuarios.nome }).from(consultasCpf).leftJoin(usuarios, eq(usuarios.id, consultasCpf.usuarioId)).where(eq(consultasCpf.id, id));
    if (!c) throw new NotFoundException('Consulta não encontrada.');
    return { ...(c.c.dados as object), cpf: c.c.cpf, consultaId: c.c.id, consultadoEm: c.c.criadoEm, consultadoPor: c.por };
  }

  /** Última consulta guardada deste CPF (para a ficha mostrar sem pagar de novo). */
  @Get('assertiva/cpf/:cpf/ultima')
  async ultimaConsulta(@Usuario() u: UsuarioLogado, @Param('cpf') cpfBruto: string) {
    if (!['rede', 'cadastros'].some((m) => temPermissao(u.permissoes, m, 'ver'))) throw new ForbiddenException('Sem permissão.');
    const cpf = soDigitos(cpfBruto);
    const [c] = await this.db
      .select({ id: consultasCpf.id, dados: consultasCpf.dados, criadoEm: consultasCpf.criadoEm, por: usuarios.nome })
      .from(consultasCpf)
      .leftJoin(usuarios, eq(usuarios.id, consultasCpf.usuarioId))
      .where(eq(consultasCpf.cpf, cpf))
      .orderBy(desc(consultasCpf.criadoEm))
      .limit(1);
    return c ? { ...(c.dados as object), consultaId: c.id, consultadoEm: c.criadoEm, consultadoPor: c.por } : null;
  }
}
