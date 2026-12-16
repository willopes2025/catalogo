import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { data, reais } from '../formato';
import { Carregando, Erro } from './ui';

interface Tit { id: string; descricao: string; valor: number; vencimento: string; status: string; pagoEm: string | null; valorPago: number | null; formaPagamento: string | null; parcela: number | null; totalParcelas: number | null; cobrancaUrl: string | null; cobrancaTipo: string | null; cobrancaVencimento: string | null; cobrancaValor: number | null }

const hojeBR = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
const FORMA: Record<string, string> = { pix: 'Pix', boleto: 'Boleto', dinheiro: 'Dinheiro', debito: 'Débito', credito: 'Crédito', credito_loja: 'Crédito', promissoria: 'Promissória', transferencia: 'Transferência', cartao: 'Cartão' };

/** Histórico de pagamentos da pessoa: o que está vencido, o que vai vencer e o que já pagou (com o boleto/Pix do Asaas). */
export function HistoricoPagamentos({ pessoaId }: { pessoaId: string }) {
  const q = useQuery({ queryKey: ['pagamentos-pessoa', pessoaId], queryFn: () => api<Tit[]>(`/pessoas/${pessoaId}/pagamentos`) });
  const [aba, setAba] = useState<'vencidas' | 'avencer' | 'pagas' | null>(null);
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const h = hojeBR();
  const todos = q.data ?? [];
  const abertos = todos.filter((t) => t.status === 'aberto' || t.status === 'protestado');
  const vencidas = abertos.filter((t) => t.vencimento < h).sort((a, b) => a.vencimento.localeCompare(b.vencimento));
  const aVencer = abertos.filter((t) => t.vencimento >= h).sort((a, b) => a.vencimento.localeCompare(b.vencimento));
  const pagas = todos.filter((t) => t.status === 'pago').sort((a, b) => String(b.pagoEm ?? b.vencimento).localeCompare(String(a.pagoEm ?? a.vencimento)));
  const soma = (l: Tit[], pago = false) => l.reduce((s, t) => s + (pago ? t.valorPago ?? t.valor : t.valor), 0);
  const atual = aba ?? (vencidas.length ? 'vencidas' : aVencer.length ? 'avencer' : 'pagas');
  const lista = atual === 'vencidas' ? vencidas : atual === 'avencer' ? aVencer : pagas;
  const botao = (k: typeof atual, rotulo: string, n: number, valor: number, cls: string) => (
    <button type="button" className={`cartao ${atual === k ? '' : 'claro'}`} onClick={() => setAba(k)} style={{ flex: '1 1 160px', textAlign: 'left', cursor: 'pointer', border: atual === k ? '2px solid var(--dourado, #b0813f)' : '1px solid var(--linha)', padding: 12, background: 'var(--cartao, #fff)' }}>
      <div className="muted" style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: 1 }}>{rotulo}</div>
      <div style={{ fontSize: 20, fontWeight: 700 }} className={cls}>{reais(valor)}</div>
      <div className="muted" style={{ fontSize: 12 }}>{n} parcela(s)</div>
    </button>
  );
  return (
    <div className="coluna" style={{ gap: 10 }}>
      <div className="flex" style={{ gap: 10, flexWrap: 'wrap' }}>
        {botao('vencidas', 'Vencidas (pendente)', vencidas.length, soma(vencidas), vencidas.length ? 'menos' : '')}
        {botao('avencer', 'A vencer', aVencer.length, soma(aVencer), '')}
        {botao('pagas', 'Pagas (histórico)', pagas.length, soma(pagas, true), '')}
      </div>
      {!lista.length ? <p className="muted">Nada {atual === 'vencidas' ? 'vencido' : atual === 'avencer' ? 'a vencer' : 'pago ainda'}.</p> : (
        <div style={{ overflowX: 'auto' }}>
          <table className="tabela">
            <thead><tr><th>Descrição</th><th>Vencimento</th><th className="num">Valor</th>{atual === 'pagas' ? <><th>Pago em</th><th className="num">Valor pago</th><th>Forma</th></> : <th>Situação</th>}<th>Boleto / Pix</th></tr></thead>
            <tbody>
              {lista.map((t) => (
                <tr key={t.id}>
                  <td>{t.descricao}{t.totalParcelas && t.totalParcelas > 1 ? <span className="muted"> ({t.parcela}/{t.totalParcelas})</span> : null}</td>
                  <td>{data(t.cobrancaVencimento ?? t.vencimento)}</td>
                  <td className="num">{reais(t.cobrancaValor ?? t.valor)}</td>
                  {atual === 'pagas' ? (
                    <><td>{t.pagoEm ? data(String(t.pagoEm).slice(0, 10)) : '—'}</td><td className="num">{reais(t.valorPago ?? t.valor)}</td><td>{FORMA[t.formaPagamento ?? ''] ?? t.formaPagamento ?? '—'}</td></>
                  ) : (
                    <td>{t.status === 'protestado' ? <span className="etiqueta erro">Protestado</span> : t.vencimento < h ? <span className="etiqueta erro">Vencida há {Math.round((Date.parse(h) - Date.parse(t.vencimento)) / 86_400_000)} dia(s)</span> : <span className="etiqueta alerta">A vencer</span>}</td>
                  )}
                  <td>{t.cobrancaUrl ? <a href={t.cobrancaUrl} target="_blank" rel="noreferrer">{t.cobrancaTipo === 'PIX' ? 'Ver Pix' : 'Ver boleto'} no Asaas</a> : <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
