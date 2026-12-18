import { useEffect, useState } from 'react';
import { LinksPessoa } from '../componentes/LinksPessoa';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ErroApi, pode } from '../api';
import { documento, telefone } from '../formato';
import { Abas, Campo, Carregando, Erro, StatusPessoa, Topo } from '../componentes/ui';
import { ExtratoCredito } from '../componentes/CreditoPessoa';
import { soVazios, useConsulta } from '../componentes/consultas';
import { BotaoAssertiva, CHAVE_ENDERECO_ASSERTIVA } from '../componentes/BotaoAssertiva';
import { ConsultaAssertivaFicha, type ConsultaCpf } from '../componentes/DadosAssertiva';
import { BoletosPessoa } from '../componentes/CobrancaPessoa';
import { HistoricoPagamentos } from '../componentes/HistoricoPagamentos';
import { BotaoExportar } from '../componentes/BotaoExportar';
import type { ColunaExport } from '../componentes/Exportar';

const COLUNAS_CADASTRO: ColunaExport<any>[] = [
  { titulo: 'Nome', valor: (r) => r.nome },
  { titulo: 'Nome fantasia', valor: (r) => r.nomeFantasia },
  { titulo: 'CPF/CNPJ', valor: (r) => documento(r.documento) },
  { titulo: 'RG', valor: (r) => r.rg },
  { titulo: 'Nascimento', tipo: 'data', valor: (r) => r.nascimento },
  { titulo: 'Telefone', valor: (r) => (r.telefone1 ? telefone(r.telefone1) : '') },
  { titulo: 'Telefone 2', valor: (r) => (r.telefone2 ? telefone(r.telefone2) : '') },
  { titulo: 'E-mail', valor: (r) => r.email },
  { titulo: 'Instagram', valor: (r) => r.instagram },
  { titulo: 'Endereço', valor: (r) => [[r.logradouro, r.numero].filter(Boolean).join(', '), r.complemento, r.bairro].filter(Boolean).join(' - ') },
  { titulo: 'Cidade', valor: (r) => r.cidade },
  { titulo: 'UF', valor: (r) => r.uf },
  { titulo: 'CEP', valor: (r) => r.cep },
  { titulo: 'Situação', valor: (r) => r.status },
  { titulo: 'Cadastro', tipo: 'data', valor: (r) => (r.criadoEm ? String(r.criadoEm).slice(0, 10) : '') },
];

type Tipo = 'cliente' | 'fornecedor' | 'transportadora' | 'assistencia';
const NOMES: Record<Tipo, [string, string]> = {
  cliente: ['Clientes', 'cliente'],
  fornecedor: ['Fornecedores', 'fornecedor'],
  transportadora: ['Transportadoras', 'transportadora'],
  assistencia: ['Assistências técnicas', 'assistência técnica'],
};

export function Cadastros() {
  const [params, setParams] = useSearchParams();
  const tipo = (params.get('tipo') as Tipo) ?? 'cliente';
  const [busca, setBusca] = useState('');
  const [ativa, setAtiva] = useState('');
  const navegar = useNavigate();
  const q = useQuery({ queryKey: ['cadastros', tipo, ativa], queryFn: () => api<{ itens: any[]; total: number }>(`/pessoas?tipo=${tipo}&busca=${encodeURIComponent(ativa)}`) });
  return (
    <>
      <Topo eb="Cadastros" titulo={NOMES[tipo][0]} sub={q.data && `${q.data.total} cadastros`} acoes={pode('cadastros', 'criar') && <Link className="botao" to={`/cadastros/novo?tipo=${tipo}`}>Novo {NOMES[tipo][1]}</Link>} />
      <Abas ativa={tipo} mudar={(t) => { setParams({ tipo: t }); setAtiva(''); setBusca(''); }} abas={Object.entries(NOMES).map(([k, v]) => [k as Tipo, v[0]])} />
      <form className="busca" onSubmit={(e) => { e.preventDefault(); setAtiva(busca); }}>
        <input placeholder="Nome, documento, telefone ou cidade" value={busca} onChange={(e) => setBusca(e.target.value)} />
        <button className="botao claro">Buscar</button>
        <BotaoExportar nome={NOMES[tipo][0]} titulo={NOMES[tipo][0]} colunas={COLUNAS_CADASTRO} colunasPdf={COLUNAS_CADASTRO.filter((c) => ['Nome', 'CPF/CNPJ', 'Telefone', 'E-mail', 'Endereço', 'Cidade', 'UF', 'CEP'].includes(c.titulo))} obter={() => api<any[]>('/pessoas/exportar', { corpo: { tipo, busca: ativa || undefined } })} tituloTxt={(r) => r.nome} />
      </form>
      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : q.data!.itens.length === 0 ? <div className="cartao vazio">Nenhum cadastro.</div> : (
        <table className="tabela">
          <thead><tr><th>Nome</th><th>Documento</th><th>Telefone</th><th>Cidade</th><th>Situação</th></tr></thead>
          <tbody>
            {q.data!.itens.map((p) => (
              <tr key={p.id} className="clicavel" onClick={() => navegar(`/cadastros/${p.id}`)}>
                <td><b>{p.nome}</b>{p.nomeFantasia && <div className="muted">{p.nomeFantasia}</div>}</td>
                <td>{documento(p.documento) || '—'}</td>
                <td>{telefone(p.telefone1) || '—'}</td>
                <td>{[p.cidade, p.uf].filter(Boolean).join(' · ') || '—'}</td>
                <td><StatusPessoa status={p.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

export function FichaCadastro() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const novo = !id;
  const navegar = useNavigate();
  const qc = useQueryClient();
  const [f, setF] = useState<Record<string, any>>({ tipo: params.get('tipo') ?? 'cliente', tipoDocumento: 'cpf', status: 'ativo' });
  const [consultaCpf, setConsultaCpf] = useState<ConsultaCpf | null>(null);
  const q = useQuery({ queryKey: ['pessoa', id], queryFn: () => api<Record<string, any>>(`/pessoas/${id}`), enabled: !novo });
  const reps = useQuery({ queryKey: ['reps-select'], queryFn: () => api<{ itens: any[] }>('/pessoas?tipo=representante&status=ativo'), enabled: f.tipo === 'cliente' });
  useEffect(() => { if (q.data) setF(q.data); }, [q.data]);
  const salvar = useMutation({
    mutationFn: () => {
      const { maletas, titulos, rede, nivel, lider, saldoCredito, documentos, criadoEm, atualizadoEm, id: _i, slug, referencias, links: _l, ...c } = f;
      return novo ? api<any>('/pessoas', { corpo: c }) : api<any>(`/pessoas/${id}`, { metodo: 'PATCH', corpo: c });
    },
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['cadastros'] }); if (novo) navegar(`/cadastros/${p.id}`, { replace: true }); },
  });
  const cep = useConsulta('cep');
  const cnpj = useConsulta('cnpj');
  const campos = salvar.error instanceof ErroApi ? salvar.error.dados.campos ?? {} : {};
  if (!novo && q.isLoading) return <Carregando />;
  const tipo = f.tipo as Tipo;
  const editavel = novo ? pode('cadastros', 'criar') : pode('cadastros', 'editar');
  const pj = f.tipoDocumento === 'cnpj';
  const set = (k: string) => (e: { target: { value: string } }) => {
    setF({ ...f, [k]: e.target.value });
    // CEP completo traz o endereço; CNPJ completo traz os dados da empresa (só o que estiver vazio).
    if (k === 'cep') cep.buscar(e.target.value, (d) => setF((x: any) => ({ ...x, logradouro: d.logradouro ?? x.logradouro, bairro: d.bairro ?? x.bairro, cidade: d.cidade ?? x.cidade, uf: d.uf ?? x.uf })));
    if (k === 'documento' && pj) cnpj.buscar(e.target.value, (d) => setF((x: any) => soVazios(x, { nome: d.razaoSocial, nomeFantasia: d.nomeFantasia, inscricaoEstadual: d.inscricaoEstadual, telefone1: d.telefone, email: d.email, cep: d.cep, logradouro: d.logradouro, numero: d.numero, complemento: d.complemento, bairro: d.bairro, cidade: d.cidade, uf: d.uf })));
  };
  const avisoDe = (k: string) => (k === 'cep' ? cep.aviso : k === 'documento' && pj ? cnpj.aviso : null);
  const inp = (k: string, r: string, cls = '', extra = {}) => <Campo rotulo={r} erro={campos[k] ?? (avisoDe(k)?.erro ? avisoDe(k)!.texto : undefined)} ajuda={avisoDe(k)?.texto} className={cls}><input value={f[k] ?? ''} onChange={set(k)} className={campos[k] ? 'invalido' : ''} disabled={!editavel} {...extra} /></Campo>;
  return (
    <>
      <Topo eb={`Cadastros · ${NOMES[tipo]?.[0] ?? ''}`} titulo={novo ? `Novo ${NOMES[tipo]?.[1]}` : f.nome} acoes={editavel && <button className="botao" onClick={() => salvar.mutate()} disabled={salvar.isPending}>Salvar</button>} />
      {salvar.isSuccess && <div className="aviso ok" style={{ marginBottom: 12 }}>Cadastro salvo.</div>}
      {salvar.error && <div style={{ marginBottom: 12 }}><Erro erro={salvar.error} /></div>}
      <div className="cartao form">
        <div className="secao">Identificação</div>
        <Campo rotulo="Pessoa"><select value={f.tipoDocumento} onChange={(e) => setF({ ...f, tipoDocumento: e.target.value })} disabled={!editavel || !novo}><option value="cpf">Física (CPF)</option><option value="cnpj">Jurídica (CNPJ)</option></select></Campo>
        {inp('documento', pj ? 'CNPJ' : 'CPF', '', { inputMode: 'numeric' })}
        {!pj && tipo === 'cliente' && editavel && <div className="campo"><label>&nbsp;</label><BotaoAssertiva cpf={f.documento} camposExtras={f.camposExtras} atual={f} aplicar={(d) => setF({ ...f, ...d })} aoConsultar={setConsultaCpf} /></div>}
        {inp('nome', pj ? 'Razão social' : 'Nome completo', 'l2')}
        {pj && inp('nomeFantasia', 'Nome fantasia', 'l2')}
        {pj && inp('inscricaoEstadual', 'Inscrição estadual')}
        {!pj && inp('nascimento', 'Nascimento', '', { type: 'date' })}
        <div className="secao">Contato</div>
        {inp('telefone1', 'Telefone / WhatsApp')}
        {inp('telefone2', 'Telefone 2')}
        {inp('email', 'E-mail', '', { type: 'email' })}
        {inp('instagram', 'Instagram')}
        <div className="secao">Endereço (do comprovante de residência)</div>
        {f.camposExtras?.[CHAVE_ENDERECO_ASSERTIVA] && <div className="aviso l4" style={{ margin: 0, fontSize: 13 }}>Endereço da Assertiva (secundário, só para arquivo: pode estar desatualizado): <b>{f.camposExtras[CHAVE_ENDERECO_ASSERTIVA]}</b>. O endereço abaixo deve ser o do <b>comprovante de residência</b>, que é para onde vai a maleta.</div>}
        {inp('cep', 'CEP')}
        {inp('logradouro', 'Logradouro', 'l2')}
        {inp('numero', 'Número')}
        {inp('complemento', 'Complemento')}
        {inp('bairro', 'Bairro')}
        {inp('cidade', 'Cidade')}
        {inp('uf', 'UF', '', { maxLength: 2 })}
        {tipo === 'cliente' && (
          <>
            <div className="secao">Vínculo</div>
            <Campo rotulo="Representante que atende" className="l2"><select value={f.representanteId ?? ''} onChange={(e) => setF({ ...f, representanteId: e.target.value || null })} disabled={!editavel}><option value="">Nenhuma (cliente da matriz ou da loja)</option>{reps.data?.itens.map((r) => <option key={r.id} value={r.id}>{r.nome}</option>)}</select></Campo>
            <div className="campo l2"><label>&nbsp;</label><label className="check"><input type="checkbox" checked={!!f.consentimentoLgpd} onChange={(e) => setF({ ...f, consentimentoLgpd: e.target.checked })} disabled={!editavel} /> Cliente autorizou o uso dos dados (LGPD)</label></div>
          </>
        )}
        <div className="secao">Outros</div>
        <Campo rotulo="Situação"><select value={f.status} onChange={set('status')} disabled={!editavel}><option value="ativo">Ativo</option><option value="inativo">Inativo</option></select></Campo>
        <Campo rotulo="Observação" className="l2"><input value={f.observacao ?? ''} onChange={set('observacao')} disabled={!editavel} /></Campo>
        {!pj && <ConsultaAssertivaFicha cpf={f.documento} recente={consultaCpf} />}
      </div>
      {!novo && id && q.data && <LinksPessoa pessoaId={id} links={q.data.links ?? []} editavel={editavel} />}
      {!novo && id && <div className="cartao"><h3 style={{ marginBottom: 10 }}>Pagamentos</h3><HistoricoPagamentos pessoaId={id} /></div>}
      {!novo && id && q.data?.titulos?.some((t: any) => t.cobrancaUrl) && <div className="cartao"><BoletosPessoa pessoaId={id} titulos={q.data.titulos} /></div>}
      {!novo && id && tipo === 'cliente' && <div className="cartao"><div className="secao">Crédito da cliente</div><ExtratoCredito id={id} editavel={editavel} /></div>}
    </>
  );
}
