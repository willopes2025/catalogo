import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, pode } from '../api';
import { reais } from '../formato';
import { Campo, Carregando, Erro } from '../componentes/ui';

interface Maquininha {
  id: string;
  nome: string;
  ativo: boolean;
  contaId: string | null;
  conta: string | null;
  taxaDebitoPb: number;
  prazoDebitoDias: number;
  taxaPixPb: number;
  antecipacao: boolean;
  prazoCreditoDias: number;
  prazoAntecipacaoDias: number;
  taxasCreditoPb: number[];
  taxasAntecipadoPb: number[];
  observacao: string | null;
}

/** 299 → "2,99"; vazio quando zero. */
const pct = (pb?: number | null) => (pb ? String(pb / 100).replace('.', ',') : '');
/** "2,99" → 299. */
const pb = (t: string) => {
  const n = Number(t.replace('%', '').replace(',', '.').trim());
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
};
const DOZE = Array.from({ length: 12 }, (_, i) => i);

type Form = { nome: string; ativo: boolean; contaId: string; taxaDebito: string; prazoDebitoDias: string; taxaPix: string; antecipacao: boolean; prazoCreditoDias: string; prazoAntecipacaoDias: string; credito: string[]; antecipado: string[]; observacao: string };

const vazio: Form = { nome: '', ativo: true, contaId: '', taxaDebito: '', prazoDebitoDias: '1', taxaPix: '', antecipacao: false, prazoCreditoDias: '30', prazoAntecipacaoDias: '1', credito: DOZE.map(() => ''), antecipado: DOZE.map(() => ''), observacao: '' };

const paraForm = (m: Maquininha): Form => ({
  nome: m.nome,
  ativo: m.ativo,
  contaId: m.contaId ?? '',
  taxaDebito: pct(m.taxaDebitoPb),
  prazoDebitoDias: String(m.prazoDebitoDias),
  taxaPix: pct(m.taxaPixPb),
  antecipacao: m.antecipacao,
  prazoCreditoDias: String(m.prazoCreditoDias),
  prazoAntecipacaoDias: String(m.prazoAntecipacaoDias),
  credito: DOZE.map((i) => pct(m.taxasCreditoPb?.[i])),
  antecipado: DOZE.map((i) => pct(m.taxasAntecipadoPb?.[i])),
  observacao: m.observacao ?? '',
});

/** Taxa que vale para n parcelas (sem a do número exato, a maior anterior preenchida), como o servidor calcula. */
const taxaPara = (tabela: number[], n: number) => {
  for (let i = n - 1; i >= 0; i--) if (tabela[i] > 0) return tabela[i];
  return 0;
};

/**
 * Cadastro das maquininhas: conta onde o dinheiro cai, prazos e taxas (débito, Pix por QR e crédito de 1x a 12x,
 * com e sem antecipação). Na venda, a taxa prevista entra em Contas a pagar ("Taxas de cartão");
 * na conciliação do depósito, ela é trocada pela taxa real.
 */
export function Maquininhas() {
  const qc = useQueryClient();
  const editavel = pode('configuracoes', 'editar');
  const q = useQuery({ queryKey: ['maquininhas'], queryFn: () => api<Maquininha[]>('/configuracoes/maquininhas') });
  const contas = useQuery({ queryKey: ['contas'], queryFn: () => api<{ id: string; nome: string; ativo: boolean }[]>('/financeiro/contas'), enabled: pode('financeiro', 'ver') || editavel });
  const [aberta, setAberta] = useState<string | 'nova' | null>(null);
  const [f, setF] = useState<Form>(vazio);
  const abrir = (m: Maquininha | null) => { setF(m ? paraForm(m) : vazio); setAberta(m ? m.id : 'nova'); salvar.reset(); };
  const corpo = () => ({
    nome: f.nome.trim(),
    ativo: f.ativo,
    contaId: f.contaId || null,
    taxaDebitoPb: pb(f.taxaDebito),
    prazoDebitoDias: Math.max(0, Number(f.prazoDebitoDias) || 0),
    taxaPixPb: pb(f.taxaPix),
    antecipacao: f.antecipacao,
    prazoCreditoDias: Math.max(0, Number(f.prazoCreditoDias) || 0),
    prazoAntecipacaoDias: Math.max(0, Number(f.prazoAntecipacaoDias) || 0),
    taxasCreditoPb: f.credito.map(pb),
    taxasAntecipadoPb: f.antecipado.map(pb),
    observacao: f.observacao.trim() || null,
  });
  const salvar = useMutation({
    mutationFn: () => (aberta === 'nova' ? api('/configuracoes/maquininhas', { corpo: corpo() }) : api(`/configuracoes/maquininhas/${aberta}`, { metodo: 'PATCH', corpo: corpo() })),
    onSuccess: () => { setAberta(null); qc.invalidateQueries({ queryKey: ['maquininhas'] }); qc.invalidateQueries({ queryKey: ['regras-venda'] }); },
  });
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const setTabela = (k: 'credito' | 'antecipado', i: number, v: string) => setF({ ...f, [k]: f[k].map((x, j) => (j === i ? v : x)) });

  // Exemplo com os números da tela: R$ 100,00 em 3x.
  const tabelaAtiva = (f.antecipacao ? f.antecipado : f.credito).map(pb);
  const ex3 = taxaPara(tabelaAtiva, 3);
  const prazoEx = f.antecipacao ? `tudo em ${Number(f.prazoAntecipacaoDias) || 0} dia(s)` : `uma parcela a cada ${Number(f.prazoCreditoDias) || 0} dias`;

  const tabela = (k: 'credito' | 'antecipado', ativa: boolean) => (
    <div style={{ opacity: ativa ? 1 : 0.6 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: 8 }}>
        {DOZE.map((i) => (
          <label key={i} style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span className="muted">{i + 1}x (%)</span>
            <input value={f[k][i]} onChange={(e) => setTabela(k, i, e.target.value)} inputMode="decimal" placeholder={i ? 'igual ant.' : '0'} disabled={!editavel} />
          </label>
        ))}
      </div>
    </div>
  );

  return (
    <div className="cartao" style={{ marginTop: 14 }}>
      <div className="flex entre" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div className="secao" style={{ border: 0, margin: 0 }}>Maquininhas</div>
        {editavel && aberta === null && <button className="botao claro pequeno" onClick={() => abrir(null)}>+ Nova maquininha</button>}
      </div>
      <p className="muted" style={{ fontSize: 13, marginTop: 6 }}>
        Cada maquininha com a conta onde o dinheiro cai, os prazos e as taxas. Na venda, o sistema calcula a taxa e a lança em <b>Contas a pagar</b> (plano de contas "Taxas de cartão"), no mesmo dia em que o dinheiro deve cair.
        Quando você concilia o depósito (Financeiro › Cartões, ou o extrato do PagBank), a taxa prevista é trocada pela taxa real. Mudar uma taxa vale para as vendas daqui para a frente.
      </p>
      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : (
        <div style={{ overflowX: 'auto' }}>
          <table className="tabela">
            <thead><tr><th>Maquininha</th><th>Conta</th><th className="num">Débito</th><th className="num">Pix QR</th><th>Crédito</th><th className="num">1x</th><th className="num">6x</th><th className="num">12x</th><th></th></tr></thead>
            <tbody>
              {(q.data ?? []).map((m) => {
                const t = m.antecipacao ? m.taxasAntecipadoPb : m.taxasCreditoPb;
                return (
                  <tr key={m.id} style={{ opacity: m.ativo ? 1 : 0.55 }}>
                    <td><b>{m.nome}</b>{!m.ativo && <span className="etiqueta neutra" style={{ marginLeft: 6 }}>Inativa</span>}</td>
                    <td>{m.conta ?? <span className="muted">—</span>}</td>
                    <td className="num">{m.taxaDebitoPb ? `${pct(m.taxaDebitoPb)}%` : '—'}<div className="muted" style={{ fontSize: 11 }}>D+{m.prazoDebitoDias}</div></td>
                    <td className="num">{m.taxaPixPb ? `${pct(m.taxaPixPb)}%` : '—'}</td>
                    <td style={{ fontSize: 13 }}>{m.antecipacao ? `Com antecipação · cai em ${m.prazoAntecipacaoDias} dia(s)` : `Sem antecipação · parcela a cada ${m.prazoCreditoDias} dias`}</td>
                    {[1, 6, 12].map((n) => <td key={n} className="num">{taxaPara(t ?? [], n) ? `${pct(taxaPara(t ?? [], n))}%` : '—'}</td>)}
                    <td>{editavel && aberta === null && <button className="botao claro pequeno" onClick={() => abrir(m)}>Editar</button>}</td>
                  </tr>
                );
              })}
              {!q.data?.length && <tr><td colSpan={9} className="muted">Nenhuma maquininha cadastrada.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {aberta !== null && (
        <div className="cartao form" style={{ marginTop: 12, background: 'var(--fundo, transparent)' }}>
          <div className="secao">{aberta === 'nova' ? 'Nova maquininha' : `Editar ${f.nome}`}</div>
          <Campo rotulo="Nome (como aparece na venda)" className="l2"><input value={f.nome} onChange={set('nome')} placeholder="Ex.: Facility Pay" autoFocus /></Campo>
          <Campo rotulo="Conta onde o dinheiro cai" className="l2" ajuda="Usada no Pix por QR e sugerida na conciliação">
            <select value={f.contaId} onChange={set('contaId')}>
              <option value="">—</option>
              {(contas.data ?? []).filter((c) => c.ativo !== false).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
            </select>
          </Campo>

          <div className="secao">Débito e Pix</div>
          <Campo rotulo="Taxa do débito (%)" ajuda="Ex.: 1,37"><input value={f.taxaDebito} onChange={set('taxaDebito')} inputMode="decimal" /></Campo>
          <Campo rotulo="Débito cai em (dias)" ajuda="1 = no dia seguinte"><input value={f.prazoDebitoDias} onChange={set('prazoDebitoDias')} inputMode="numeric" /></Campo>
          <Campo rotulo="Taxa do Pix por QR (%)" ajuda="0 se não cobra"><input value={f.taxaPix} onChange={set('taxaPix')} inputMode="decimal" /></Campo>
          <div />

          <div className="secao">Crédito</div>
          <div className="l4" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label className="check" style={{ alignItems: 'flex-start' }}>
              <input type="radio" name="modo-credito" checked={!f.antecipacao} onChange={() => setF({ ...f, antecipacao: false })} />
              <span><b>Sem antecipação</b>: cada parcela cai a cada <input value={f.prazoCreditoDias} onChange={set('prazoCreditoDias')} inputMode="numeric" style={{ width: 56, display: 'inline-block', padding: '2px 6px' }} /> dias (3x = 3 depósitos)</span>
            </label>
            {tabela('credito', !f.antecipacao)}
            <label className="check" style={{ alignItems: 'flex-start', marginTop: 6 }}>
              <input type="radio" name="modo-credito" checked={f.antecipacao} onChange={() => setF({ ...f, antecipacao: true })} />
              <span><b>Com antecipação</b>: a venda toda cai em <input value={f.prazoAntecipacaoDias} onChange={set('prazoAntecipacaoDias')} inputMode="numeric" style={{ width: 56, display: 'inline-block', padding: '2px 6px' }} /> dia(s), com a taxa da antecipação</span>
            </label>
            {tabela('antecipado', f.antecipacao)}
            <div className="muted" style={{ fontSize: 12 }}>
              Preencha as duas tabelas se a maquininha tiver os dois planos; vale a do modo marcado. Parcela sem taxa usa a anterior preenchida.
              {ex3 > 0 && <> Exemplo: venda de R$ 100,00 em 3x → taxa de {pct(ex3)}% ({reais(ex3)}), cai {reais(10000 - ex3)}, {prazoEx}.</>}
            </div>
          </div>

          <Campo rotulo="Observação" className="l4"><input value={f.observacao} onChange={set('observacao')} placeholder="Ex.: contrato até 12/2027, taxa negociada" /></Campo>
          <label className="check l4"><input type="checkbox" checked={f.ativo} onChange={(e) => setF({ ...f, ativo: e.target.checked })} /> Ativa (aparece na venda)</label>
          <div className="l4 flex" style={{ gap: 8 }}>
            <button className="botao" disabled={salvar.isPending || f.nome.trim().length < 2} onClick={() => salvar.mutate()}>{salvar.isPending ? 'Salvando…' : 'Salvar maquininha'}</button>
            <button className="botao claro" onClick={() => setAberta(null)}>Cancelar</button>
          </div>
          {salvar.error && <div className="l4"><Erro erro={salvar.error} /></div>}
        </div>
      )}
    </div>
  );
}
