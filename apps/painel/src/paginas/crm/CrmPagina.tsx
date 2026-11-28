import { useSearchParams } from 'react-router-dom';
import { pode } from '../../api';
import { Topo } from '../../componentes/ui';
import { Funil } from './Funil';
import { Conversas } from './Conversas';
import { Disparos, Gatilhos, Tarefas } from './Automacoes';
import { Configurar } from './Configurar';
import { ListaEnvios } from './Envios';
import { usarContadores } from './comum';
import './crm.css';

type Aba = 'funil' | 'conversas' | 'tarefas' | 'disparos' | 'envios' | 'gatilhos' | 'configurar';

/** CRM: funis em quadro, conversas com fila de espera, tarefas, gatilhos, disparos e configuração. */
export function CrmPagina() {
  const [params, setParams] = useSearchParams();
  const aba = (params.get('aba') as Aba) || 'funil';
  const cont = usarContadores();
  const c = cont.data;
  const abas: [Aba, string, number?, boolean?][] = [
    ['funil', 'Funis'],
    ['conversas', 'Conversas', (c?.fila ?? 0) + (c?.naoLidas ?? 0) || undefined],
    ['tarefas', 'Tarefas', c?.tarefasVencidas || undefined, true],
    ['gatilhos', 'Gatilhos'],
    ['disparos', 'Disparos'],
    ['envios', 'Envios em lote'],
    ...(pode('crm', 'excluir') || pode('configuracoes', 'editar') ? ([['configurar', 'Configurar']] as [Aba, string][]) : []),
  ];
  const resumo = c ? `${c.fila} na fila · ${c.minhas} com você${c.tarefasVencidas ? ` · ${c.tarefasVencidas} tarefa(s) vencida(s)` : ''}${c.mencoes ? ` · ${c.mencoes} menção(ões)` : ''}` : undefined;
  // Conversas: cabeçalho enxuto (só as abas e o resumo numa linha) para o chat ocupar a tela.
  const compacto = aba === 'conversas';
  return (
    <div className={compacto ? 'crm-compacto' : undefined}>
      {!compacto && <Topo
        eb="CRM"
        titulo={{ funil: 'Funis', conversas: 'Conversas', tarefas: 'Minhas tarefas', gatilhos: 'Gatilhos', disparos: 'Disparos em massa', envios: 'Envios em lote', configurar: 'Configurar o CRM' }[aba]}
        sub={c ? `${c.fila} na fila de espera · ${c.minhas} conversa(s) com você${c.tarefasVencidas ? ` · ${c.tarefasVencidas} tarefa(s) vencida(s)` : ''}${c.mencoes ? ` · ${c.mencoes} menção(ões) a você` : ''}` : undefined}
      />}
      <div className="abas" role="tablist">
        {abas.map(([k, nome, n, alerta]) => (
          <button key={k} role="tab" className={aba === k ? 'ativa' : ''} onClick={() => setParams(k === 'funil' ? {} : { aba: k })}>
            {nome} {n ? <span className="bolha-n" style={alerta ? undefined : { background: 'var(--dourado)' }}>{n}</span> : null}
          </button>
        ))}
        {compacto && resumo && <span className="abas-resumo">{resumo}</span>}
      </div>
      {aba === 'funil' && <Funil />}
      {aba === 'conversas' && <Conversas inicial={params.get('conversa')} rascunho={params.get('texto')} />}
      {aba === 'tarefas' && <Tarefas />}
      {aba === 'gatilhos' && <Gatilhos />}
      {aba === 'disparos' && <Disparos />}
      {aba === 'envios' && <ListaEnvios />}
      {aba === 'configurar' && <Configurar />}
    </div>
  );
}
