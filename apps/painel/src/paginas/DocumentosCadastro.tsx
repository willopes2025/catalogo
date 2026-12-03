import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { api } from '../api';
import { Carregando, Erro } from '../componentes/ui';

interface Publico {
  nome: string;
  aberto: boolean;
  completo: boolean;
  itens: { chave: string; nome: string; dica: string; obrigatorio: boolean; status: string; motivo: string | null; enviados: number }[];
  referencias: { nome: string; relacao: string | null; telefone: string }[];
  referenciasMin: number;
}

const SITUACAO: Record<string, [string, string]> = {
  pendente: ['Falta enviar', 'neutra'],
  enviado: ['Recebido · em conferência', 'alerta'],
  aprovado: ['Aprovado ✔', 'ok'],
  recusado: ['Envie de novo', 'erro'],
};

/** Reduz fotos grandes do celular (até 1800 px, JPEG) para subir rápido; PDF vai como está. */
async function prepararArquivo(f: File): Promise<{ mime: string; base64: string; nome: string }> {
  const ler = (b: Blob) => new Promise<string>((ok, erro) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => erro(new Error('Não foi possível ler o arquivo.')); r.readAsDataURL(b); });
  if (!f.type.startsWith('image/') || (f.size < 1.5 * 1024 * 1024 && ['image/jpeg', 'image/png', 'image/webp'].includes(f.type))) return { mime: f.type || 'application/pdf', base64: await ler(f), nome: f.name };
  const url = URL.createObjectURL(f);
  try {
    const img = await new Promise<HTMLImageElement>((ok, erro) => { const i = new Image(); i.onload = () => ok(i); i.onerror = erro; i.src = url; });
    const esc = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * esc);
    c.height = Math.round(img.naturalHeight * esc);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return { mime: 'image/jpeg', base64: c.toDataURL('image/jpeg', 0.85), nome: f.name.replace(/\.\w+$/, '') + '.jpg' };
  } catch {
    return { mime: f.type, base64: await ler(f), nome: f.name };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Página que a candidata abre pelo WhatsApp para mandar documentos e referências. */
export function DocumentosCadastro() {
  const { token } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['doc-cadastro', token], queryFn: () => api<Publico>(`/publico/habilitacao/${token}`) });
  const [enviando, setEnviando] = useState<string | null>(null);
  const [refs, setRefs] = useState<{ nome: string; telefone: string; relacao: string }[] | null>(null);
  const enviar = useMutation({
    mutationFn: async ({ item, f }: { item: string; f: File }) => {
      setEnviando(item);
      const a = await prepararArquivo(f);
      if (a.base64.length > 13_500_000) throw new Error('O arquivo é grande demais (máximo 10 MB).');
      return api(`/publico/habilitacao/${token}/documentos`, { corpo: { item, ...a } });
    },
    onSettled: () => { setEnviando(null); qc.invalidateQueries({ queryKey: ['doc-cadastro', token] }); },
  });
  const salvarRefs = useMutation({
    mutationFn: (r: { nome: string; telefone: string; relacao: string }[]) => api(`/publico/habilitacao/${token}/referencias`, { metodo: 'PUT', corpo: { referencias: r.map((x) => ({ ...x, relacao: x.relacao || null })) } }),
    onSuccess: () => { setRefs(null); qc.invalidateQueries({ queryKey: ['doc-cadastro', token] }); },
  });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <div className="publico"><Erro erro={q.error} /></div>;
  const d = q.data!;
  const lista = refs ?? Array.from({ length: Math.max(d.referenciasMin, 1) }, () => ({ nome: '', telefone: '', relacao: '' }));
  const refsOk = d.referencias.length >= d.referenciasMin;
  return (
    <div className="publico" style={{ maxWidth: 640 }}>
      <div className="cab">
        <img src="/logo-creme.png" alt="Aritana Semijoias" />
        <h1 style={{ fontSize: 22 }}>Olá, {d.nome}! Seus documentos</h1>
        <p style={{ color: '#d9cfc1', fontSize: 14 }}>Envie cada documento no seu espaço. Pode tirar a foto na hora, com boa luz e tudo legível. Seus dados ficam guardados com segurança e só a equipe da Aritana vê.</p>
      </div>
      {!d.aberto ? (
        <div className="aviso ok" style={{ marginTop: 14 }}>{d.completo ? 'Recebemos tudo. Obrigada! Agora é com a nossa equipe: você recebe o contrato para assinar pelo WhatsApp.' : 'Este cadastro não está recebendo documentos agora. Fale com a Aritana pelo WhatsApp.'}</div>
      ) : (
        <>
          {d.completo && <div className="aviso ok" style={{ marginTop: 14 }}>Tudo certo por aqui! Você recebe o contrato para assinar pelo WhatsApp.</div>}
          <div className="coluna" style={{ gap: 10, marginTop: 14 }}>
            {d.itens.map((i) => {
              const [rot, cor] = SITUACAO[i.status] ?? [i.status, 'neutra'];
              return (
                <div key={i.chave} className="cartao" style={{ padding: 14 }}>
                  <div className="flex" style={{ justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 16 }}>{i.nome}{!i.obrigatorio && <span className="muted" style={{ fontWeight: 400 }}> (opcional)</span>}</div>
                      {i.dica && <div className="muted" style={{ fontSize: 13 }}>{i.dica}</div>}
                      {i.status === 'recusado' && i.motivo && <div style={{ color: 'var(--erro)', fontSize: 13, marginTop: 4 }}>Motivo: {i.motivo}</div>}
                      {i.enviados > 0 && i.status !== 'recusado' && <div className="muted" style={{ fontSize: 12 }}>{i.enviados} arquivo(s) recebido(s)</div>}
                    </div>
                    <span className={`etiqueta ${cor}`}>{rot}</span>
                  </div>
                  {i.status !== 'aprovado' && <Escolher rotulo={i.enviados ? 'Enviar outra foto (ex.: o verso)' : 'Enviar foto ou PDF'} ocupado={enviando === i.chave} aoEscolher={(f) => enviar.mutate({ item: i.chave, f })} />}
                </div>
              );
            })}
          </div>
          {enviar.error && <div style={{ marginTop: 10 }}><Erro erro={enviar.error} /></div>}
          {d.referenciasMin > 0 && (
            <div className="cartao" style={{ marginTop: 14, padding: 14 }}>
              <div style={{ fontWeight: 700, fontSize: 16 }}>Contatos de referência {refsOk && <span className="etiqueta ok">Recebido ✔</span>}</div>
              <div className="muted" style={{ fontSize: 13 }}>Nome e telefone de {d.referenciasMin} pessoa(s) que conhecem você (família, amigas, vizinhas). Não pode ser o seu número.</div>
              {refsOk && !refs ? (
                <>
                  <ul style={{ margin: '8px 0', paddingLeft: 18 }}>{d.referencias.map((r) => <li key={r.nome + r.telefone}>{r.nome}{r.relacao ? ` (${r.relacao})` : ''} · {r.telefone}</li>)}</ul>
                  <button className="botao claro pequeno" onClick={() => setRefs(lista)}>Trocar as referências</button>
                </>
              ) : (
                <div className="coluna" style={{ gap: 8, marginTop: 8 }}>
                  {lista.map((r, i) => (
                    <div key={i} className="coluna" style={{ gap: 4, borderTop: i ? '1px solid var(--linha)' : undefined, paddingTop: i ? 8 : 0 }}>
                      <input placeholder={`Nome da ${i + 1}ª pessoa`} value={r.nome} onChange={(e) => setRefs(lista.map((x, j) => (j === i ? { ...x, nome: e.target.value } : x)))} />
                      <div className="flex" style={{ gap: 6 }}>
                        <input placeholder="Telefone com DDD" inputMode="tel" value={r.telefone} onChange={(e) => setRefs(lista.map((x, j) => (j === i ? { ...x, telefone: e.target.value } : x)))} style={{ flex: 1 }} />
                        <input placeholder="Relação (mãe, amiga…)" value={r.relacao} onChange={(e) => setRefs(lista.map((x, j) => (j === i ? { ...x, relacao: e.target.value } : x)))} style={{ flex: 1 }} />
                      </div>
                    </div>
                  ))}
                  {salvarRefs.error && <Erro erro={salvarRefs.error} />}
                  <button className="botao" disabled={salvarRefs.isPending || lista.some((r) => r.nome.trim().length < 3 || r.telefone.replace(/\D/g, '').length < 10)} onClick={() => salvarRefs.mutate(lista)}>{salvarRefs.isPending ? 'Enviando…' : 'Enviar referências'}</button>
                </div>
              )}
            </div>
          )}
        </>
      )}
      <p className="muted" style={{ textAlign: 'center', fontSize: 12, marginTop: 18 }}>Aritana Semijoias</p>
    </div>
  );
}

function Escolher({ rotulo, ocupado, aoEscolher }: { rotulo: string; ocupado: boolean; aoEscolher: (f: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div style={{ marginTop: 10 }}>
      <input ref={ref} type="file" accept="image/*,application/pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) aoEscolher(f); e.target.value = ''; }} />
      <button className="botao" style={{ width: '100%' }} disabled={ocupado} onClick={() => ref.current?.click()}>{ocupado ? 'Enviando…' : `📷 ${rotulo}`}</button>
    </div>
  );
}
