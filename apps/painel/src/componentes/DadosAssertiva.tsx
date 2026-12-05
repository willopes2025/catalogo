import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { data, dataHora, telefone } from '../formato';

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
interface Endereco { cep: string | null; logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; cidade: string | null; uf: string | null; latitude?: number | null; longitude?: number | null }

const cpfFmt = (c?: string | null) => (c ?? '').replace(/\D/g, '').replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
const cnpjFmt = (c?: string | null) => (c ?? '').replace(/\D/g, '').replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
const dt = (d?: string | null) => (!d ? '' : /^\d{4}-\d{2}-\d{2}/.test(d) ? data(d.slice(0, 10)) : d);
const endTexto = (e: Endereco) => [[e.logradouro, e.numero].filter(Boolean).join(', '), e.complemento, e.bairro, [e.cidade, e.uf].filter(Boolean).join('/'), e.cep ? `CEP ${e.cep.replace(/^(\d{5})(\d{3})$/, '$1-$2')}` : null].filter(Boolean).join(' · ');

function Linha({ r, v }: { r: string; v: React.ReactNode }) {
  if (v === null || v === undefined || v === '') return null;
  return <div className="resumo-linha"><span className="muted">{r}</span><span style={{ textAlign: 'right' }}>{v}</span></div>;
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

/** Na ficha: mostra a última consulta guardada do CPF (sem pagar de novo), aberta ou fechada. */
export function ConsultaAssertivaFicha({ cpf, recente }: { cpf?: string | null; recente?: ConsultaCpf | null }) {
  const doc = (cpf ?? '').replace(/\D/g, '');
  const [aberto, setAberto] = useState(true);
  const q = useQuery({ queryKey: ['assertiva', 'ultima', doc, recente?.consultaId], queryFn: () => api<ConsultaCpf | null>(`/integracoes/assertiva/cpf/${doc}/ultima`), enabled: doc.length === 11 && !recente, retry: false });
  const d = recente ?? q.data;
  if (!d || !d.consultaId) return null;
  return (
    <div className="l4" style={{ gridColumn: '1 / -1', marginTop: 8 }}>
      <div className="secao" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span>Dados da Assertiva {d.consultadoEm && <span className="muted" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}>· consultado em {dataHora(d.consultadoEm)}{d.consultadoPor ? ` por ${d.consultadoPor}` : ''}</span>}</span>
        <span style={{ display: 'flex', gap: 12 }}>
          <Link className="link" to={`/consultas-cpf?busca=${doc}`}>Histórico de consultas</Link>
          <button type="button" className="link" onClick={() => setAberto(!aberto)}>{aberto ? 'Fechar' : 'Abrir'}</button>
        </span>
      </div>
      {aberto && <DadosAssertiva d={{ ...d, cpf: d.cpf ?? doc }} />}
    </div>
  );
}
