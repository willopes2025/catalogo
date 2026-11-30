import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { dataHora } from '../formato';
import { Erro } from './ui';

interface LinkPessoa { titulo: string; url: string; criadoEm?: string; criadoPor?: string | null }

/** De onde é o link, pelo endereço (Drive, Docs, OneDrive…), para a equipe saber o que vai abrir. */
const origem = (url: string) => (/drive\.google|docs\.google/i.test(url) ? 'Google Drive' : /onedrive|sharepoint/i.test(url) ? 'OneDrive' : /dropbox/i.test(url) ? 'Dropbox' : new URL(url).hostname);

/**
 * Pastas e arquivos que ficam fora do sistema (ex.: a pasta da cliente no Google Drive com contrato, documentos,
 * BO ou negativação): o cadastro guarda o link, e quem tem acesso à pasta abre direto daqui.
 */
export function LinksPessoa({ pessoaId, links, editavel }: { pessoaId: string; links: LinkPessoa[]; editavel: boolean }) {
  const qc = useQueryClient();
  const [novo, setNovo] = useState({ titulo: '', url: '' });
  const salvar = useMutation({
    mutationFn: (lista: LinkPessoa[]) => api(`/pessoas/${pessoaId}/links`, { corpo: { links: lista } }),
    onSuccess: () => { setNovo({ titulo: '', url: '' }); qc.invalidateQueries({ queryKey: ['pessoa', pessoaId] }); },
  });
  return (
    <div className="cartao">
      <div className="secao">Documentos e pastas (links)</div>
      <p className="muted">Pasta da pessoa no Google Drive (contrato, documentos, BO, negativação) ou outro arquivo fora do sistema. Quem tiver acesso à pasta abre direto daqui.</p>
      {links.length ? (
        <table className="tabela">
          <tbody>
            {links.map((l, i) => (
              <tr key={l.url}>
                <td><a href={l.url} target="_blank" rel="noreferrer"><b>{l.titulo}</b></a><div className="muted" style={{ fontSize: 12 }}>{origem(l.url)}{l.criadoPor ? ` · por ${l.criadoPor}` : ''}{l.criadoEm ? ` em ${dataHora(l.criadoEm)}` : ''}</div></td>
                <td style={{ width: 80 }}>{editavel && <button className="botao claro pequeno" disabled={salvar.isPending} onClick={() => salvar.mutate(links.filter((_, j) => j !== i))}>Tirar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">Nenhum link ainda.</p>
      )}
      {editavel && (
        <form className="flex" style={{ gap: 8, flexWrap: 'wrap', marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); salvar.mutate([...links, { titulo: novo.titulo.trim(), url: novo.url.trim() }]); }}>
          <input placeholder="Nome (ex.: Pasta no Drive, Contrato assinado, BO)" value={novo.titulo} onChange={(e) => setNovo({ ...novo, titulo: e.target.value })} style={{ flex: '1 1 220px' }} />
          <input placeholder="Cole o link (https://drive.google.com/…)" value={novo.url} onChange={(e) => setNovo({ ...novo, url: e.target.value })} style={{ flex: '2 1 280px' }} />
          <button className="botao claro" disabled={!novo.titulo.trim() || !novo.url.trim() || salvar.isPending}>Adicionar link</button>
        </form>
      )}
      {salvar.error && <Erro erro={salvar.error} />}
    </div>
  );
}
