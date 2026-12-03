import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { DB, type Db } from '../comum/db.module';
import { AuditoriaService } from '../comum/auditoria.service';
import { CanaisService } from '../crm/canais.service';
import { CrmService } from '../crm/crm.service';
import { acertos, crmCanais, empresas, maletaItens, maletas, pessoas, produtos, titulos } from '../db/schema';
import { EmailService } from '../integracoes/email.service';
import { LOGO_PNG_BASE64 } from './logo-comprovante';

const reais = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const br = (d: string | null | undefined) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const FORMA: Record<string, string> = { pix: 'Pix', boleto: 'Boleto', dinheiro: 'Dinheiro', debito: 'Cartão de débito', credito: 'Cartão de crédito', cartao: 'Cartão', deposito: 'Depósito', transferencia: 'Transferência', promissoria: 'Promissória', credito_consultora: 'Crédito', acerto: 'Acerto' };
const formatarDoc = (d: string | null) => {
  const n = (d ?? '').replace(/\D/g, '');
  if (n.length === 14) return n.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  if (n.length === 11) return n.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return d ?? '';
};

export interface DadosComprovante {
  id: string;
  empresa: { nome: string; cnpj: string; ie: string; endereco: string; telefone: string; email: string };
  pessoa: { id: string | null; nome: string; telefone: string | null; email: string | null };
  tipo: 'receber' | 'pagar';
  vencimento: string;
  pagoEm: string;
  parcela: string;
  descricao: string;
  valorCobrado: number;
  desconto: number;
  acrescimo: number;
  total: number;
  forma: string;
  /** Parcela de acerto de maleta: o resumo do acerto, como o Jueri mostra. */
  acerto?: { pedido: number; qtdInicial: number; valorInicial: number; qtdVendida: number; valorVendido: number; comissaoPb: number; comissao: number; dataPrevista: string; dataAcerto: string; vendidas: { codigo: string; referencia: string; descricao: string; quantidade: number; preco: number }[] } | null;
}

/** Comprovante de pagamento (não fiscal) de um título baixado: dados, PDF e envio por WhatsApp ou e-mail. */
@Injectable()
export class ComprovanteService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly email: EmailService,
    private readonly crm: CrmService,
    private readonly canais: CanaisService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async dados(id: string): Promise<DadosComprovante> {
    const [r] = await this.db
      .select({ t: titulos, e: empresas, p: { id: pessoas.id, nome: pessoas.nome, telefone: pessoas.telefone1, email: pessoas.email } })
      .from(titulos)
      .innerJoin(empresas, eq(empresas.id, titulos.empresaId))
      .leftJoin(pessoas, eq(pessoas.id, titulos.pessoaId))
      .where(eq(titulos.id, id));
    if (!r) throw new NotFoundException('Título não encontrado.');
    const t = r.t;
    if (t.status !== 'pago' || !t.pagoEm) throw new BadRequestException('Só sai comprovante de conta já paga (dê baixa primeiro).');
    const pago = t.valorPago ?? t.valor;
    // Contas do Jueri sem cadastro trazem o nome na descrição ("… · Fulana").
    const nomeDescricao = /·\s*([^·(]+?)\s*(\(|$)/.exec(t.descricao)?.[1] ?? null;
    let acerto: DadosComprovante['acerto'] = null;
    if (t.origemTipo === 'acerto' && t.origemId) {
      const [a] = await this.db.select({ a: acertos, m: maletas }).from(acertos).innerJoin(maletas, eq(maletas.id, acertos.maletaId)).where(eq(acertos.id, t.origemId));
      if (a) {
        const itens = await this.db.select({ enviada: maletaItens.enviada, preco: maletaItens.preco }).from(maletaItens).where(eq(maletaItens.maletaId, a.m.id));
        const r = a.a.resultado as { totalVendido: number; comissao: number; comissaoPb: number; pecas: { vendidas: number }; itensVendidos?: { produtoId: string; quantidade: number; preco: number }[] };
        // Peças vendidas neste acerto. Acertos antigos não guardavam a lista: se for o único acerto da maleta, vale o que a maleta registra como vendido.
        let lista = r.itensVendidos ?? null;
        if (!lista) {
          const outros = await this.db.select({ id: acertos.id }).from(acertos).where(eq(acertos.maletaId, a.m.id));
          if (outros.length === 1) lista = (await this.db.select({ produtoId: maletaItens.produtoId, quantidade: maletaItens.vendida, preco: maletaItens.preco }).from(maletaItens).where(eq(maletaItens.maletaId, a.m.id))).filter((x) => x.quantidade > 0);
        }
        const infos = lista?.length ? await this.db.select({ id: produtos.id, codigo: produtos.codigoBarras, referencia: produtos.referencia, descricao: produtos.descricao }).from(produtos).where(inArray(produtos.id, lista.map((x) => x.produtoId))) : [];
        const vendidas = (lista ?? []).map((x) => { const p = infos.find((i) => i.id === x.produtoId); return { codigo: p?.codigo ?? '', referencia: p?.referencia ?? '', descricao: p?.descricao ?? 'Peça', quantidade: x.quantidade, preco: x.preco }; }).sort((x, y) => x.descricao.localeCompare(y.descricao));
        acerto = {
          pedido: a.m.numero,
          qtdInicial: itens.reduce((x, i) => x + i.enviada, 0),
          valorInicial: itens.reduce((x, i) => x + i.enviada * i.preco, 0),
          qtdVendida: r.pecas?.vendidas ?? 0,
          valorVendido: r.totalVendido ?? 0,
          comissaoPb: r.comissaoPb ?? 0,
          comissao: r.comissao ?? 0,
          dataPrevista: a.m.dataLimite,
          dataAcerto: a.a.data,
          vendidas,
        };
      }
    }
    return {
      acerto,
      id: t.id,
      empresa: { nome: r.e.razaoSocial || r.e.nome, cnpj: formatarDoc(r.e.cnpj), ie: r.e.inscricaoEstadual ?? '', endereco: [r.e.endereco, !r.e.endereco && r.e.cidade ? `${r.e.cidade}${r.e.uf ? ` - ${r.e.uf}` : ''}` : null].filter(Boolean).join(''), telefone: r.e.telefone ?? '', email: r.e.email ?? '' },
      pessoa: { id: r.p?.id ?? null, nome: r.p?.nome ?? nomeDescricao ?? '—', telefone: r.p?.telefone ?? null, email: r.p?.email ?? null },
      tipo: t.tipo === 'pagar' ? 'pagar' : 'receber',
      vencimento: t.vencimento,
      pagoEm: t.pagoEm,
      parcela: `${t.parcela}/${t.totalParcelas}`,
      descricao: t.descricao,
      valorCobrado: t.valor,
      desconto: Math.max(0, t.valor - pago),
      acrescimo: Math.max(0, pago - t.valor),
      total: pago,
      forma: t.formaPagamento ? (FORMA[t.formaPagamento] ?? t.formaPagamento.charAt(0).toUpperCase() + t.formaPagamento.slice(1)) : '—',
    };
  }

  /** PDF no formato de cupom (80 mm), como o do Jueri. */
  async pdf(id: string) {
    const d = await this.dados(id);
    const doc = await PDFDocument.create();
    doc.setTitle(`Comprovante de pagamento - ${d.pessoa.nome}`);
    doc.setAuthor(d.empresa.nome);
    const fonte = await doc.embedFont(StandardFonts.Helvetica);
    const negrito = await doc.embedFont(StandardFonts.HelveticaBold);
    const L = 300;
    const M = 16;
    // Bobina: a altura cresce com a lista de peças vendidas e no fim é cortada no que foi usado.
    const H = 820 + (d.acerto?.vendidas.length ?? 0) * 40;
    const pagina = doc.addPage([L, H]);
    let y = H - M;
    const cor = rgb(0.12, 0.1, 0.09);
    // Helvetica padrão só tem caracteres latinos: troca o que não couber (emoji, aspas curvas) para não quebrar o PDF.
    const limpo = (s: string) => s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[–—]/g, '-').replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
    const quebrar = (s: string, f: PDFFont, tam: number, larg: number) => {
      const out: string[] = [];
      let linha = '';
      for (const p of limpo(s).split(/\s+/)) {
        const t = linha ? `${linha} ${p}` : p;
        if (f.widthOfTextAtSize(t, tam) > larg && linha) {
          out.push(linha);
          linha = p;
        } else linha = t;
      }
      if (linha) out.push(linha);
      return out;
    };
    const texto = (pg: PDFPage, s: string, x: number, f: PDFFont, tam: number, alinhar: 'e' | 'c' | 'd' = 'e') => {
      const t = limpo(s);
      const w = f.widthOfTextAtSize(t, tam);
      pg.drawText(t, { x: alinhar === 'c' ? (L - w) / 2 : alinhar === 'd' ? L - M - w : x, y, size: tam, font: f, color: cor });
    };
    const tracejado = () => {
      y -= 6;
      pagina.drawLine({ start: { x: M, y }, end: { x: L - M, y }, thickness: 0.6, color: cor, dashArray: [3, 2] });
      y -= 12;
    };
    const par = (rotulo: string, valor: string, forte = false) => {
      const linhas = quebrar(valor, forte ? negrito : fonte, 9, L - 2 * M - 110);
      texto(pagina, rotulo, M, negrito, 9);
      for (const [i, l] of linhas.entries()) {
        texto(pagina, l, 0, forte ? negrito : fonte, 9, 'd');
        if (i < linhas.length - 1) y -= 11;
      }
      y -= 13;
    };

    // Cabeçalho: logo + dados da empresa
    const logo = await doc.embedPng(Buffer.from(LOGO_PNG_BASE64, 'base64'));
    const lw = 70;
    const lh = (logo.height / logo.width) * lw;
    pagina.drawImage(logo, { x: M, y: y - lh, width: lw, height: lh });
    const xTexto = M + lw + 8;
    let yCab = y - 2;
    for (const [linhas, f, tam] of [[quebrar(d.empresa.nome.toUpperCase(), negrito, 8.5, L - xTexto - M), negrito, 8.5], [quebrar(d.empresa.endereco, fonte, 7.5, L - xTexto - M), fonte, 7.5]] as const) {
      for (const l of linhas) {
        yCab -= tam + 1.5;
        pagina.drawText(l, { x: xTexto, y: yCab, size: tam, font: f, color: cor });
      }
    }
    y = Math.min(y - lh, yCab) - 14;
    if (d.empresa.cnpj || d.empresa.telefone) {
      texto(pagina, d.empresa.cnpj ? `CNPJ: ${d.empresa.cnpj}` : '', M, negrito, 8);
      if (d.empresa.telefone) texto(pagina, `Tel: ${d.empresa.telefone}`, 0, negrito, 8, 'd');
      y -= 11;
    }
    if (d.empresa.ie || d.empresa.email) {
      texto(pagina, d.empresa.ie ? `IE: ${d.empresa.ie}` : '', M, negrito, 8);
      if (d.empresa.email) texto(pagina, d.empresa.email, 0, fonte, 8, 'd');
      y -= 11;
    }
    tracejado();
    y -= 4;
    texto(pagina, 'COMPROVANTE DE PAGAMENTO', 0, negrito, 13, 'c');
    y -= 15;
    texto(pagina, 'NÃO É UM DOCUMENTO FISCAL', 0, negrito, 8.5, 'c');
    y -= 4;
    tracejado();
    par('DATA VENCIMENTO', br(d.vencimento));
    par('DATA PAGAMENTO', br(d.pagoEm));
    par('PARCELA', d.parcela);
    par('DESCRIÇÃO', d.descricao);
    par(d.tipo === 'pagar' ? 'FAVORECIDO' : 'CONTATO', d.pessoa.nome);
    tracejado();
    if (d.acerto) {
      const a = d.acerto;
      texto(pagina, 'ACERTO DA MALETA', 0, negrito, 9.5, 'c');
      y -= 15;
      par('PEDIDO Nº', String(a.pedido));
      par('QTD. PEDIDO INICIAL', `${a.qtdInicial} peças`);
      par('VALOR PEDIDO INICIAL', reais(a.valorInicial));
      par('QTD. VENDIDA', `${a.qtdVendida} peças`);
      par('VALOR VENDIDO', reais(a.valorVendido), true);
      par(`COMISSÃO (${(a.comissaoPb / 100).toLocaleString('pt-BR')}%)`, reais(a.comissao));
      par('ACERTO PREVISTO', br(a.dataPrevista));
      par('ACERTO REALIZADO', br(a.dataAcerto));
      tracejado();
      if (a.vendidas.length) {
        texto(pagina, 'PEÇAS VENDIDAS', 0, negrito, 9.5, 'c');
        y -= 15;
        for (const v of a.vendidas) {
          const linhas = quebrar(`${v.quantidade}x ${v.descricao}`, fonte, 8.5, L - 2 * M - 70);
          for (const [i, l] of linhas.entries()) {
            texto(pagina, l, M, fonte, 8.5);
            if (i === 0) texto(pagina, reais(v.preco * v.quantidade), 0, fonte, 8.5, 'd');
            y -= 10.5;
          }
          texto(pagina, `Cód. ${v.codigo}${v.referencia ? ` · Ref. ${v.referencia}` : ''}${v.quantidade > 1 ? ` · ${reais(v.preco)} cada` : ''}`, M + 8, fonte, 7);
          y -= 12;
        }
        par('TOTAL DAS PEÇAS', `${a.vendidas.reduce((x, v) => x + v.quantidade, 0)} peças · ${reais(a.vendidas.reduce((x, v) => x + v.quantidade * v.preco, 0))}`, true);
        tracejado();
      }
    }
    par('VALOR COBRADO', reais(d.valorCobrado));
    par('DESCONTO', reais(d.desconto));
    par('ACRÉSCIMO', reais(d.acrescimo));
    par('TOTAL', reais(d.total), true);
    tracejado();
    par('FORMA PAGAMENTO', d.forma);
    y -= 10;
    texto(pagina, `Emitido em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`, 0, fonte, 7, 'c');
    // Corta a página na altura usada.
    const usado = H - y + M;
    pagina.setSize(L, usado);
    pagina.translateContent(0, -(H - usado));
    return { arquivo: Buffer.from(await doc.save()), nome: `comprovante-${d.pagoEm}-${d.pessoa.nome.split(' ')[0].toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '') || 'pagamento'}.pdf`, dados: d };
  }

  async enviar(id: string, via: { whatsapp: boolean; email: boolean }, usuarioId: string) {
    const { arquivo, nome, dados: d } = await this.pdf(id);
    const legenda = `Olá, ${d.pessoa.nome.split(' ')[0]}! Segue o comprovante do pagamento de ${reais(d.total)} (${d.descricao}), recebido em ${br(d.pagoEm)}.\n\nObrigada!\n${d.empresa.nome.includes('ARITANA') || /aritana/i.test(d.empresa.nome) ? 'Aritana Semijoias' : d.empresa.nome}`;
    const r: { whatsapp?: string; email?: string } = {};
    if (via.whatsapp) {
      if (!d.pessoa.telefone) r.whatsapp = 'sem telefone no cadastro';
      else {
        try {
          const cs = await this.db.select({ id: crmCanais.id, tipo: crmCanais.tipo }).from(crmCanais).where(and(eq(crmCanais.ativo, true), isNull(crmCanais.excluidoEm))).orderBy(asc(crmCanais.criadoEm));
          const canal = cs.find((c) => c.tipo !== 'oficial' && c.tipo !== 'instagram') ?? cs.find((c) => c.tipo !== 'instagram');
          if (!canal) throw new Error('nenhum número de WhatsApp ativo no CRM');
          const contato = await this.crm.garantirContato({ telefone: d.pessoa.telefone, nome: d.pessoa.nome, pessoaId: d.pessoa.id });
          const cv = await this.canais.garantirConversa(contato.id, canal.id, 'resolvida');
          await this.canais.enviar({ conversaId: cv.id, tipo: 'documento', texto: legenda, midia: { conteudo: arquivo, mime: 'application/pdf', nome }, usuarioId });
          r.whatsapp = 'enviado';
        } catch (e) {
          r.whatsapp = `não foi: ${(e as Error).message}`;
        }
      }
    }
    if (via.email) {
      if (!d.pessoa.email) r.email = 'sem e-mail no cadastro';
      else {
        try {
          await this.email.enviar(d.pessoa.email, `Comprovante de pagamento - ${br(d.pagoEm)}`, legenda, [{ nome, conteudo: arquivo, mime: 'application/pdf' }]);
          r.email = 'enviado';
        } catch (e) {
          r.email = `não foi: ${(e as Error).message}`;
        }
      }
    }
    await this.auditoria.registrar({ usuarioId, acao: 'enviar_comprovante', entidade: 'titulo', entidadeId: id, dados: r });
    return r;
  }
}
