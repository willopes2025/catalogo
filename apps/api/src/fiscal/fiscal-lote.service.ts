import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, gt, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { AuditoriaService } from '../comum/auditoria.service';
import { DB, type Db } from '../comum/db.module';
import { locaisEstoque, vendas } from '../db/schema';
import { FiscalService } from './fiscal.service';

export interface FiltroLote { de: string; ate: string; localId?: string }
interface Andamento { rodando: boolean; parar: boolean; total: number; autorizadas: number; falhas: { venda: number; vendaId: string; erro: string }[]; inicio: string | null; fim: string | null; motivoParada: string | null }

/** Falhas seguidas que mostram problema do emissor, e não de uma venda: para em vez de repetir o erro. */
const FALHAS_SEGUIDAS = 3;

/**
 * NFC-e em lote das vendas ao consumidor que ficaram sem nota. Sem CPF registrado na venda, a nota sai como consumidor
 * não identificado. A primeira é o teste: se não for autorizada, nada mais é enviado.
 */
@Injectable()
export class FiscalLoteService {
  private readonly log = new Logger('NFC-e em lote');
  private andamento: Andamento = { rodando: false, parar: false, total: 0, autorizadas: 0, falhas: [], inicio: null, fim: null, motivoParada: null };

  constructor(@Inject(DB) private readonly db: Db, private readonly fiscal: FiscalService, private readonly auditoria: AuditoriaService) {}

  situacao() { const { parar: _p, ...a } = this.andamento; return a; }
  parar() { if (this.andamento.rodando) this.andamento.parar = true; return this.situacao(); }

  private filtro(f: FiltroLote): SQL[] {
    if (f.de > f.ate) throw new BadRequestException('A data inicial é maior que a final.');
    return [
      eq(vendas.status, 'concluida'),
      inArray(vendas.tipo, ['balcao', 'avulsa']),
      gt(vendas.total, 0),
      gte(vendas.criadoEm, new Date(`${f.de}T00:00:00-03:00`)),
      lte(vendas.criadoEm, new Date(`${f.ate}T23:59:59-03:00`)),
      // Pedido de marketplace sai em NF-e.
      sql`not exists (select 1 from ml_pedidos m where m.venda_id = ${vendas.id})`,
      sql`not exists (select 1 from notas_fiscais n where n.origem_tipo = 'venda' and n.origem_id = ${vendas.id} and n.status in ('pendente', 'processando', 'autorizada'))`,
      ...(f.localId ? [eq(vendas.localId, f.localId)] : []),
    ];
  }

  private async lista(f: FiltroLote) {
    return this.db
      .select({ id: vendas.id, numero: vendas.numero, total: vendas.total, criadoEm: vendas.criadoEm, local: locaisEstoque.nome, semNcm: sql<boolean>`exists (select 1 from venda_itens vi join produtos p on p.id = vi.produto_id where vi.venda_id = ${vendas.id} and coalesce(trim(p.ncm), '') = '')` })
      .from(vendas)
      .innerJoin(locaisEstoque, eq(locaisEstoque.id, vendas.localId))
      .where(and(...this.filtro(f)))
      .orderBy(asc(vendas.criadoEm));
  }

  /** O que entraria no lote, antes de emitir qualquer coisa. */
  async previa(f: FiltroLote) {
    const l = await this.lista(f);
    const prontas = l.filter((v) => !v.semNcm);
    const porLocal = new Map<string, { quantidade: number; total: number }>();
    for (const v of prontas) { const a = porLocal.get(v.local) ?? { quantidade: 0, total: 0 }; porLocal.set(v.local, { quantidade: a.quantidade + 1, total: a.total + v.total }); }
    return { quantidade: prontas.length, total: prontas.reduce((a, v) => a + v.total, 0), porLocal: [...porLocal].map(([nome, x]) => ({ nome, ...x })), semNcm: l.filter((v) => v.semNcm).map((v) => ({ id: v.id, numero: v.numero, total: v.total })), ambiente: this.fiscal.ambiente };
  }

  async iniciar(f: FiltroLote & { quantidade: number; soTeste: boolean }, usuarioId: string) {
    if (this.andamento.rodando) throw new BadRequestException('Já tem uma emissão em lote em andamento.');
    if (!this.fiscal.configurado) throw new BadRequestException('O emissor fiscal ainda não foi ligado.');
    // Reserva antes de consultar: dois cliques não começam dois lotes.
    this.andamento = { rodando: true, parar: false, total: 0, autorizadas: 0, falhas: [], inicio: new Date().toISOString(), fim: null, motivoParada: null };
    let fila: Awaited<ReturnType<FiscalLoteService['lista']>>;
    try {
      const prontas = (await this.lista(f)).filter((v) => !v.semNcm);
      if (!prontas.length) throw new BadRequestException('Nenhuma venda sem nota pronta para emitir neste período.');
      // O que a pessoa confirmou na tela precisa ser o que vai sair.
      if (prontas.length !== f.quantidade) throw new BadRequestException(`A quantidade mudou (agora são ${prontas.length}). Confira de novo antes de emitir.`);
      fila = f.soTeste ? prontas.slice(0, 1) : prontas;
    } catch (e) { this.andamento.rodando = false; this.andamento.fim = new Date().toISOString(); throw e; }
    this.andamento.total = fila.length;
    await this.auditoria.registrar({ usuarioId, acao: 'nfce_em_lote', entidade: 'nota', dados: { ...f, total: fila.length } });
    void this.rodar(fila, usuarioId).catch((e) => this.log.error((e as Error).message)).finally(() => { this.andamento.rodando = false; this.andamento.fim = new Date().toISOString(); });
    return this.situacao();
  }

  private async rodar(fila: { id: string; numero: number }[], usuarioId: string) {
    const a = this.andamento;
    let seguidas = 0;
    for (const [i, v] of fila.entries()) {
      if (a.parar) { a.motivoParada = 'Parado por quem estava acompanhando.'; return; }
      let erro: string | null = null;
      try {
        const n = await this.fiscal.emitirNfceDoLote(v.id, usuarioId);
        if (n.status !== 'autorizada') erro = n.mensagem ?? n.status;
      } catch (e) { erro = (e as Error).message; }
      if (!erro) { a.autorizadas++; seguidas = 0; continue; }
      a.falhas.push({ venda: v.numero, vendaId: v.id, erro: erro.slice(0, 300) });
      seguidas++;
      if (i === 0) { a.motivoParada = 'A primeira nota não foi autorizada, então nenhuma outra foi enviada. Resolva o motivo e comece de novo.'; return; }
      if (seguidas >= FALHAS_SEGUIDAS) { a.motivoParada = `${FALHAS_SEGUIDAS} notas seguidas não foram autorizadas. Parei para não repetir o erro nas outras.`; return; }
    }
  }
}
