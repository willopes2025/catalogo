import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { data, dataHora, documento, reais } from '../../formato';
import { Campo, Carregando, Erro } from '../../componentes/ui';
import { normalizar } from '../../componentes/Peca';

const ORIGENS: [string, string][] = [['acerto', 'Acerto de maleta'], ['jueri', 'Trazidos do Jueri'], ['venda', 'Venda a prazo'], ['pedido_venda', 'Pedido de venda'], ['acordo', 'Parcela de acordo']];

/**
 * Wide Cobranças: as inadimplentes que passaram do prazo entram numa lista; a gestão confere e envia.
 * A Wide cobra e protesta por lá; quando a pessoa paga aqui, o sistema avisa a Wide sozinho.
 */
export function WideCobrancas() {
  const qc = useQueryClient();
  const cfg = useQuery({ queryKey: ['cobranca', 'wide'], queryFn: () => api<{ diasAtraso: number; origens: string[]; configurado: boolean }>('/cobranca/wide') });
  const sug = useQuery({ queryKey: ['cobranca', 'wide', 'sugestoes'], queryFn: () => api<any>('/cobranca/wide/sugestoes') });
  const env = useQuery({ queryKey: ['cobranca', 'wide', 'enviados'], queryFn: () => api<any[]>('/cobranca/wide/enviados') });
  const [dias, setDias] = useState('');
  const [origens, setOrigens] = useState<string[]>([]);
  const [marcadas, setMarcadas] = useState<Set<string>>(new Set());
  const [aviso, setAviso] = useState<string | null>(null);
  const [busca, setBusca] = useState('');
  useEffect(() => {
    if (cfg.data) {
      setDias(String(cfg.data.diasAtraso));
      setOrigens(cfg.data.origens);
    }
  }, [cfg.data]);

  const salvar = useMutation({
    mutationFn: () => api('/cobranca/wide', { metodo: 'PUT', corpo: { diasAtraso: Number(dias), origens } }),
    onSuccess: () => { setAviso('✓ Configuração salva.'); qc.invalidateQueries({ queryKey: ['cobranca', 'wide'] }); },
  });
  const testar = useMutation({ mutationFn: () => api<{ empresa: string }>('/cobranca/wide/testar', { corpo: {} }) });
  const enviar = useMutation({
    mutationFn: () => api<{ pessoas: number; titulos: number; total: number }>('/cobranca/wide/enviar', { corpo: { pessoaIds: [...marcadas] } }),
    onSuccess: (r) => { setMarcadas(new Set()); setAviso(`✓ ${r.pessoas} pessoa(s) e ${r.titulos} título(s) (${reais(r.total)}) enviados à Wide Cobranças.`); qc.invalidateQueries({ queryKey: ['cobranca'] }); },
  });
  const baixas = useMutation({ mutationFn: () => api<{ avisados: number; erros: number }>('/cobranca/wide/baixas', { corpo: {} }), onSuccess: () => qc.invalidateQueries({ queryKey: ['cobranca', 'wide', 'enviados'] }) });

  const todosItens: any[] = sug.data?.itens ?? [];
  // Busca por nome (sem acento), CPF/CNPJ ou cidade.
  const bate = useMemo(() => {
    const t = normalizar(busca.trim());
    const dig = busca.replace(/\D/g, '');
    if (!t) return () => true;
    return (nome?: string, doc?: string | null, cidade?: string | null) =>
      normalizar(nome ?? '').includes(t) || (!!cidade && normalizar(cidade).includes(t)) || (dig.length >= 3 && !!doc && doc.replace(/\D/g, '').includes(dig));
  }, [busca]);
  const itens = useMemo(() => todosItens.filter((i) => bate(i.nome, i.documento, i.cidade)), [todosItens, bate]);
  const enviados = (env.data ?? []).filter((e) => bate(e.nome, e.documento, null));
  const enviaveis = useMemo(() => itens.filter((i) => !i.problemas.includes('sem CPF/CNPJ válido')), [itens]);
  const todas = enviaveis.length > 0 && enviaveis.every((i) => marcadas.has(i.pessoaId));
  const totalMarcado = itens.filter((i) => marcadas.has(i.pessoaId)).reduce((t, i) => t + i.total, 0);
  const marcar = (id: string, v: boolean) => setMarcadas((m) => { const n = new Set(m); v ? n.add(id) : n.delete(id); return n; });

  if (cfg.isLoading) return <Carregando />;
  if (cfg.error) return <Erro erro={cfg.error} />;
  return (
    <div className="coluna">
      {!cfg.data!.configurado && (
        <div className="cartao" style={{ borderColor: 'var(--dourado)' }}>
          <b>A Wide Cobranças ainda não está ligada.</b>
          <p className="muted" style={{ marginBottom: 0 }}>Cole a chave de API da Aritana (começa com wc_) em Configurações › Integrações › Wide Cobranças. Até lá, a lista abaixo já mostra quem passou do prazo.</p>
        </div>
      )}

      <div className="cartao coluna">
        <h3 style={{ margin: 0 }}>Quando enviar</h3>
        <div className="grade">
          <Campo rotulo="Dias de atraso" ajuda="Título vencido há mais que isto entra na lista para enviar.">
            <input value={dias} onChange={(e) => setDias(e.target.value.replace(/\D/g, ''))} inputMode="numeric" />
          </Campo>
          <div className="campo l2">
            <label>Quais títulos</label>
            <div className="flex" style={{ flexWrap: 'wrap' }}>
              {ORIGENS.map(([k, n]) => (
                <label key={k} className="check"><input type="checkbox" checked={origens.includes(k)} onChange={(e) => setOrigens(e.target.checked ? [...origens, k] : origens.filter((x) => x !== k))} /> {n}</label>
              ))}
            </div>
            <span className="muted" style={{ fontSize: 12 }}>Nenhum marcado = todos os títulos a receber vencidos.</span>
          </div>
        </div>
        <div className="flex" style={{ flexWrap: 'wrap' }}>
          <button className="botao" disabled={salvar.isPending || !dias} onClick={() => { setAviso(null); salvar.mutate(); }}>{salvar.isPending ? 'Salvando…' : 'Salvar'}</button>
          {cfg.data!.configurado && <button className="botao claro" disabled={testar.isPending} onClick={() => testar.mutate()}>{testar.isPending ? 'Testando…' : 'Testar a conexão'}</button>}
          {testar.data && <span className="aviso ok" style={{ margin: 0 }}>✓ Conectado: {testar.data.empresa}</span>}
        </div>
        {salvar.error && <Erro erro={salvar.error} />}
        {testar.error && <Erro erro={testar.error} />}
      </div>

      {aviso && <div className="aviso ok">{aviso}</div>}

      <div className="cartao coluna">
        <div className="flex" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0 }}>Para enviar ({busca.trim() ? `${itens.length} de ${todosItens.length}` : todosItens.length}) <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>mais de {sug.data?.diasAtraso ?? '…'} dias de atraso</span></h3>
          <div className="flex">
            {marcadas.size > 0 && <span className="muted">{marcadas.size} pessoa(s) · {reais(totalMarcado)}</span>}
            <button className="botao" disabled={!marcadas.size || enviar.isPending || !cfg.data!.configurado} onClick={() => { setAviso(null); enviar.mutate(); }}>
              {enviar.isPending ? 'Enviando…' : `Enviar à Wide Cobranças${marcadas.size ? ` (${marcadas.size})` : ''}`}
            </button>
          </div>
        </div>
        <div className="flex" style={{ flexWrap: 'wrap' }}>
          <input type="search" placeholder="Buscar pelo nome, CPF ou cidade" value={busca} onChange={(e) => setBusca(e.target.value)} style={{ flex: '1 1 260px', maxWidth: 420 }} aria-label="Buscar cliente" />
          {busca && <button className="botao claro pequeno" onClick={() => setBusca('')}>Limpar</button>}
          {busca && marcadas.size > itens.filter((i) => marcadas.has(i.pessoaId)).length && <span className="muted" style={{ fontSize: 12 }}>Há pessoas marcadas fora desta busca; elas também vão no envio.</span>}
        </div>
        {enviar.error && <Erro erro={enviar.error} />}
        <p className="muted" style={{ margin: 0 }}>Confira e marque quem vai. Quem for enviado sai da trilha de cobrança daqui (a Wide passa a cobrar). Sem CPF/CNPJ válido não dá para enviar; sem endereço completo a Wide cobra, mas não consegue protestar.</p>
        {sug.isLoading ? <Carregando /> : sug.error ? <Erro erro={sug.error} /> : (
          <div style={{ overflowX: 'auto' }}>
            <table className="tabela">
              <thead>
                <tr>
                  <th style={{ width: 30 }}><input type="checkbox" aria-label="Marcar todas" checked={todas} onChange={(e) => setMarcadas((m) => { const n = new Set(m); enviaveis.forEach((i) => (e.target.checked ? n.add(i.pessoaId) : n.delete(i.pessoaId))); return n; })} /></th>
                  <th>Pessoa</th><th>Títulos</th><th className="num">Atraso</th><th className="num">Valor</th><th>Atenção</th>
                </tr>
              </thead>
              <tbody>
                {itens.map((i) => {
                  const bloqueada = i.problemas.includes('sem CPF/CNPJ válido');
                  return (
                    <tr key={i.pessoaId}>
                      <td><input type="checkbox" disabled={bloqueada} checked={marcadas.has(i.pessoaId)} onChange={(e) => marcar(i.pessoaId, e.target.checked)} aria-label={`Marcar ${i.nome}`} /></td>
                      <td><Link to={`/cobranca/devedor/${i.pessoaId}`}>{i.nome}</Link><div className="muted">{i.documento ? documento(i.documento) : 'sem CPF'}{i.cidade ? ` · ${i.cidade}` : ''}</div></td>
                      <td>{i.titulos.map((t: any) => <div key={t.id} className="muted" style={{ fontSize: 12 }}>{t.descricao} · venceu {data(t.vencimento)} · {reais(t.valor)}</div>)}</td>
                      <td className="num">{i.maiorAtraso} dias</td>
                      <td className="num"><b>{reais(i.total)}</b></td>
                      <td>{i.problemas.map((p: string) => <div key={p} className={`etiqueta ${p.startsWith('sem CPF') ? 'erro' : 'alerta'}`} style={{ marginBottom: 2 }}>{p}</div>)}</td>
                    </tr>
                  );
                })}
                {!itens.length && <tr><td colSpan={6} className="vazio">{busca.trim() ? 'Ninguém com esse nome, CPF ou cidade nesta lista.' : 'Ninguém passou do prazo.'}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="cartao coluna">
        <div className="flex" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0 }}>Já enviados</h3>
          {cfg.data!.configurado && <button className="botao claro pequeno" disabled={baixas.isPending} onClick={() => baixas.mutate()}>{baixas.isPending ? 'Avisando…' : 'Avisar pagamentos agora'}</button>}
        </div>
        {baixas.data && <span className="muted">{baixas.data.avisados} pagamento(s)/cancelamento(s) avisado(s){baixas.data.erros ? `, ${baixas.data.erros} com erro` : ''}.</span>}
        <p className="muted" style={{ margin: 0 }}>Quando um título enviado é pago, cancelado ou renegociado aqui, o sistema avisa a Wide sozinho (a cada hora).</p>
        {env.isLoading ? <Carregando /> : env.error ? <Erro erro={env.error} /> : (
          <div style={{ overflowX: 'auto' }}>
            <table className="tabela">
              <thead><tr><th>Pessoa</th><th>Vencimento</th><th className="num">Valor</th><th>Enviado em</th><th>Situação</th></tr></thead>
              <tbody>
                {enviados.map((e) => (
                  <tr key={e.id}>
                    <td><Link to={`/cobranca/devedor/${e.pessoaId}`}>{e.nome}</Link></td>
                    <td>{data(e.vencimento)}</td>
                    <td className="num">{reais(e.valor)}</td>
                    <td>{dataHora(e.enviadoEm)}</td>
                    <td>
                      {e.status === 'baixado'
                        ? <span className="etiqueta ok">{e.situacaoTitulo === 'pago' ? 'Pago aqui · avisado' : 'Baixado · avisado'}</span>
                        : e.situacaoTitulo === 'aberto' || e.situacaoTitulo === 'protestado'
                          ? <span className="etiqueta alerta">Com a Wide</span>
                          : <span className="etiqueta neutra">Pago aqui · avisando</span>}
                      {e.erroBaixa && <div className="muted" style={{ fontSize: 12 }}>Erro ao avisar: {e.erroBaixa}</div>}
                    </td>
                  </tr>
                ))}
                {!env.data?.length && <tr><td colSpan={5} className="vazio">Nada enviado ainda.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
