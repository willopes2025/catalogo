import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { dataHora } from '../formato';
import { Erro } from './ui';

const ROTULO: Record<string, string> = { criada: 'Conta aberta, aguardando documentos', documentos_enviados: 'Documentos enviados, em análise no Asaas', aprovada: 'Aprovada pelo Asaas' };

/**
 * Conta Asaas que a representante abriu pelo app. O Asaas analisa os documentos; quando aprovar, a matriz marca aqui
 * e o split passa a valer (antes disso o que ela tem a receber vira crédito no fechamento).
 */
export function AsaasPessoa({ pessoa, editavel }: { pessoa: { id: string; asaasContaStatus?: string | null; asaasWalletId?: string | null; asaasContaCriadaEm?: string | null }; editavel: boolean }) {
  const qc = useQueryClient();
  const mudar = useMutation({ mutationFn: (status: string) => api(`/pessoas/${pessoa.id}/asaas-status`, { corpo: { status } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['pessoa', pessoa.id] }) });
  if (!pessoa.asaasContaStatus) return null;
  return (
    <div className="cartao">
      <div className="secao">Conta Asaas (aberta pelo app)</div>
      <p style={{ margin: '4px 0' }}><b>{ROTULO[pessoa.asaasContaStatus] ?? pessoa.asaasContaStatus}</b>{pessoa.asaasContaCriadaEm ? ` · aberta em ${dataHora(pessoa.asaasContaCriadaEm)}` : ''}</p>
      <p className="muted" style={{ margin: '4px 0' }}>Wallet ID: {pessoa.asaasWalletId}</p>
      {editavel && pessoa.asaasContaStatus !== 'aprovada' && <p className="muted" style={{ margin: '4px 0' }}>Confira no Asaas (Minha conta › Subcontas) se os documentos foram aprovados antes de marcar.</p>}
      {editavel && (
        <div className="linha">
          {pessoa.asaasContaStatus !== 'aprovada' && <button className="botao" disabled={mudar.isPending} onClick={() => mudar.mutate('aprovada')}>Marcar como aprovada</button>}
          {pessoa.asaasContaStatus === 'aprovada' && <button className="botao claro" disabled={mudar.isPending} onClick={() => mudar.mutate('documentos_enviados')}>Voltar para em análise</button>}
        </div>
      )}
      {mudar.error && <Erro erro={mudar.error} />}
    </div>
  );
}
