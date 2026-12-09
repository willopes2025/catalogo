import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { aplicarPercentual, formatarReais, somarDias } from '@aritana/regras';
import { DB, type Db } from '../comum/db.module';
import type { Tx } from '../db/client';
import { AuditoriaService } from '../comum/auditoria.service';
import { EstoqueService } from '../estoque/estoque.service';
import { ConfiguracoesService } from '../configuracoes/configuracoes.service';
import { acertos, creditos, empresas, locaisEstoque, maletaItens, maletas, ordensServico, ordensServicoItens, produtos, servicos, titulos, vendaItens, vendas } from '../db/schema';
import { DocumentosService } from '../documentos/documentos.service';
import { hoje } from '../maletas/maletas.service';
import { PlanoContasService } from '../financeiro/plano.service';

export interface ItemNovaOS {
  codigo: string;
  quantidade?: number;
  servicoIds?: string[];
  defeito?: string | null;
}

export interface NovaOS {
  tipo: 'garantia' | 'conserto' | 'interna' | 'orcamento';
  /** Várias peças, cada uma com os seus serviços. `codigoProduto` continua valendo para uma peça só. */
  itens?: ItemNovaOS[];
  /** OS interna: local de onde a peça sai do estoque. */
  localId?: string | null;
  clienteId?: string | null;
  representanteId?: string | null;
  codigoProduto?: string | null;
  vendaId?: string | null;
  maletaId?: string | null;
  vendaNumero?: number | null;
  maletaNumero?: number | null;
  dataCompra?: string | null;
  defeito: string;
  prestadorId?: string | null;
  servicoId?: string | null;
  valor?: number;
  previsao?: string | null;
  observacao?: string | null;
}

/**
 * Garantia (defeito dentro do prazo do Código de Defesa do Consumidor) e conserto pago.
 * Na troca, a peça nova sai do estoque escolhido e a peça com defeito entra no local "Avarias e garantia",
 * de onde segue para o fornecedor ou para descarte.
 */
@Injectable()
export class GarantiaService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly estoque: EstoqueService,
    private readonly config: ConfiguracoesService,
    private readonly auditoria: AuditoriaService,
    private readonly plano: PlanoContasService,
    private readonly documentos: DocumentosService,
  ) {}

  /** Produto pelo código de barras ou pela referência. */
  private async produtoPorCodigo(tx: Tx, codigo: string) {
    const c = codigo.trim();
    const [p] = await tx.select().from(produtos).where(eq(produtos.codigoBarras, c));
    const [r] = p ? [p] : await tx.select().from(produtos).where(eq(produtos.referencia, c)).limit(1);
    if (!r) throw new NotFoundException(`Código ${c} não cadastrado.`);
    return r;
  }

  /** Peças da ordem. Ordens antigas, de uma peça só, sem itens gravados, viram uma lista de uma peça. */
  async itensDaOS(tx: Tx | Db, os: { id: string; produtoId: string | null }) {
    const l = await tx.select().from(ordensServicoItens).where(eq(ordensServicoItens.osId, os.id));
    if (l.length) return l;
    return os.produtoId ? [{ id: '', osId: os.id, produtoId: os.produtoId, quantidade: 1, preco: 0, servicos: [] as string[], valor: 0, defeito: null }] : [];
  }

  /** Resolve os códigos e os serviços das peças e calcula o valor de cada uma. */
  private async montarItens(tx: Tx, itens: ItemNovaOS[]) {
    const ids = [...new Set(itens.flatMap((i) => i.servicoIds ?? []))];
    const tabela = ids.length ? await tx.select().from(servicos).where(inArray(servicos.id, ids)) : [];
    if (tabela.length !== ids.length) throw new BadRequestException('Serviço não encontrado. Atualize a página.');
    const valorServ = new Map(tabela.map((x) => [x.id, x.valor]));
    const out: { produtoId: string; descricao: string; quantidade: number; preco: number; servicos: string[]; valor: number; defeito: string | null }[] = [];
    for (const i of itens) {
      const p = await this.produtoPorCodigo(tx, i.codigo);
      const quantidade = Math.max(1, i.quantidade ?? 1);
      const serv = i.servicoIds ?? [];
      const ja = out.find((o) => o.produtoId === p.id && JSON.stringify(o.servicos) === JSON.stringify(serv));
      if (ja) { ja.quantidade += quantidade; ja.valor = ja.quantidade * serv.reduce((a, s) => a + (valorServ.get(s) ?? 0), 0); continue; }
      out.push({ produtoId: p.id, descricao: p.descricao, quantidade, preco: p.preco, servicos: serv, valor: quantidade * serv.reduce((a, s) => a + (valorServ.get(s) ?? 0), 0), defeito: i.defeito?.trim() || null });
    }
    return out;
  }

  /** Local das peças com defeito; criado na primeira vez, na matriz. */
  private async localAvarias(tx: Tx) {
    const [l] = await tx.select().from(locaisEstoque).where(and(eq(locaisEstoque.nome, 'Avarias e garantia'), eq(locaisEstoque.tipo, 'deposito')));
    if (l) return l;
    const [matriz] = await tx.select().from(empresas).where(eq(empresas.tipo, 'matriz')).limit(1);
    const [novo] = await tx.insert(locaisEstoque).values({ empresaId: matriz.id, nome: 'Avarias e garantia', tipo: 'deposito' }).returning();
    return novo;
  }

  async criar(d: NovaOS, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const brutos: ItemNovaOS[] = d.itens?.length ? d.itens : d.codigoProduto ? [{ codigo: d.codigoProduto, quantidade: 1, servicoIds: d.servicoId ? [d.servicoId] : [] }] : [];
      const itens = await this.montarItens(tx, brutos);
      const produtoId = itens[0]?.produtoId ?? null;
      let clienteId = d.clienteId ?? null;
      let representanteId = d.representanteId ?? null;
      let dataCompra = d.dataCompra ?? null;
      // No balcão é mais fácil digitar o número impresso no recibo ou no pedido da maleta.
      if (!d.vendaId && d.vendaNumero) {
        const [v] = await tx.select({ id: vendas.id }).from(vendas).where(eq(vendas.numero, d.vendaNumero));
        if (!v) throw new NotFoundException(`Venda nº ${d.vendaNumero} não encontrada.`);
        d.vendaId = v.id;
      }
      if (!d.maletaId && d.maletaNumero) {
        const [m] = await tx.select({ id: maletas.id }).from(maletas).where(eq(maletas.numero, d.maletaNumero));
        if (!m) throw new NotFoundException(`Maleta nº ${d.maletaNumero} não encontrada.`);
        d.maletaId = m.id;
      }
      // Venda da loja: a cliente e a data vêm da venda, e a peça precisa ser dela.
      if (d.vendaId) {
        const [v] = await tx.select().from(vendas).where(eq(vendas.id, d.vendaId));
        if (!v) throw new NotFoundException('Venda não encontrada.');
        clienteId = clienteId ?? v.clienteId;
        dataCompra = dataCompra ?? v.criadoEm.toISOString().slice(0, 10);
        for (const i of itens) {
          const [it] = await tx.select().from(vendaItens).where(and(eq(vendaItens.vendaId, v.id), eq(vendaItens.produtoId, i.produtoId)));
          if (!it) throw new BadRequestException(`${i.descricao} não faz parte da venda informada.`);
        }
      }
      // Peça vendida pela representante: vem de uma maleta dela.
      if (d.maletaId) {
        const [m] = await tx.select().from(maletas).where(eq(maletas.id, d.maletaId));
        if (!m) throw new NotFoundException('Maleta não encontrada.');
        representanteId = representanteId ?? m.representanteId;
        for (const i of itens) {
          const [it] = await tx.select().from(maletaItens).where(and(eq(maletaItens.maletaId, m.id), eq(maletaItens.produtoId, i.produtoId)));
          if (!it) throw new BadRequestException(`${i.descricao} não esteve nesta maleta.`);
        }
      }
      // OS interna: peça da própria Aritana (quebrou na loja, no mostruário, voltou com defeito) vai para conserto
      // sem cliente nem revendedora. Sai do estoque de venda e fica em "Avarias e garantia" até voltar.
      let localOrigemId: string | null = null;
      if (d.tipo === 'interna') {
        if (!itens.length) throw new BadRequestException('Na OS interna, bipe as peças que vão para o conserto.');
        if (!d.localId) throw new BadRequestException('Escolha de qual estoque a peça sai.');
        clienteId = null;
        representanteId = null;
        dataCompra = null;
        localOrigemId = d.localId;
      }
      if (d.tipo === 'garantia' && !dataCompra) throw new BadRequestException('Informe a data da compra para calcular o prazo da garantia.');
      const { prazoDias } = await this.config.ler('regras_garantia', tx);
      const garantiaAte = dataCompra ? somarDias(dataCompra, prazoDias) : null;
      const somaServicos = itens.reduce((a, i) => a + i.valor, 0);
      const cobra = d.tipo === 'conserto' || d.tipo === 'orcamento';
      const [os] = await tx
        .insert(ordensServico)
        .values({
          tipo: d.tipo,
          clienteId,
          representanteId,
          produtoId,
          vendaId: d.vendaId ?? null,
          maletaId: d.maletaId ?? null,
          dataCompra,
          garantiaAte,
          defeito: d.defeito,
          prestadorId: d.prestadorId ?? null,
          servicoId: d.servicoId ?? (itens[0]?.servicos[0] ?? null),
          valor: cobra ? (d.valor ?? somaServicos) : 0,
          localOrigemId,
          previsao: d.previsao ?? null,
          observacao: d.observacao ?? null,
          status: d.prestadorId && d.tipo !== 'orcamento' ? 'na_assistencia' : 'aberta',
          usuarioId,
        })
        .returning();
      if (itens.length) await tx.insert(ordensServicoItens).values(itens.map((i) => ({ osId: os.id, produtoId: i.produtoId, quantidade: i.quantidade, preco: i.preco, servicos: i.servicos, valor: i.valor, defeito: i.defeito })));
      if (d.tipo === 'interna' && localOrigemId) {
        const avarias = await this.localAvarias(tx);
        for (const i of itens) await this.estoque.mover(tx, { produtoId: i.produtoId, origemId: localOrigemId, destinoId: avarias.id, quantidade: i.quantidade, tipo: 'garantia', referenciaTipo: 'ordem_servico', referenciaId: os.id, usuarioId, motivo: `OS interna nº ${os.numero}: peça foi para o conserto` });
      }
      await this.auditoria.registrar({ usuarioId, acao: 'criar', entidade: 'ordem_servico', entidadeId: os.id, dados: { tipo: d.tipo } }, tx);
      return { ...os, foraDoPrazo: !!garantiaAte && garantiaAte < hoje() };
    });
  }

  async enviarAssistencia(id: string, prestadorId: string, previsao: string | null, usuarioId: string) {
    const [os] = await this.db.update(ordensServico).set({ prestadorId, previsao, status: 'na_assistencia' }).where(and(eq(ordensServico.id, id), eq(ordensServico.status, 'aberta'))).returning();
    if (!os) throw new BadRequestException('Só ordens abertas podem ir para a assistência.');
    await this.auditoria.registrar({ usuarioId, acao: 'enviar_assistencia', entidade: 'ordem_servico', entidadeId: id });
    return os;
  }

  /**
   * Quanto a representante pagou pela peça (preço de etiqueta menos a comissão dela): é o crédito da garantia
   * quando não há peça para trocar, e a base da diferença quando a troca é por uma peça mais cara.
   * Comissão: a do acerto da maleta de onde a peça saiu; sem acerto, a regra atual dela.
   */
  async valorPagoPelaRepresentante(id: string, tx?: Tx, precoOutro?: number) {
    const db = tx ?? this.db;
    const [os] = await db.select().from(ordensServico).where(eq(ordensServico.id, id));
    if (!os) throw new NotFoundException('Ordem não encontrada.');
    let preco = precoOutro ?? 0;
    if (precoOutro == null) {
      for (const it of await this.itensDaOS(db, os)) {
        const [item] = os.maletaId ? await db.select({ preco: maletaItens.preco }).from(maletaItens).where(and(eq(maletaItens.maletaId, os.maletaId), eq(maletaItens.produtoId, it.produtoId))).limit(1) : [];
        const [p] = await db.select({ preco: produtos.preco }).from(produtos).where(eq(produtos.id, it.produtoId));
        preco += (item?.preco ?? p?.preco ?? 0) * it.quantidade;
      }
    }
    let comissaoPb = 0;
    let deOnde = 'sem representante';
    if (os.representanteId) {
      const [a] = os.maletaId ? await db.select({ resultado: acertos.resultado }).from(acertos).where(eq(acertos.maletaId, os.maletaId)).orderBy(desc(acertos.criadoEm)).limit(1) : [];
      const pbAcerto = (a?.resultado as { comissaoPb?: number } | undefined)?.comissaoPb;
      if (pbAcerto != null) { comissaoPb = pbAcerto; deOnde = 'comissão do acerto da maleta'; }
      else { comissaoPb = (await this.config.regrasDaRepresentante(os.representanteId, tx)).comissaoAvistaPb; deOnde = 'comissão atual da representante'; }
    }
    const valor = preco - aplicarPercentual(preco, comissaoPb);
    return { preco, comissaoPb, valor, explicacao: `${formatarReais(preco)} de etiqueta − ${comissaoPb / 100}% (${deOnde}) = ${formatarReais(valor)}` };
  }

  /** Decisão sobre a peça: troca, crédito, conserto, devolução ao fornecedor ou recusa. */
  async decidir(id: string, d: { decisao: 'troca' | 'credito' | 'conserto' | 'devolucao_fornecedor' | 'recusada'; motivo?: string | null; codigoTroca?: string | null; codigosTroca?: string[] | null; localId?: string | null; receberPeca: boolean; valorCredito?: number | null; diferenca?: number | null }, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [os] = await tx.select().from(ordensServico).where(eq(ordensServico.id, id)).for('update');
      if (!os) throw new NotFoundException('Ordem não encontrada.');
      if (['concluida', 'cancelada'].includes(os.status)) throw new BadRequestException(`A ordem está ${os.status}.`);
      if (d.decisao === 'recusada' && !d.motivo) throw new BadRequestException('Informe o motivo da recusa (ex.: mau uso, fora do prazo).');
      if (os.tipo === 'interna' && !['conserto', 'devolucao_fornecedor', 'recusada'].includes(d.decisao)) throw new BadRequestException('Na OS interna, escolha conserto, devolução ao fornecedor ou descarte.');
      const ref = { referenciaTipo: 'ordem_servico', referenciaId: id, usuarioId, motivo: `OS nº ${os.numero}` };
      let produtoTrocaId: string | null = null;

      // A peça com defeito fica com a matriz (troca ou devolução ao fornecedor).
      // Peças vindas da maleta pela garantia já entraram em "Avarias e garantia" quando saíram da maleta.
      const jaRecebida = os.origem === 'maleta';
      if (os.tipo !== 'interna' && d.receberPeca && !jaRecebida && (d.decisao === 'troca' || d.decisao === 'devolucao_fornecedor' || d.decisao === 'credito')) {
        const avarias = await this.localAvarias(tx);
        for (const it of await this.itensDaOS(tx, os)) await this.estoque.mover(tx, { produtoId: it.produtoId, destinoId: avarias.id, quantidade: it.quantidade, tipo: 'garantia', ...ref, motivo: `${ref.motivo}: peça com defeito recebida` });
      }
      if (d.decisao === 'troca') {
        const codigos = (d.codigosTroca?.length ? d.codigosTroca : d.codigoTroca ? [d.codigoTroca] : []).map((c) => c.trim()).filter(Boolean);
        if (!codigos.length || !d.localId) throw new BadRequestException('Na troca, bipe a peça nova e escolha de onde ela sai.');
        for (const c of codigos) {
          const p = await this.produtoPorCodigo(tx, c);
          await this.estoque.mover(tx, { produtoId: p.id, origemId: d.localId, quantidade: 1, tipo: 'garantia', ...ref, motivo: `${ref.motivo}: peça entregue na troca` });
          produtoTrocaId = produtoTrocaId ?? p.id;
        }
        if (codigos.length > 1) d.motivo = [d.motivo, `Peças entregues: ${codigos.join(', ')}`].filter(Boolean).join(' · ');
        // Peça nova mais cara: a diferença (já sem a comissão, para a representante) vira conta a receber.
        if (d.diferenca && d.diferenca > 0) {
          const [matriz] = await tx.select().from(empresas).where(eq(empresas.tipo, 'matriz')).limit(1);
          await tx.insert(titulos).values({
            empresaId: matriz.id,
            tipo: 'receber',
            pessoaId: os.representanteId ?? os.clienteId,
            descricao: `Diferença da troca em garantia · OS nº ${os.numero}`,
            categoria: 'Garantia',
            ...(await this.plano.daChave('consertos')),
            valor: d.diferenca,
            vencimento: hoje(),
            status: 'aberto',
            origemTipo: 'ordem_servico',
            origemId: os.id,
          });
        }
      }
      let motivo = d.motivo ?? null;
      if (d.decisao === 'credito') {
        // Sem peça para trocar: a representante recebe crédito do que pagou pela peça, que abate no próximo acerto.
        if (!os.representanteId) throw new BadRequestException('Crédito de garantia é para representante. Para cliente da loja, use troca ou devolução.');
        if (!d.valorCredito || d.valorCredito <= 0) throw new BadRequestException('Informe o valor do crédito.');
        await tx.insert(creditos).values({ pessoaId: os.representanteId, valor: d.valorCredito, descricao: `Garantia · OS nº ${os.numero}`, origemTipo: 'ordem_servico', origemId: os.id, usuarioId });
        motivo = [`Crédito de ${formatarReais(d.valorCredito)} para abater no acerto`, d.motivo].filter(Boolean).join(' · ');
      }
      const status = d.decisao === 'conserto' ? (os.prestadorId ? 'na_assistencia' : 'aberta') : 'concluida';
      const [r] = await tx
        .update(ordensServico)
        .set({ decisao: d.decisao, motivoDecisao: motivo, produtoTrocaId, status, concluidaEm: status === 'concluida' ? new Date() : null })
        .where(eq(ordensServico.id, id))
        .returning();
      await this.auditoria.registrar({ usuarioId, acao: 'decidir', entidade: 'ordem_servico', entidadeId: id, dados: { decisao: d.decisao, valorCredito: d.valorCredito ?? null, diferenca: d.diferenca ?? null } }, tx);
      return r;
    });
  }

  /** Peça voltou da assistência e foi entregue: conserto pago gera o recebimento. */
  async concluir(id: string, valorPago: number, formaPagamento: string | null, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [os] = await tx.select().from(ordensServico).where(eq(ordensServico.id, id)).for('update');
      if (!os) throw new NotFoundException('Ordem não encontrada.');
      if (['concluida', 'cancelada'].includes(os.status)) throw new BadRequestException(`A ordem está ${os.status}.`);
      if (os.tipo === 'orcamento') throw new BadRequestException('Aprove o orçamento antes de concluir.');
      if (os.tipo === 'conserto' && os.valor > 0) {
        const [matriz] = await tx.select().from(empresas).where(eq(empresas.tipo, 'matriz')).limit(1);
        const pago = valorPago >= os.valor;
        await tx.insert(titulos).values({
          empresaId: matriz.id,
          tipo: 'receber',
          pessoaId: os.clienteId ?? os.representanteId,
          descricao: `Conserto · OS nº ${os.numero}`,
          categoria: 'Consertos',
          ...(await this.plano.daChave('consertos')),
          valor: os.valor,
          vencimento: hoje(),
          formaPagamento,
          status: pago ? 'pago' : 'aberto',
          pagoEm: pago ? hoje() : null,
          valorPago: pago ? os.valor : null,
          origemTipo: 'ordem_servico',
          origemId: os.id,
        });
      }
      // Conserto interno pronto: a peça volta para o estoque de onde saiu.
      if (os.tipo === 'interna' && os.localOrigemId && os.decisao !== 'devolucao_fornecedor' && os.decisao !== 'recusada') {
        const avarias = await this.localAvarias(tx);
        for (const it of await this.itensDaOS(tx, os)) await this.estoque.mover(tx, { produtoId: it.produtoId, origemId: avarias.id, destinoId: os.localOrigemId, quantidade: it.quantidade, tipo: 'garantia', referenciaTipo: 'ordem_servico', referenciaId: os.id, usuarioId, motivo: `OS interna nº ${os.numero}: peça consertada voltou ao estoque`, permitirNegativo: true });
      }
      const [r] = await tx.update(ordensServico).set({ status: 'concluida', valorPago, concluidaEm: new Date(), decisao: os.decisao ?? 'conserto' }).where(eq(ordensServico.id, id)).returning();
      await this.auditoria.registrar({ usuarioId, acao: 'concluir', entidade: 'ordem_servico', entidadeId: id }, tx);
      return r;
    });
  }

  /** Cliente aprovou o orçamento: vira conserto, com o mesmo valor e as mesmas peças. */
  async aprovarOrcamento(id: string, usuarioId: string) {
    const [os] = await this.db.update(ordensServico).set({ tipo: 'conserto', status: sql`case when ${ordensServico.prestadorId} is null then 'aberta' else 'na_assistencia' end` }).where(and(eq(ordensServico.id, id), eq(ordensServico.tipo, 'orcamento'), eq(ordensServico.status, 'aberta'))).returning();
    if (!os) throw new BadRequestException('Só orçamentos abertos podem ser aprovados.');
    await this.auditoria.registrar({ usuarioId, acao: 'aprovar_orcamento', entidade: 'ordem_servico', entidadeId: id });
    return os;
  }

  /**
   * Garantia dentro da maleta (a coluna "Garantias" do pedido no Jueri): a peça com defeito sai da maleta,
   * não é cobrada no acerto, vai para "Avarias e garantia" e abre uma OS de garantia para a representante.
   * Com `codigosTroca`, a peça nova já entra na maleta no lugar e a OS fica concluída como troca.
   */
  async garantiaDaMaleta(maletaId: string, d: { itens: { codigo: string; quantidade: number }[]; defeito: string; codigosTroca?: string[] | null; observacao?: string | null }, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [m] = await tx.select().from(maletas).where(eq(maletas.id, maletaId)).for('update');
      if (!m) throw new NotFoundException('Maleta não encontrada.');
      if (m.status !== 'aberta') throw new BadRequestException(`A maleta nº ${m.numero} está ${m.status}.`);
      if (!d.itens.length) throw new BadRequestException('Bipe a peça com defeito.');
      const itens = await this.montarItens(tx, d.itens.map((i) => ({ codigo: i.codigo, quantidade: i.quantidade })));
      const avarias = await this.localAvarias(tx);
      const dataCompra = m.criadoEm.toISOString().slice(0, 10);
      const { prazoDias } = await this.config.ler('regras_garantia', tx);
      const [os] = await tx
        .insert(ordensServico)
        .values({ tipo: 'garantia', representanteId: m.representanteId, maletaId: m.id, produtoId: itens[0].produtoId, dataCompra, garantiaAte: somarDias(dataCompra, prazoDias), defeito: d.defeito, observacao: d.observacao ?? null, origem: 'maleta', status: 'aberta', usuarioId })
        .returning();
      const ref = { referenciaTipo: 'ordem_servico', referenciaId: os.id, usuarioId };
      for (const i of itens) {
        const [it] = await tx.select().from(maletaItens).where(and(eq(maletaItens.maletaId, m.id), eq(maletaItens.produtoId, i.produtoId))).for('update');
        const naMaleta = it ? it.enviada - it.vendida - it.devolvida - it.perdida : 0;
        if (i.quantidade > naMaleta) throw new BadRequestException(`${i.descricao}: só há ${naMaleta} na maleta.`);
        await tx.update(maletaItens).set({ enviada: it!.enviada - i.quantidade, garantia: it!.garantia + i.quantidade }).where(eq(maletaItens.id, it!.id));
        await this.estoque.mover(tx, { ...ref, produtoId: i.produtoId, origemId: m.localId, destinoId: avarias.id, quantidade: i.quantidade, tipo: 'garantia', motivo: `Garantia da maleta nº ${m.numero} · OS nº ${os.numero}` });
        // Preço da peça na maleta (é o que vale para o crédito, se for o caso).
        await tx.insert(ordensServicoItens).values({ osId: os.id, produtoId: i.produtoId, quantidade: i.quantidade, preco: it!.preco, defeito: null });
      }
      const codigos = (d.codigosTroca ?? []).map((c) => c.trim()).filter(Boolean);
      if (codigos.length) {
        for (const c of codigos) {
          const p = await this.produtoPorCodigo(tx, c);
          await tx
            .insert(maletaItens)
            .values({ maletaId: m.id, produtoId: p.id, preco: p.preco, custo: p.custo, enviada: 1 })
            .onConflictDoUpdate({ target: [maletaItens.maletaId, maletaItens.produtoId], set: { enviada: sql`${maletaItens.enviada} + 1` } });
          await this.estoque.mover(tx, { ...ref, produtoId: p.id, origemId: m.origemId, destinoId: m.localId, quantidade: 1, tipo: 'maleta_envio', motivo: `Troca em garantia · OS nº ${os.numero}` });
        }
        const [p0] = await tx.select({ id: produtos.id }).from(produtos).where(or(eq(produtos.codigoBarras, codigos[0]), eq(produtos.referencia, codigos[0]))).limit(1);
        await tx.update(ordensServico).set({ decisao: 'troca', produtoTrocaId: p0?.id ?? null, motivoDecisao: `Peça nova colocada na maleta nº ${m.numero}: ${codigos.join(', ')}`, status: 'concluida', concluidaEm: new Date() }).where(eq(ordensServico.id, os.id));
      }
      await this.auditoria.registrar({ usuarioId, acao: 'garantia_maleta', entidade: 'maleta', entidadeId: m.id, dados: { os: os.numero, itens: d.itens, troca: codigos } }, tx);
      // A promissória acompanha o novo valor da maleta.
      await this.documentos.gerar(tx, { pessoaId: m.representanteId, tipo: 'promissoria', maletaId: m.id }, usuarioId, false);
      return { id: os.id, numero: os.numero, troca: codigos.length > 0 };
    });
  }

  async cancelar(id: string, motivo: string, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [r] = await tx.update(ordensServico).set({ status: 'cancelada', motivoDecisao: motivo }).where(and(eq(ordensServico.id, id), eq(ordensServico.status, 'aberta'))).returning();
      if (!r) throw new BadRequestException('Só ordens abertas, sem decisão, podem ser canceladas.');
      // OS interna cancelada: a peça volta para o estoque de onde saiu.
      if (r.tipo === 'interna' && r.localOrigemId) {
        const avarias = await this.localAvarias(tx);
        for (const it of await this.itensDaOS(tx, r)) await this.estoque.mover(tx, { produtoId: it.produtoId, origemId: avarias.id, destinoId: r.localOrigemId, quantidade: it.quantidade, tipo: 'garantia', referenciaTipo: 'ordem_servico', referenciaId: id, usuarioId, motivo: `OS interna nº ${r.numero} cancelada: peça voltou ao estoque`, permitirNegativo: true });
      }
      // Garantia aberta pela maleta e cancelada: as peças voltam para a maleta, se ela ainda estiver aberta.
      if (r.origem === 'maleta' && r.maletaId) {
        const [m] = await tx.select().from(maletas).where(eq(maletas.id, r.maletaId));
        if (m?.status === 'aberta') {
          const avarias = await this.localAvarias(tx);
          for (const it of await this.itensDaOS(tx, r)) {
            await tx.update(maletaItens).set({ enviada: sql`${maletaItens.enviada} + ${it.quantidade}`, garantia: sql`greatest(0, ${maletaItens.garantia} - ${it.quantidade})` }).where(and(eq(maletaItens.maletaId, m.id), eq(maletaItens.produtoId, it.produtoId)));
            await this.estoque.mover(tx, { produtoId: it.produtoId, origemId: avarias.id, destinoId: m.localId, quantidade: it.quantidade, tipo: 'maleta_envio', referenciaTipo: 'ordem_servico', referenciaId: id, usuarioId, motivo: `OS nº ${r.numero} cancelada: peça voltou para a maleta nº ${m.numero}`, permitirNegativo: true });
          }
        }
      }
      await this.auditoria.registrar({ usuarioId, acao: 'cancelar', entidade: 'ordem_servico', entidadeId: id, dados: { motivo } }, tx);
      return r;
    });
  }
}

export { somarDias };
