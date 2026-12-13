import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, pode } from '../api';
import { documento, telefone } from '../formato';
import { Campo, Carregando, Erro } from '../componentes/ui';

interface Freelancer { id: string; nome: string; cpf: string | null; telefone: string | null; email: string | null; cidade: string | null; tipoChavePix: string | null; chavePix: string | null; titularPix: string | null; banco: string | null; observacao: string | null; comissaoPb: number | null; ativo: boolean }
const TIPOS_PIX: Record<string, string> = { cpf: 'CPF', cnpj: 'CNPJ', telefone: 'Telefone', email: 'E-mail', aleatoria: 'Chave aleatória' };
const VAZIO = { nome: '', cpf: '', telefone: '', email: '', cidade: '', tipoChavePix: 'cpf', chavePix: '', titularPix: '', banco: '', observacao: '', comissao: '', ativo: true };

/** Configurações › Freelancers: quem vende por diária, com os dados do Pix para o pagamento. */
export function ConfiguracoesFreelancers() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['freelancers'], queryFn: () => api<Freelancer[]>('/freelancers') });
  const [f, setF] = useState<(typeof VAZIO & { id?: string }) | null>(null);
  const [copiado, setCopiado] = useState('');
  const editavel = pode('configuracoes', 'editar');
  const salvar = useMutation({
    mutationFn: () => {
      const { id, comissao, ...resto } = f!;
      const corpo = { ...resto, comissaoPb: comissao.trim() ? Math.round(Number(comissao.replace(',', '.')) * 100) : null };
      return id ? api(`/freelancers/${id}`, { metodo: 'PATCH', corpo }) : api('/freelancers', { corpo });
    },
    onSuccess: () => { setF(null); qc.invalidateQueries({ queryKey: ['freelancers'] }); },
  });
  const copiar = (t: string, id: string) => { navigator.clipboard?.writeText(t).then(() => { setCopiado(id); setTimeout(() => setCopiado(''), 1500); }).catch(() => undefined); };
  return (
    <div className="coluna">
      <div className="cartao">
        <div className="flex entre" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h3 style={{ margin: 0 }}>Freelancers</h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>Quem vende por diária em feiras, eventos ou na loja. Na venda, escolha a pessoa em "Vendedor(a)" (ou cadastre ali mesmo). As vendas dela entram em Comissões, com o Pix para pagar.</p>
          </div>
          {editavel && <button className="botao" onClick={() => setF({ ...VAZIO })}>+ Nova freelancer</button>}
        </div>
      </div>
      {f && (
        <div className="cartao form">
          <h3 style={{ marginTop: 0 }} className="l2">{f.id ? `Editar ${f.nome}` : 'Nova freelancer'}</h3>
          <Campo rotulo="Nome completo" className="l2"><input autoFocus value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} /></Campo>
          <Campo rotulo="CPF"><input value={f.cpf} onChange={(e) => setF({ ...f, cpf: e.target.value })} inputMode="numeric" /></Campo>
          <Campo rotulo="Telefone (WhatsApp)"><input value={f.telefone} onChange={(e) => setF({ ...f, telefone: e.target.value })} inputMode="tel" /></Campo>
          <Campo rotulo="E-mail"><input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} type="email" /></Campo>
          <Campo rotulo="Cidade"><input value={f.cidade} onChange={(e) => setF({ ...f, cidade: e.target.value })} /></Campo>
          <div className="secao l2">Pix para pagamento</div>
          <Campo rotulo="Tipo da chave"><select value={f.tipoChavePix} onChange={(e) => setF({ ...f, tipoChavePix: e.target.value })}>{Object.entries(TIPOS_PIX).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Campo>
          <Campo rotulo="Chave Pix"><input value={f.chavePix} onChange={(e) => setF({ ...f, chavePix: e.target.value })} /></Campo>
          <Campo rotulo="Nome do titular da conta"><input value={f.titularPix} onChange={(e) => setF({ ...f, titularPix: e.target.value })} placeholder="Se a conta for de outra pessoa" /></Campo>
          <Campo rotulo="Banco"><input value={f.banco} onChange={(e) => setF({ ...f, banco: e.target.value })} /></Campo>
          <Campo rotulo="Comissão sobre as vendas (%)" ajuda="Vazio = a comissão padrão da loja (Comissões)"><input inputMode="decimal" value={f.comissao} onChange={(e) => setF({ ...f, comissao: e.target.value })} placeholder="Ex.: 10" /></Campo>
          <Campo rotulo="Observação (diária, comissão combinada…)" className="l2"><textarea rows={2} value={f.observacao} onChange={(e) => setF({ ...f, observacao: e.target.value })} /></Campo>
          {f.id && <label className="check l2"><input type="checkbox" checked={f.ativo} onChange={(e) => setF({ ...f, ativo: e.target.checked })} /> Ativa (aparece na venda)</label>}
          {salvar.error && <div className="l2"><Erro erro={salvar.error} /></div>}
          <div className="flex l2">
            <button className="botao" disabled={salvar.isPending || f.nome.trim().length < 2} onClick={() => salvar.mutate()}>{salvar.isPending ? 'Salvando…' : 'Salvar'}</button>
            <button className="botao claro" onClick={() => setF(null)}>Cancelar</button>
          </div>
        </div>
      )}
      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : !q.data?.length ? <div className="cartao vazio">Nenhuma freelancer cadastrada.</div> : (
        <div className="tabela-rolagem">
          <table className="tabela">
            <thead><tr><th>Nome</th><th>CPF</th><th>Telefone</th><th>Pix</th><th>Situação</th><th /></tr></thead>
            <tbody>
              {q.data.map((x) => (
                <tr key={x.id}>
                  <td><b>{x.nome}</b>{x.cidade && <div className="muted" style={{ fontSize: 12 }}>{x.cidade}</div>}{x.comissaoPb != null && <div className="muted" style={{ fontSize: 12 }}>Comissão {String(x.comissaoPb / 100).replace('.', ',')}%</div>}{x.observacao && <div className="muted" style={{ fontSize: 12 }}>{x.observacao}</div>}</td>
                  <td>{x.cpf ? documento(x.cpf) : '—'}</td>
                  <td>{x.telefone ? telefone(x.telefone) : '—'}{x.email && <div className="muted" style={{ fontSize: 12 }}>{x.email}</div>}</td>
                  <td>
                    {x.chavePix ? <>
                      <span className="muted">{TIPOS_PIX[x.tipoChavePix ?? ''] ?? 'Chave'}:</span> {x.chavePix}{' '}
                      <button className="link" onClick={() => copiar(x.chavePix!, x.id)}>{copiado === x.id ? 'copiada' : 'copiar'}</button>
                      {(x.titularPix || x.banco) && <div className="muted" style={{ fontSize: 12 }}>{[x.titularPix, x.banco].filter(Boolean).join(' · ')}</div>}
                    </> : '—'}
                  </td>
                  <td>{x.ativo ? <span className="etiqueta ok">Ativa</span> : <span className="etiqueta neutra">Inativa</span>}</td>
                  <td>{editavel && <button className="botao claro pequeno" onClick={() => setF({ ...VAZIO, ...Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v ?? ''])), ativo: x.ativo, tipoChavePix: x.tipoChavePix ?? 'cpf', comissao: x.comissaoPb != null ? String(x.comissaoPb / 100).replace('.', ',') : '' } as any)}>Editar</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
