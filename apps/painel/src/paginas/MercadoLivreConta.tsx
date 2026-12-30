import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api, pode } from '../api';
import { Campo, Erro } from '../componentes/ui';

export interface ConfigMl { localId: string | null; tipoAnuncio: 'gold_special' | 'gold_pro'; garantiaDias: number; pesoEmbalagemG: number; vendaAutomatica: boolean }
export interface ContaMl { configurado: boolean; conectado: boolean; conta: string | null; retorno: string; notificacoes: string; local: { id: string; nome: string } | null; config: ConfigMl; disponivel: Record<string, number> }

export const usarContaMl = () => useQuery({ queryKey: ['ml-conta'], queryFn: () => api<ContaMl>('/marketplace/ml/conta') });

const RETORNO: Record<string, { ok?: boolean; texto: string }> = {
  ok: { ok: true, texto: 'Mercado Livre conectado.' },
  negado: { texto: 'A autorização foi cancelada no Mercado Livre. Clique em "Conectar" para tentar de novo.' },
  erro: { texto: 'Não deu para conectar. Confira o App ID, a Secret Key e se o Redirect URI da aplicação é igual ao daqui, e tente de novo.' },
  sem_offline: { texto: 'A aplicação foi criada sem "acesso offline". Marque essa permissão no Mercado Livre e conecte de novo.' },
  outra_conta: { texto: 'Você entrou com outra conta do Mercado Livre, e já existem anúncios da conta anterior. Saia do Mercado Livre e entre com a conta da Aritana.' },
  conta_fora_do_brasil: { texto: 'Essa conta não é do Mercado Livre Brasil.' },
};

function Copiar({ rotulo, valor }: { rotulo: string; valor: string }) {
  const [ok, setOk] = useState(false);
  return <Campo rotulo={rotulo} className="l4"><div className="flex" style={{ gap: 8 }}><input readOnly value={valor} onFocus={(e) => e.target.select()} style={{ flex: 1 }} /><button type="button" className="botao claro pequeno" onClick={() => void navigator.clipboard.writeText(valor).then(() => { setOk(true); setTimeout(() => setOk(false), 1500); })}>{ok ? 'Copiado' : 'Copiar'}</button></div></Campo>;
}

/** Conexão da conta, local do estoque e regras dos anúncios. */
export function ContaMercadoLivre() {
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const volta = RETORNO[params.get('ml') ?? ''];
  const gestor = pode('configuracoes', 'editar');
  const c = usarContaMl();
  const [aberto, setAberto] = useState(false);
  const atualizar = () => qc.invalidateQueries({ queryKey: ['ml-conta'] });
  const conectar = useMutation({ mutationFn: () => api<{ url: string }>('/marketplace/ml/conectar'), onSuccess: (r) => { window.location.href = r.url; } });
  const sair = useMutation({ mutationFn: () => api('/marketplace/ml/desconectar', { corpo: {} }), onSuccess: atualizar });
  const criarLocal = useMutation({ mutationFn: () => api('/marketplace/ml/criar-local', { corpo: {} }), onSuccess: atualizar });
  if (c.error) return <Erro erro={c.error} />;
  if (!c.data) return null;
  const d = c.data;
  const passo = !d.configurado ? 1 : !d.conectado ? 2 : !d.local ? 3 : 0;
  return (
    <div className="cartao coluna" style={{ gap: 10 }}>
      {volta && <div className={`aviso ${volta.ok ? 'ok' : 'alerta'}`}>{volta.texto}</div>}
      <div className="flex" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <b>Conta do Mercado Livre</b>
        <span className={`etiqueta ${d.conectado ? 'ok' : 'alerta'}`}>{d.conectado ? `conectada: ${d.conta}` : 'não conectada'}</span>
        {d.local && <span className="muted">Estoque: <b>{d.local.nome}</b></span>}
        {gestor && passo === 2 && <button className="botao pequeno" disabled={conectar.isPending} onClick={() => conectar.mutate()}>Conectar</button>}
        {gestor && <button className="botao claro pequeno" onClick={() => setAberto((v) => !v)}>{aberto ? 'Fechar' : 'Configurar'}</button>}
        {gestor && d.conectado && <button className="botao claro pequeno" disabled={sair.isPending} onClick={() => window.confirm('Desconectar o Mercado Livre? Os anúncios continuam no ar, mas estoque, preço e pedidos param de atualizar.') && sair.mutate()}>Desconectar</button>}
      </div>
      {passo === 1 && <div className="aviso">Falta criar a aplicação no Mercado Livre e colar o App ID e a Secret Key em <Link to="/configuracoes?aba=integracoes">Configurações › Integrações</Link>. Os dois endereços que a aplicação pede estão em "Configurar".</div>}
      {d.conectado && passo === 3 && <div className="aviso alerta">Falta o local de estoque do Mercado Livre: só as peças que estiverem nele são anunciadas. {gestor && <button className="botao pequeno" disabled={criarLocal.isPending} onClick={() => criarLocal.mutate()}>Criar o local "Mercado Livre"</button>}</div>}
      {(conectar.error || sair.error || criarLocal.error) && <Erro erro={conectar.error ?? sair.error ?? criarLocal.error} />}
      {aberto && gestor && <Regras d={d} salvo={atualizar} />}
    </div>
  );
}

function Regras({ d, salvo }: { d: ContaMl; salvo: () => void }) {
  const [f, setF] = useState(d.config);
  const locais = useQuery({ queryKey: ['locais'], queryFn: () => api<{ id: string; nome: string; tipo: string }[]>('/estoque/locais') });
  const salvar = useMutation({ mutationFn: () => api('/configuracoes/chave/mercado_livre', { metodo: 'PUT', corpo: f }), onSuccess: salvo });
  return (
    <div className="coluna" style={{ gap: 10 }}>
      <div className="form">
        <Copiar rotulo="Redirect URI (na aplicação do Mercado Livre)" valor={d.retorno} />
        <Copiar rotulo="Endereço das notificações (tópicos Orders, Items e Shipments)" valor={d.notificacoes} />
        <Campo rotulo="Local do estoque" ajuda="Só o que estiver neste local é anunciado"><select value={f.localId ?? ''} onChange={(e) => setF({ ...f, localId: e.target.value || null })}><option value="">Escolha…</option>{(locais.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select></Campo>
        <Campo rotulo="Tipo de anúncio"><select value={f.tipoAnuncio} onChange={(e) => setF({ ...f, tipoAnuncio: e.target.value as ConfigMl['tipoAnuncio'] })}><option value="gold_special">Clássico</option><option value="gold_pro">Premium (tarifa maior, parcelado sem juros)</option></select></Campo>
        <Campo rotulo="Garantia (dias)"><input type="number" min={0} value={f.garantiaDias} onChange={(e) => setF({ ...f, garantiaDias: Number(e.target.value) })} /></Campo>
        <Campo rotulo="Peso da embalagem (g)" ajuda="Soma ao peso da peça"><input type="number" min={0} value={f.pesoEmbalagemG} onChange={(e) => setF({ ...f, pesoEmbalagemG: Number(e.target.value) })} /></Campo>
      </div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" style={{ width: 'auto' }} checked={f.vendaAutomatica} onChange={(e) => setF({ ...f, vendaAutomatica: e.target.checked })} /> Pedido pago vira venda sozinho (baixa o estoque e lança no financeiro)</label>
      {salvar.error && <Erro erro={salvar.error} />}
      <div className="flex" style={{ gap: 8, alignItems: 'center' }}><button className="botao pequeno" disabled={salvar.isPending} onClick={() => salvar.mutate()}>Salvar</button>{salvar.isSuccess && <span className="muted">Salvo.</span>}</div>
    </div>
  );
}
