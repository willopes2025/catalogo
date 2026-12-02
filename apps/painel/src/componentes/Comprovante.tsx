import { useMutation } from '@tanstack/react-query';
import { abrirArquivo, api, pode } from '../api';
import { Erro } from './ui';

/** Depois da baixa (ou numa conta paga): abrir o comprovante em PDF ou mandar para a pessoa por WhatsApp/e-mail. */
export function ComprovantePagamento({ tituloId, maletaId, fechar, titulo = 'Comprovante de pagamento' }: { tituloId: string; /** Parcela de acerto aberta pela tela da maleta (permissão de maletas). */ maletaId?: string; fechar?: () => void; titulo?: string }) {
  const base = maletaId ? `/maletas/${maletaId}/parcelas/${tituloId}` : `/financeiro/titulos/${tituloId}`;
  const podeEnviar = maletaId ? pode('maletas', 'editar') : pode('financeiro', 'editar');
  const abrir = useMutation({ mutationFn: () => abrirArquivo(`${base}/comprovante.pdf`) });
  const enviar = useMutation({ mutationFn: (via: 'whatsapp' | 'email') => api<{ whatsapp?: string; email?: string }>(`${base}/comprovante/enviar`, { corpo: { whatsapp: via === 'whatsapp', email: via === 'email' } }) });
  const r = enviar.data;
  return (
    <div className="cartao" style={{ marginBottom: 14 }}>
      <div className="flex entre" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div>
          <h3 style={{ margin: 0 }}>🧾 {titulo}</h3>
          <p className="muted" style={{ margin: '4px 0 0' }}>Não é documento fiscal. Vai em PDF, como o do Jueri.</p>
        </div>
        <div className="flex" style={{ flexWrap: 'wrap', gap: 6 }}>
          <button className="botao claro" disabled={abrir.isPending} onClick={() => abrir.mutate()}>{abrir.isPending ? 'Abrindo…' : 'Ver / baixar PDF'}</button>
          {podeEnviar && <button className="botao" disabled={enviar.isPending} onClick={() => enviar.mutate('whatsapp')}>Enviar pelo WhatsApp</button>}
          {podeEnviar && <button className="botao claro" disabled={enviar.isPending} onClick={() => enviar.mutate('email')}>Por e-mail</button>}
          {fechar && <button className="botao claro" onClick={fechar}>Fechar</button>}
        </div>
      </div>
      {r?.whatsapp && <div className={`aviso ${r.whatsapp === 'enviado' ? 'ok' : 'alerta'}`} style={{ marginTop: 8 }}>WhatsApp: {r.whatsapp === 'enviado' ? 'comprovante enviado (fica na conversa da pessoa no CRM).' : r.whatsapp}</div>}
      {r?.email && <div className={`aviso ${r.email === 'enviado' ? 'ok' : 'alerta'}`} style={{ marginTop: 8 }}>E-mail: {r.email === 'enviado' ? 'comprovante enviado.' : r.email}</div>}
      {(abrir.error || enviar.error) && <Erro erro={abrir.error ?? enviar.error} />}
    </div>
  );
}
