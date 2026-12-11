import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { data, dataHora, telefone } from '../formato';
import { exportarElementoPdf } from './Exportar';

/** O que a consulta de CPF da Assertiva devolve (resumo + tudo o mais em `completo`). */
export interface ConsultaCpf {
  consultaId?: string;
  consultadoEm?: string;
  consultadoPor?: string | null;
  cpf?: string;
  nome: string | null;
  nascimento: string | null;
  genero: string | null;
  nomeMae: string | null;
  situacaoCpf: string | null;
  telefones: string[];
  emails: string[];
  endereco: Endereco | null;
  credito?: Credito | { erro: string } | null;
  completo?: {
    protocolo: string | null;
    cadastro: { idade: number | null; signo: string | null; rg: string | null; ufRg: string | null; obitoProvavel: boolean | null; situacaoCadastral: string | null; dataSituacaoCadastral: string | null; maeNome: string | null; maeCpf: string | null; maeNascimento: string | null };
    telefones: { numero: string; tipo: 'celular' | 'fixo'; relacao: string | null; whatsapp: boolean; naoPerturbe: boolean; hotphone: boolean; plus: boolean; ultimoContato: string | null }[];
    enderecos: Endereco[];
    emails: string[];
    empresas: { cnpj: string | null; razaoSocial: string | null; cargo: string | null; dataEntrada: string | null }[];
    historicoProfissional: { cnpj: string | null; razaoSocial: string | null; setor: string | null; profissao: string | null; dataRegistro: string | null; faixaSalarial: string | null; rendaEstimada: string | null }[];
    registrosProfissionais: { profissao: string | null; sigla: string | null; numero: string | null; uf: string | null; situacao: string | null; dataInscricao: string | null; faixaSalarial: string | null }[];
    redesSociais: { nome: string | null; url: string | null }[];
    consultasPorSegmento: { total: number | null; segmentos: { segmento: string; quantidade: number }[] };
  };
}
export interface Credito {
  score: { classe: string | null; pontos: number | null; faixa: string | null; descricao: string | null } | null;
  cadastroPositivo: { indicador: string; descricao: string | null; valor: number | null; risco: string | null }[];
  rendaPresumida: number | null;
  grupos: { chave: string; titulo: string; quantidade: number; valorTotal: number | null; ultimaOcorrencia: string | null; itens: Record<string, unknown>[]; incompleto?: boolean }[];
}
interface Endereco { cep: string | null; logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; cidade: string | null; uf: string | null; latitude?: number | null; longitude?: number | null }

const cpfFmt = (c?: string | null) => (c ?? '').replace(/\D/g, '').replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
const cnpjFmt = (c?: string | null) => (c ?? '').replace(/\D/g, '').replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
const dt = (d?: string | null) => (!d ? '' : /^\d{4}-\d{2}-\d{2}/.test(d) ? data(d.slice(0, 10)) : d);
const endTexto = (e: Endereco) => [[e.logradouro, e.numero].filter(Boolean).join(', '), e.complemento, e.bairro, [e.cidade, e.uf].filter(Boolean).join('/'), e.cep ? `CEP ${e.cep.replace(/^(\d{5})(\d{3})$/, '$1-$2')}` : null].filter(Boolean).join(' · ');

function Linha({ r, v }: { r: string; v: React.ReactNode }) {
  if (v === null || v === undefined || v === '') return null;
  return <div className="resumo-linha"><span className="muted">{r}</span><span style={{ textAlign: 'right' }}>{v}</span></div>;
}

const brl = (v: number | null | undefined) => (v == null ? '' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const rotulo = (k: string) => k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
/** Texto de um item da lista (protesto, débito, ação...): os campos como vieram, legíveis. */
function itemTexto(o: Record<string, unknown>): string {
  return Object.entries(o)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => {
      if (typeof v === 'object') { const x = v as Record<string, unknown>; return `${rotulo(k)}: ${String(x.titulo ?? x.descricao ?? x.nome ?? JSON.stringify(v))}`; }
      if (/valor/i.test(k) && typeof v === 'number') return `${rotulo(k)}: ${brl(v)}`;
      if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return `${rotulo(k)}: ${data(v.slice(0, 10))}`;
      return `${rotulo(k)}: ${String(v)}`;
    })
    .join(' · ');
}
const CORES_CLASSE: Record<string, string> = { A: '#2e7d32', B: '#558b2f', C: '#b0813f', D: '#e65100', E: '#b3261e', F: '#b3261e' };

/** Bloco de crédito e restrições (Análise 360 da Assertiva). */
export function CreditoAssertiva({ c }: { c: Credito | { erro: string } }) {
  if ('erro' in c) return <div className="aviso" style={{ gridColumn: '1 / -1' }}>Análise de crédito não veio: {c.erro}</div>;
  const restritivos = c.grupos.filter((g) => g.chave !== 'ultimasConsultas');
  const total = restritivos.reduce((t, g) => t + g.quantidade, 0);
  return (
    <div className="cartao" style={{ padding: 12, gridColumn: '1 / -1' }}>
      <div className="secao" style={{ marginTop: 0 }}>Crédito e restrições (Análise 360)</div>
      <div className="grade g4" style={{ gap: 10, marginBottom: 10 }}>
        <div><div className="muted">Score</div><div style={{ fontSize: 26, fontWeight: 700, color: CORES_CLASSE[c.score?.classe ?? ''] }}>{c.score?.pontos ?? '—'} {c.score?.classe && <span style={{ fontSize: 16 }}>classe {c.score.classe}</span>}</div><div className="muted" style={{ fontSize: 12 }}>{c.score?.faixa}{c.score?.descricao ? ` · ${c.score.descricao}` : ''}</div></div>
        <div><div className="muted">Restrições</div><div style={{ fontSize: 26, fontWeight: 700, color: total ? 'var(--erro, #b3261e)' : '#2e7d32' }}>{total ? total : 'Nenhuma'}</div><div className="muted" style={{ fontSize: 12 }}>{restritivos.filter((g) => g.quantidade).map((g) => `${g.quantidade} ${g.titulo.toLowerCase()}`).join(' · ')}</div></div>
        <div><div className="muted">Valor em restrições</div><div style={{ fontSize: 26, fontWeight: 700 }}>{brl(restritivos.reduce((t, g) => t + (g.valorTotal ?? 0), 0))}</div></div>
        <div><div className="muted">Renda presumida</div><div style={{ fontSize: 26, fontWeight: 700 }}>{c.rendaPresumida != null ? brl(c.rendaPresumida) : '—'}</div></div>
      </div>
      {!!c.cadastroPositivo.length && <>
        <div className="muted" style={{ fontWeight: 600, margin: '6px 0' }}>Cadastro positivo</div>
        {c.cadastroPositivo.map((i) => <div key={i.indicador} className="resumo-linha"><span>{rotulo(i.indicador)}<br /><span className="muted" style={{ fontSize: 12 }}>{i.descricao}</span></span><span>{i.valor != null ? `${i.valor}%` : ''} {i.risco && <span className={`etiqueta ${/alto/i.test(i.risco) ? 'alerta' : 'neutra'}`}>risco {i.risco.toLowerCase()}</span>}</span></div>)}
      </>}
      {c.grupos.map((g) => (
        <div key={g.chave} style={{ marginTop: 10 }}>
          <div className="resumo-linha" style={{ fontWeight: 600 }}><span>{g.titulo} ({g.quantidade}){g.incompleto ? ' · lista incompleta, consulte de novo em alguns minutos' : ''}</span><span>{[brl(g.valorTotal), g.ultimaOcorrencia ? `última ${dt(g.ultimaOcorrencia)}` : null].filter(Boolean).join(' · ')}</span></div>
          {g.itens.map((it, i) => <div key={i} className="muted" style={{ fontSize: 13, padding: '3px 0 3px 10px', borderLeft: '2px solid var(--linha, #e5d9c6)' }}>{itemTexto(it)}</div>)}
        </div>
      ))}
    </div>
  );
}

/** Todos os dados da consulta, em blocos. */
export function DadosAssertiva({ d }: { d: ConsultaCpf }) {
  const c = d.completo;
  const tels = c?.telefones?.length ? c.telefones : (d.telefones ?? []).map((n) => ({ numero: n, tipo: 'celular' as const, relacao: null, whatsapp: false, naoPerturbe: false, hotphone: false, plus: false, ultimoContato: null }));
  const ends = c?.enderecos?.length ? c.enderecos : d.endereco ? [d.endereco] : [];
  const emails = c?.emails?.length ? c.emails : d.emails ?? [];
  const bloco = (titulo: string, filhos: React.ReactNode) => <div className="cartao" style={{ padding: 12 }}><div className="secao" style={{ marginTop: 0 }}>{titulo}</div>{filhos}</div>;
  return (
    <div className="grade g2" style={{ gap: 12 }}>
      {d.credito && <CreditoAssertiva c={d.credito} />}
      {bloco('Cadastro (Receita)', <>
        <Linha r="Nome" v={d.nome} />
        <Linha r="CPF" v={cpfFmt(d.cpf)} />
        <Linha r="Nascimento" v={[dt(d.nascimento), c?.cadastro.idade != null ? `${c.cadastro.idade} anos` : null].filter(Boolean).join(' · ')} />
        <Linha r="Sexo" v={d.genero} />
        <Linha r="Signo" v={c?.cadastro.signo} />
        <Linha r="RG" v={[c?.cadastro.rg, c?.cadastro.ufRg].filter(Boolean).join(' / ')} />
        <Linha r="Situação do CPF" v={[d.situacaoCpf ?? c?.cadastro.situacaoCadastral, c?.cadastro.dataSituacaoCadastral ? `desde ${dt(c.cadastro.dataSituacaoCadastral)}` : null].filter(Boolean).join(' ')} />
        {c?.cadastro.obitoProvavel && <Linha r="Atenção" v={<b style={{ color: 'var(--erro, #b3261e)' }}>Provável óbito</b>} />}
        <Linha r="Mãe" v={d.nomeMae ?? c?.cadastro.maeNome} />
        <Linha r="CPF da mãe" v={cpfFmt(c?.cadastro.maeCpf)} />
        <Linha r="Nascimento da mãe" v={dt(c?.cadastro.maeNascimento)} />
      </>)}
      {bloco(`Telefones (${tels.length})`, tels.length ? tels.map((t, i) => (
        <div key={i} className="resumo-linha">
          <span>{telefone(t.numero)} <span className="muted">· {t.tipo}{t.relacao ? ` · ${t.relacao}` : ''}</span></span>
          <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {t.whatsapp && <span className="etiqueta ok">WhatsApp</span>}
            {t.hotphone && <span className="etiqueta">Mais quente</span>}
            {t.plus && <span className="etiqueta neutra">Plus</span>}
            {t.naoPerturbe && <span className="etiqueta alerta">Não perturbe</span>}
            {t.ultimoContato && <span className="muted" style={{ fontSize: 12 }}>últ. contato {dt(t.ultimoContato)}</span>}
          </span>
        </div>
      )) : <p className="muted">Nenhum.</p>)}
      {bloco(`Endereços (${ends.length})`, ends.length ? ends.map((e, i) => (
        <div key={i} className="resumo-linha">
          <span>{endTexto(e)}</span>
          {e.latitude && e.longitude ? <a className="link" href={`https://www.google.com/maps?q=${e.latitude},${e.longitude}`} target="_blank" rel="noreferrer">mapa</a> : <span />}
        </div>
      )) : <p className="muted">Nenhum.</p>)}
      {bloco(`E-mails (${emails.length})`, emails.length ? emails.map((e) => <div key={e} className="resumo-linha"><span>{e}</span></div>) : <p className="muted">Nenhum.</p>)}
      {!!c?.empresas.length && bloco('Empresas em que é sócia', c.empresas.map((e, i) => <div key={i} className="resumo-linha"><span>{e.razaoSocial}<br /><span className="muted">{cnpjFmt(e.cnpj)}</span></span><span>{[e.cargo, e.dataEntrada ? `desde ${dt(e.dataEntrada)}` : null].filter(Boolean).join(' · ')}</span></div>))}
      {!!c?.historicoProfissional.length && bloco('Possível histórico profissional', c.historicoProfissional.map((e, i) => <div key={i} className="resumo-linha"><span>{e.razaoSocial ?? '—'}<br /><span className="muted">{[e.profissao, e.setor, cnpjFmt(e.cnpj)].filter(Boolean).join(' · ')}</span></span><span>{[e.faixaSalarial, e.rendaEstimada ? `renda est. ${e.rendaEstimada}` : null, e.dataRegistro ? dt(e.dataRegistro) : null].filter(Boolean).join(' · ')}</span></div>))}
      {!!c?.registrosProfissionais.length && bloco('Registros profissionais', c.registrosProfissionais.map((e, i) => <div key={i} className="resumo-linha"><span>{e.profissao} {e.sigla ? `(${e.sigla})` : ''}<br /><span className="muted">nº {e.numero} {e.uf}</span></span><span>{[e.situacao, e.faixaSalarial].filter(Boolean).join(' · ')}</span></div>))}
      {!!c?.redesSociais.length && bloco('Redes sociais', c.redesSociais.map((e, i) => <div key={i} className="resumo-linha"><span>{e.nome}</span>{e.url && <a className="link" href={e.url} target="_blank" rel="noreferrer">abrir</a>}</div>))}
      {!!c?.consultasPorSegmento?.total && bloco(`Consultas a este CPF por segmento (${c.consultasPorSegmento.total})`, c.consultasPorSegmento.segmentos.map((s) => <div key={s.segmento} className="resumo-linha"><span>{s.segmento}</span><b>{s.quantidade}</b></div>))}
    </div>
  );
}

/** Baixa em PDF o resultado da consulta que está na tela. */
export function BotaoPdfAssertiva({ d, alvo }: { d: ConsultaCpf; alvo: React.RefObject<HTMLDivElement | null> }) {
  return (
    <button type="button" className="botao claro pequeno" onClick={() => alvo.current && exportarElementoPdf(
      `Consulta Assertiva · ${d.nome ?? cpfFmt(d.cpf)}`,
      [`CPF ${cpfFmt(d.cpf)}`, d.consultadoEm ? `consultado em ${dataHora(d.consultadoEm)}` : null, d.consultadoPor ? `por ${d.consultadoPor}` : null, d.completo?.protocolo ? `protocolo ${d.completo.protocolo}` : null].filter(Boolean).join(' · '),
      alvo.current,
    )}>⬇ PDF</button>
  );
}

/** Na ficha: mostra a última consulta guardada do CPF (sem pagar de novo), aberta ou fechada. */
export function ConsultaAssertivaFicha({ cpf, recente }: { cpf?: string | null; recente?: ConsultaCpf | null }) {
  const doc = (cpf ?? '').replace(/\D/g, '');
  const [aberto, setAberto] = useState(true);
  const ref = useRef<HTMLDivElement>(null);
  const q = useQuery({ queryKey: ['assertiva', 'ultima', doc, recente?.consultaId], queryFn: () => api<ConsultaCpf | null>(`/integracoes/assertiva/cpf/${doc}/ultima`), enabled: doc.length === 11 && !recente, retry: false });
  const d = recente ?? q.data;
  if (!d || !d.consultaId) return null;
  return (
    <div className="l4" style={{ gridColumn: '1 / -1', marginTop: 8 }}>
      <div className="secao" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span>Dados da Assertiva {d.consultadoEm && <span className="muted" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}>· consultado em {dataHora(d.consultadoEm)}{d.consultadoPor ? ` por ${d.consultadoPor}` : ''}</span>}</span>
        <span style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <BotaoPdfAssertiva d={{ ...d, cpf: d.cpf ?? doc }} alvo={ref} />
          <Link className="link" to={`/consultas-cpf?busca=${doc}`}>Histórico de consultas</Link>
          <button type="button" className="link" onClick={() => setAberto(!aberto)}>{aberto ? 'Fechar' : 'Abrir'}</button>
        </span>
      </div>
      <div ref={ref} hidden={!aberto}><DadosAssertiva d={{ ...d, cpf: d.cpf ?? doc }} /></div>
    </div>
  );
}
