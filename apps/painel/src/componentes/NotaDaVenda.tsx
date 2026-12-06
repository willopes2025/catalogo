import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, pode } from '../api';
import { Campo, Erro, camposComErro } from './ui';
import { useConsulta } from './consultas';

interface Nota { id: string; modelo: 'nfce' | 'nfe'; status: string; numero: string | null; urlDanfe: string | null; mensagem: string | null; criadoEm: string }
interface Dest { nome: string; documento: string; inscricaoEstadual: string; email: string; cep: string; logradouro: string; numero: string; complemento: string; bairro: string; cidade: string; uf: string }

const nomeModelo = (m: string) => (m === 'nfe' ? 'NF-e' : 'NFC-e');
/** Prazo da SEFAZ para cancelar: NFC-e 30 minutos, NF-e 24 horas depois da autorização. */
const prazoCancelar = (n: Nota) => new Date(new Date(n.criadoEm).getTime() + (n.modelo === 'nfe' ? 24 * 60 : 30) * 60_000);
const hora = (d: Date) => d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * Nota fiscal da venda. NFC-e é o caminho normal do caixa (botão principal); NF-e (empresa, outro estado ou cliente que
 * pede nota com endereço) fica como opção secundária e abre um formulário com CPF/CNPJ e endereço.
 * Depois que uma nota sai, os botões de emissão somem: fica "Ver nota" e "Cancelar nota" (no prazo da SEFAZ).
 */
export function NotaDaVenda({ vendaId, revenda = false, podeEmitir = true, aoMudar }: { vendaId: string; revenda?: boolean; /** Venda cancelada: só mostra a nota que já existe. */ podeEmitir?: boolean; aoMudar?: () => void }) {
  const qc = useQueryClient();
  const notas = useQuery({ queryKey: ['notas-venda', vendaId], queryFn: () => api<Nota[]>(`/fiscal/notas?origemId=${vendaId}`), enabled: pode('fiscal', 'ver') });
  const [formNfe, setFormNfe] = useState(false);
  const [cancelando, setCancelando] = useState(false);
  const [just, setJust] = useState('');
  const atualizar = () => { qc.invalidateQueries({ queryKey: ['notas-venda', vendaId] }); qc.invalidateQueries({ queryKey: ['venda', vendaId] }); qc.invalidateQueries({ queryKey: ['venda-envio', vendaId] }); aoMudar?.(); };
  const nfce = useMutation({ mutationFn: () => api<Nota>(`/fiscal/nfce/venda/${vendaId}`, { corpo: {} }), onSettled: atualizar });
  const consultar = useMutation({ mutationFn: (id: string) => api(`/fiscal/notas/${id}/consultar`, { corpo: {} }), onSettled: atualizar });
  const cancelar = useMutation({ mutationFn: (id: string) => api(`/fiscal/notas/${id}/cancelar`, { corpo: { justificativa: just } }), onSuccess: () => { setCancelando(false); setJust(''); }, onSettled: atualizar });
  if (!pode('fiscal', 'ver')) return null;
  const lista = notas.data ?? [];
  const ativa = lista.find((n) => ['autorizada', 'processando', 'pendente'].includes(n.status));
  const ultimoErro = !ativa ? lista.find((n) => n.status === 'erro' || n.status === 'denegada') : undefined;

  if (ativa) {
    const prazo = prazoCancelar(ativa);
    const noPrazo = prazo.getTime() > Date.now();
    return (
      <div className="coluna" style={{ gap: 6 }}>
        <div className="nota-venda">
          {ativa.status === 'autorizada' && ativa.urlDanfe ? (
            <a className="botao" href={ativa.urlDanfe} target="_blank" rel="noreferrer">Ver nota · {nomeModelo(ativa.modelo)} nº {ativa.numero}</a>
          ) : (
            <>
              <span className="etiqueta neutra">{nomeModelo(ativa.modelo)} em processamento na SEFAZ</span>
              <button className="botao claro pequeno" disabled={consultar.isPending} onClick={() => consultar.mutate(ativa.id)}>{consultar.isPending ? 'Consultando…' : 'Atualizar'}</button>
            </>
          )}
          {ativa.status === 'autorizada' && pode('fiscal', 'excluir') && !cancelando && (
            <button className="botao claro pequeno perigo" onClick={() => setCancelando(true)} title={noPrazo ? `Prazo da SEFAZ: até ${hora(prazo)}` : 'O prazo normal da SEFAZ já passou'}>Cancelar nota</button>
          )}
        </div>
        {ativa.status === 'autorizada' && <span className="muted" style={{ fontSize: 12 }}>{noPrazo ? `Dá para cancelar até ${hora(prazo)} (${ativa.modelo === 'nfe' ? '24 horas' : '30 minutos'} depois de emitida).` : 'O prazo de cancelamento da SEFAZ já passou: para desfazer, use devolução.'}</span>}
        {cancelando && (
          <div className="cartao coluna" style={{ gap: 8, maxWidth: 480 }}>
            <Campo rotulo="Motivo do cancelamento (mínimo 15 letras, vai para a SEFAZ)"><input value={just} onChange={(e) => setJust(e.target.value)} placeholder="Ex.: nota emitida com o cliente errado" autoFocus /></Campo>
            {cancelar.error && <Erro erro={cancelar.error} />}
            <div className="flex" style={{ gap: 8 }}>
              <button className="botao perigo" disabled={just.trim().length < 15 || cancelar.isPending} onClick={() => cancelar.mutate(ativa.id)}>{cancelar.isPending ? 'Cancelando…' : 'Cancelar a nota'}</button>
              <button className="botao claro" onClick={() => setCancelando(false)}>Voltar</button>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (!pode('fiscal', 'criar') || !podeEmitir) return null;
  return (
    <div className="coluna" style={{ gap: 6 }}>
      <div className="nota-venda">
        {revenda ? (
          <button className="botao" onClick={() => setFormNfe(true)}>Emitir NF-e</button>
        ) : (
          <>
            <button className="botao" disabled={nfce.isPending} onClick={() => nfce.mutate()}>{nfce.isPending ? 'Emitindo…' : 'Emitir NFC-e'}</button>
            <button className="link-secundario" onClick={() => setFormNfe(true)}>Emitir NF-e (empresa ou outro estado)</button>
          </>
        )}
      </div>
      {nfce.error && <Erro erro={nfce.error} />}
      {ultimoErro && <span className="muted" style={{ fontSize: 12, color: 'var(--erro)' }}>Última tentativa ({nomeModelo(ultimoErro.modelo)}) voltou com erro: {ultimoErro.mensagem ?? 'sem detalhe'}</span>}
      {formNfe && <FormNfe vendaId={vendaId} fechar={() => setFormNfe(false)} emitida={() => { setFormNfe(false); atualizar(); }} />}
    </div>
  );
}

/** NF-e só sai com CPF/CNPJ e endereço completo de quem recebe: pede (ou confirma) antes de mandar para a SEFAZ. */
function FormNfe({ vendaId, fechar, emitida }: { vendaId: string; fechar: () => void; emitida: () => void }) {
  const [d, setD] = useState<Dest | null>(null);
  const inicial = useQuery({
    queryKey: ['nfe-destinatario', vendaId],
    queryFn: () => api<Partial<Record<keyof Dest, string | null>> | null>(`/fiscal/nfe/venda/${vendaId}/destinatario`),
  });
  const cep = useConsulta('cep');
  const cnpj = useConsulta('cnpj');
  const vazio: Dest = { nome: '', documento: '', inscricaoEstadual: '', email: '', cep: '', logradouro: '', numero: '', complemento: '', bairro: '', cidade: '', uf: '' };
  const atual: Dest = d ?? { ...vazio, ...Object.fromEntries(Object.entries(inicial.data ?? {}).filter(([k, v]) => k in vazio && v != null)) };
  const mudar = (campo: keyof Dest, valor: string) => setD({ ...atual, [campo]: valor });
  const emitir = useMutation({ mutationFn: () => api(`/fiscal/nfe/venda/${vendaId}`, { corpo: { destinatario: atual } }), onSuccess: emitida });
  const erros = camposComErro(emitir.error);
  const e = (k: string) => erros[`destinatario.${k}`];
  const pj = atual.documento.replace(/\D/g, '').length === 14;
  return (
    <div className="modal-fundo" onClick={fechar}>
      <div className="cartao modal coluna" onClick={(ev) => ev.stopPropagation()} style={{ maxWidth: 620, gap: 10 }}>
        <h3 style={{ margin: 0 }}>Emitir NF-e</h3>
        <p className="muted" style={{ margin: 0 }}>A NF-e só sai com CPF/CNPJ e endereço completo de quem recebe. Confira os dados; eles ficam salvos no cadastro.</p>
        <div className="form" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <Campo rotulo="CPF ou CNPJ" erro={e('documento')}>
            <input inputMode="numeric" value={atual.documento} onChange={(ev) => { mudar('documento', ev.target.value); cnpj.buscar(ev.target.value, (c) => setD((x) => ({ ...(x ?? atual), documento: ev.target.value, nome: c.razaoSocial ?? (x ?? atual).nome, inscricaoEstadual: c.inscricaoEstadual ?? '', email: c.email ?? (x ?? atual).email, cep: c.cep ?? '', logradouro: c.logradouro ?? '', numero: c.numero ?? '', complemento: c.complemento ?? '', bairro: c.bairro ?? '', cidade: c.cidade ?? '', uf: c.uf ?? '' }))); }} />
          </Campo>
          <Campo rotulo={pj ? 'Razão social' : 'Nome'} erro={e('nome')}><input value={atual.nome} onChange={(ev) => mudar('nome', ev.target.value)} /></Campo>
          {cnpj.aviso && <div className={cnpj.aviso.erro ? 'aviso alerta' : 'muted'} style={{ gridColumn: 'span 2', fontSize: 13 }}>{cnpj.aviso.texto}</div>}
          {pj && <Campo rotulo="Inscrição estadual (vazio = isenta)" erro={e('inscricaoEstadual')}><input value={atual.inscricaoEstadual} onChange={(ev) => mudar('inscricaoEstadual', ev.target.value)} /></Campo>}
          <Campo rotulo="E-mail (a nota vai para ele)" erro={e('email')}><input type="email" value={atual.email} onChange={(ev) => mudar('email', ev.target.value)} /></Campo>
          <Campo rotulo="CEP" erro={e('cep')}>
            <input inputMode="numeric" value={atual.cep} onChange={(ev) => { mudar('cep', ev.target.value); cep.buscar(ev.target.value, (c) => setD((x) => ({ ...(x ?? atual), cep: ev.target.value, logradouro: c.logradouro ?? '', bairro: c.bairro ?? '', cidade: c.cidade ?? '', uf: c.uf ?? '' }))); }} />
          </Campo>
          <Campo rotulo="Rua" erro={e('logradouro')}><input value={atual.logradouro} onChange={(ev) => mudar('logradouro', ev.target.value)} /></Campo>
          {cep.aviso && <div className={cep.aviso.erro ? 'aviso alerta' : 'muted'} style={{ gridColumn: 'span 2', fontSize: 13 }}>{cep.aviso.texto}</div>}
          <Campo rotulo="Número" erro={e('numero')}><input value={atual.numero} onChange={(ev) => mudar('numero', ev.target.value)} placeholder="S/N" /></Campo>
          <Campo rotulo="Complemento"><input value={atual.complemento} onChange={(ev) => mudar('complemento', ev.target.value)} /></Campo>
          <Campo rotulo="Bairro" erro={e('bairro')}><input value={atual.bairro} onChange={(ev) => mudar('bairro', ev.target.value)} /></Campo>
          <Campo rotulo="Cidade" erro={e('cidade')}><input value={atual.cidade} onChange={(ev) => mudar('cidade', ev.target.value)} /></Campo>
          <Campo rotulo="UF" erro={e('uf')}><input value={atual.uf} maxLength={2} onChange={(ev) => mudar('uf', ev.target.value.toUpperCase())} /></Campo>
        </div>
        {emitir.error && !Object.keys(erros).length && <Erro erro={emitir.error} />}
        <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="botao" disabled={emitir.isPending || inicial.isLoading} onClick={() => emitir.mutate()}>{emitir.isPending ? 'Emitindo…' : 'Emitir NF-e'}</button>
          <button className="botao claro" onClick={fechar}>Cancelar</button>
        </div>
      </div>
    </div>
  );
}
