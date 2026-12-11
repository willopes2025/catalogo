import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { dataHora } from '../formato';
import { Carregando, Erro, Topo } from '../componentes/ui';
import { BotaoPdfAssertiva, DadosAssertiva, type ConsultaCpf } from '../componentes/DadosAssertiva';

interface Linha { id: string; cpf: string; nome: string | null; criadoEm: string; por: string | null; pessoaId: string | null; pessoaTipo: string | null }
const cpfFmt = (c: string) => c.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');

/** Histórico de todas as consultas de CPF feitas na Assertiva: dá para abrir de novo sem pagar outra consulta. */
export function ConsultasCpf() {
  const [params, setParams] = useSearchParams();
  const [busca, setBusca] = useState(params.get('busca') ?? '');
  const [pagina, setPagina] = useState(1);
  const aberta = params.get('id');
  const ref = useRef<HTMLDivElement>(null);
  const q = useQuery({ queryKey: ['assertiva', 'consultas', busca, pagina], queryFn: () => api<{ itens: Linha[] }>(`/integracoes/assertiva/consultas?busca=${encodeURIComponent(busca)}&pagina=${pagina}`) });
  const det = useQuery({ queryKey: ['assertiva', 'consulta', aberta], queryFn: () => api<ConsultaCpf>(`/integracoes/assertiva/consultas/${aberta}`), enabled: !!aberta });
  const abrir = (id: string | null) => { const p = new URLSearchParams(params); if (id) p.set('id', id); else p.delete('id'); setParams(p); };
  return (
    <div>
      <Topo titulo="Consultas de CPF" sub="Tudo o que já foi consultado na Assertiva fica guardado aqui" />
      {aberta ? (
        <div className="coluna">
          <div className="flex" style={{ gap: 8 }}><button className="botao claro pequeno" onClick={() => abrir(null)}>← Voltar à lista</button>{det.data && <BotaoPdfAssertiva d={det.data} alvo={ref} />}</div>
          {det.isLoading ? <Carregando /> : det.error ? <Erro erro={det.error} /> : det.data && (
            <>
              <p className="muted">Consultado em {dataHora(det.data.consultadoEm!)}{det.data.consultadoPor ? ` por ${det.data.consultadoPor}` : ''}</p>
              <div ref={ref}><DadosAssertiva d={det.data} /></div>
            </>
          )}
        </div>
      ) : (
        <div className="coluna">
          <input placeholder="Buscar por nome ou CPF" value={busca} onChange={(e) => { setBusca(e.target.value); setPagina(1); }} style={{ maxWidth: 420 }} />
          {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : (
            <table className="tabela">
              <thead><tr><th>Quando</th><th>CPF</th><th>Nome</th><th>Consultado por</th><th>Cadastro</th></tr></thead>
              <tbody>
                {q.data!.itens.map((c) => (
                  <tr key={c.id} className="clicavel" onClick={() => abrir(c.id)}>
                    <td>{dataHora(c.criadoEm)}</td><td>{cpfFmt(c.cpf)}</td><td><b>{c.nome ?? '—'}</b></td><td>{c.por ?? '—'}</td>
                    <td onClick={(e) => e.stopPropagation()}>{c.pessoaId ? <Link className="link" to={c.pessoaTipo === 'representante' ? `/rede/${c.pessoaId}` : `/cadastros/${c.pessoaId}`}>Abrir ficha</Link> : <span className="muted">sem cadastro</span>}</td>
                  </tr>
                ))}
                {!q.data!.itens.length && <tr><td colSpan={5} className="muted">Nenhuma consulta {busca ? 'encontrada' : 'feita ainda'}.</td></tr>}
              </tbody>
            </table>
          )}
          <div className="flex">
            {pagina > 1 && <button className="botao claro pequeno" onClick={() => setPagina(pagina - 1)}>Anteriores</button>}
            {q.data?.itens.length === 50 && <button className="botao claro pequeno" onClick={() => setPagina(pagina + 1)}>Mais antigas</button>}
          </div>
        </div>
      )}
    </div>
  );
}
