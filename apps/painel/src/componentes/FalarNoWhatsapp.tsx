import { useMutation } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api, pode } from '../api';
import { usarCanais } from '../paginas/crm/comum';

/** Ícone para falar com a pessoa: abre a conversa dela no CRM (pelo número do sistema). Sem acesso ao CRM, abre o WhatsApp. */
export function FalarNoWhatsapp({ nome, telefone }: { nome: string; telefone: string | null | undefined }) {
  const navegar = useNavigate();
  const crm = pode('crm', 'editar');
  const canais = usarCanais();
  const abrir = useMutation({
    mutationFn: () => {
      const ativos = (canais.data ?? []).filter((c: any) => c.ativo !== false && !c.excluidoEm);
      const canal = ativos.find((c: any) => c.tipo !== 'oficial' && c.tipo !== 'instagram') ?? ativos.find((c: any) => c.tipo !== 'instagram');
      if (!canal) throw new Error('Nenhum número de WhatsApp ativo no CRM.');
      return api<{ id: string }>('/crm/conversas/nova', { corpo: { canalId: canal.id, telefone, nome } });
    },
    onSuccess: (r) => navegar(`/crm?aba=conversas&conversa=${r.id}`),
    onError: (e) => window.alert((e as Error).message),
  });
  if (!telefone) return null;
  const digitos = telefone.replace(/\D/g, '');
  const estilo = { display: 'inline-flex', alignItems: 'center', gap: 4, color: '#1f8f4e', fontWeight: 600, background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit' } as const;
  const icone = <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.1 5.1 0 0 0 1.1 2.7 11.7 11.7 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.4-.2Z" /></svg>;
  if (!crm) return <a href={`https://wa.me/${digitos.length <= 11 ? `55${digitos}` : digitos}`} target="_blank" rel="noreferrer" style={estilo} title="Abrir no WhatsApp">{icone} WhatsApp</a>;
  return <button type="button" style={estilo} disabled={abrir.isPending} onClick={() => abrir.mutate()} title="Abrir a conversa com ela no CRM">{icone} {abrir.isPending ? 'Abrindo…' : 'Mensagem'}</button>;
}
