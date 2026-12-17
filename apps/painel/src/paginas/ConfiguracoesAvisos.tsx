import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, pode } from '../api';
import { dataHora } from '../formato';
import { Campo, Carregando, Erro } from '../componentes/ui';
import { TextoComVariaveis } from '../componentes/TextoComVariaveis';
import { usarCanais } from './crm/comum';
import { MODELOS, modeloSugerido, type CfgEtiquetas } from './etiquetasModelos';

/** Lê e grava uma configuração por chave (impressao, avisos, regras_garantia, regras_comissao). */
function useConfig<T>(chave: string) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['config', chave], queryFn: () => api<T>(`/configuracoes/chave/${chave}`) });
  const [v, setV] = useState<T | null>(null);
  useEffect(() => { if (q.data) setV(q.data); }, [q.data]);
  const salvar = useMutation({ mutationFn: (valor: T) => api<T>(`/configuracoes/chave/${chave}`, { metodo: 'PUT', corpo: valor }), onSuccess: () => qc.invalidateQueries({ queryKey: ['config', chave] }) });
  return { v, setV, salvar, carregando: q.isLoading };
}

const num = (s: string) => (s.trim() === '' ? 0 : Number(s.replace(',', '.')));
const pctTexto = (pb: number) => String(pb / 100).replace('.', ',');
const pbDe = (s: string) => Math.round(num(s) * 100);

function Salvar({ s, valor }: { s: { mutate: (v: any) => void; isPending: boolean; isSuccess: boolean; error: unknown }; valor: unknown }) {
  return (
    <div className="campo" style={{ gridColumn: 'span 4' }}>
      {s.error ? <Erro erro={s.error} /> : null}
      <div className="flex">
        <button className="botao" disabled={!pode('configuracoes', 'editar') || s.isPending} onClick={() => s.mutate(valor)}>Salvar</button>
        {s.isSuccess && <span className="muted">Salvo.</span>}
      </div>
    </div>
  );
}

export function AvisosERegras() {
  return (
    <div className="coluna">
      <WhatsappFinanceiro />
      <Avisos />
      <MensagensAgenda />
      <ParticipantesReunioes />
      <HabilitacaoCfg />
      <MensagemApp />
      <BoletoPrebaixaCfg />
      <Impressao />
      <OutrasRegras />
    </div>
  );
}

interface CfgPrebaixa { ativo: boolean; diasAntes: number; texto: string }

/** Boleto da pré-baixa: X dias antes do acerto, para quem lançou vendas no sistema. */
function BoletoPrebaixaCfg() {
  const { v, setV, salvar, carregando } = useConfig<CfgPrebaixa>('boleto_prebaixa');
  const padrao = useQuery({ queryKey: ['config-padrao', 'boleto_prebaixa'], queryFn: () => api<CfgPrebaixa>('/configuracoes/padrao/boleto_prebaixa'), staleTime: Infinity });
  if (carregando || !v) return <Carregando />;
  return (
    <div className="cartao form">
      <div className="secao">Boleto da pré-baixa (WhatsApp)</div>
      <p className="muted l4" style={{ margin: 0 }}>Para a consultora que lançou vendas no sistema: alguns dias antes do acerto, o sistema emite no Asaas o boleto do que ela deve (vendidas menos a comissão) e manda no WhatsApp. Pago, vira crédito no acerto: a equipe dá a baixa e já manda o novo pedido. Dá para disparar à mão no próprio pedido.</p>
      <label className="check l2"><input type="checkbox" checked={v.ativo} onChange={(e) => setV({ ...v, ativo: e.target.checked })} /> Disparar sozinho (de hora em hora, das 8h às 20h)</label>
      <Campo rotulo="Quantos dias antes do acerto" className="l2"><input type="number" min={1} max={30} value={v.diasAntes} onChange={(e) => setV({ ...v, diasAntes: Math.max(1, Math.min(30, Number(e.target.value) || 5)) })} /></Campo>
      <div className="campo" style={{ gridColumn: 'span 4' }}>
        <div className="flex entre" style={{ gap: 8, flexWrap: 'wrap' }}>
          <label htmlFor="msg-prebaixa"><b>Texto</b> <span className="muted" style={{ fontSize: 12 }}>· variáveis: {'{{primeiro_nome}} {{nome}} {{numero}} {{dias}} {{data_acerto}} {{pecas}} {{valor}} {{link}}'}</span></label>
          {padrao.data && v.texto !== padrao.data.texto && <button type="button" className="botao claro pequeno" onClick={() => setV({ ...v, texto: padrao.data!.texto })}>Voltar ao padrão</button>}
        </div>
        <TextoComVariaveis id="msg-prebaixa" linhas={8} maxLength={2000} value={v.texto} onChange={(t) => setV({ ...v, texto: t })} variaveis={[{ nome: 'primeiro_nome', rotulo: 'Primeiro nome' }, { nome: 'numero', rotulo: 'Nº do pedido' }, { nome: 'dias', rotulo: 'Dias até o acerto' }, { nome: 'data_acerto', rotulo: 'Data do acerto' }, { nome: 'pecas', rotulo: 'Peças vendidas lançadas' }, { nome: 'valor', rotulo: 'Valor a pagar' }, { nome: 'link', rotulo: 'Link do boleto' }]} style={{ resize: 'vertical', fontFamily: 'inherit' }} />
      </div>
      <Salvar s={salvar} valor={v} />
    </div>
  );
}

interface CfgMsgApp { ativo: boolean; canalId: string | null; texto: string }

/** WhatsApp para a consultora quando ela assina o contrato: como instalar o app. */
function MensagemApp() {
  const { v, setV, salvar, carregando } = useConfig<CfgMsgApp>('mensagem_app');
  const padrao = useQuery({ queryKey: ['config-padrao', 'mensagem_app'], queryFn: () => api<CfgMsgApp>('/configuracoes/padrao/mensagem_app'), staleTime: Infinity });
  const canais = useQuery({ queryKey: ['crm', 'canais'], queryFn: () => api<{ id: string; nome: string; tipo: string; ativo: boolean }[]>('/crm/canais') });
  if (carregando || !v) return <Carregando />;
  return (
    <div className="cartao form">
      <div className="secao">Mensagem do app ao assinar o contrato (WhatsApp)</div>
      <label className="check l2"><input type="checkbox" checked={v.ativo} onChange={(e) => setV({ ...v, ativo: e.target.checked })} /> Mandar quando a consultora assinar o contrato (uma vez por consultora)</label>
      <Campo rotulo="Número que manda" className="l2" ajuda="Em branco: o primeiro número por QR code ligado ao CRM.">
        <select value={v.canalId ?? ''} onChange={(e) => setV({ ...v, canalId: e.target.value || null })}>
          <option value="">Automático (primeiro número por QR code)</option>
          {canais.data?.filter((c) => c.ativo).map((c) => <option key={c.id} value={c.id}>{c.nome}{c.tipo === 'oficial' ? ' (oficial: só chega se a pessoa escreveu nas últimas 24 h)' : ''}</option>)}
        </select>
      </Campo>
      <div className="campo" style={{ gridColumn: 'span 4' }}>
        <div className="flex entre" style={{ gap: 8, flexWrap: 'wrap' }}>
          <label htmlFor="msg-app"><b>Texto</b> <span className="muted" style={{ fontSize: 12 }}>· variáveis: {'{{primeiro_nome}}'} {'{{nome}}'} {'{{link_android}}'} (baixar o app) {'{{link_portal}}'} (portal, para o iPhone) {'{{link_acesso}}'} (link de acesso direto; se faltar no texto, vai no fim)</span></label>
          {padrao.data && v.texto !== padrao.data.texto && <button type="button" className="botao claro pequeno" onClick={() => setV({ ...v, texto: padrao.data!.texto })}>Voltar ao padrão</button>}
        </div>
        <TextoComVariaveis id="msg-app" linhas={9} maxLength={2000} value={v.texto} onChange={(t) => setV({ ...v, texto: t })} variaveis={[{ nome: 'primeiro_nome', rotulo: 'Primeiro nome' }, { nome: 'nome', rotulo: 'Nome completo' }, { nome: 'link_android', rotulo: 'Link para baixar o app (Android)' }, { nome: 'link_portal', rotulo: 'Endereço do portal (iPhone)' }, { nome: 'link_acesso', rotulo: 'Link de acesso direto (7 dias)' }]} style={{ resize: 'vertical', fontFamily: 'inherit' }} />
      </div>
      <Salvar s={salvar} valor={v} />
    </div>
  );
}

interface CfgMsgAgenda { canalId: string | null; marcado: string; remarcado: string; cancelado: string; lembrete_dia: string; lembrete_hora: string }
const MSGS_AGENDA: [keyof Omit<CfgMsgAgenda, 'canalId'>, string, string][] = [
  ['marcado', 'Ao marcar', 'Sai assim que o compromisso é marcado (com "Avisar pelo WhatsApp" ligado).'],
  ['remarcado', 'Ao remarcar', 'Quando a data ou a hora mudam.'],
  ['cancelado', 'Ao cancelar', 'Quando o compromisso é cancelado.'],
  ['lembrete_dia', 'Na véspera', 'No dia anterior ao compromisso.'],
  ['lembrete_hora', 'Pouco antes', 'Perto do horário.'],
];
const VARS_AGENDA = ['primeiro_nome', 'nome', 'titulo', 'dia', 'hora', 'onde', 'link', 'local', 'portal'];
const EXEMPLO_AGENDA: Record<string, string> = { primeiro_nome: 'Patrícia', nome: 'Patrícia Moura', titulo: 'Entrevista de candidata', dia: 'quinta-feira, 26/11', hora: '10:00', onde: 'Link da chamada: https://meet.google.com/abc-defg-hij', link: 'https://meet.google.com/abc-defg-hij', local: '', portal: 'Confirme no portal: https://aritana.wideic.com/portal' };
const previaAgenda = (t: string) => t.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => EXEMPLO_AGENDA[k] ?? '').split('\n').filter((l) => l.trim()).join('\n');

/** Mensagens de WhatsApp da Agenda: texto de cada aviso e o número que manda. */
function MensagensAgenda() {
  const { v, setV, salvar, carregando } = useConfig<CfgMsgAgenda>('mensagens_agenda');
  const padrao = useQuery({ queryKey: ['config-padrao', 'mensagens_agenda'], queryFn: () => api<CfgMsgAgenda>('/configuracoes/padrao/mensagens_agenda'), staleTime: Infinity });
  const canais = useQuery({ queryKey: ['crm', 'canais'], queryFn: () => api<{ id: string; nome: string; tipo: string; ativo: boolean }[]>('/crm/canais') });
  const [aberta, setAberta] = useState<string | null>(null);
  if (carregando || !v) return <Carregando />;
  return (
    <div className="cartao form">
      <div className="secao">Mensagens da Agenda (WhatsApp)</div>
      <Campo rotulo="Número que manda os avisos da Agenda" className="l2" ajuda="Em branco: o primeiro número por QR code ligado ao CRM.">
        <select value={v.canalId ?? ''} onChange={(e) => setV({ ...v, canalId: e.target.value || null })}>
          <option value="">Automático (primeiro número por QR code)</option>
          {canais.data?.filter((c) => c.ativo).map((c) => <option key={c.id} value={c.id}>{c.nome}{c.tipo === 'oficial' ? ' (oficial: só chega se a pessoa escreveu nas últimas 24 h)' : ''}</option>)}
        </select>
      </Campo>
      <p className="muted" style={{ gridColumn: 'span 4', margin: 0 }}>
        Variáveis (clique para copiar): {VARS_AGENDA.map((x) => <button key={x} type="button" className="tag" style={{ marginRight: 4, cursor: 'pointer', border: 0 }} onClick={() => void navigator.clipboard?.writeText(`{{${x}}}`).catch(() => undefined)}>{`{{${x}}}`}</button>)}
        <br />{'{{onde}}'} vira "Link da chamada: …" no online ou "Local: …" no presencial. {'{{portal}}'} só aparece para consultora. Linha que ficar vazia some sozinha. Use *asteriscos* para negrito no WhatsApp.
      </p>
      {MSGS_AGENDA.map(([k, rotulo, ajuda]) => (
        <div key={k} className="campo" style={{ gridColumn: 'span 4' }}>
          <div className="flex entre" style={{ gap: 8, flexWrap: 'wrap' }}>
            <label htmlFor={`msg-agenda-${k}`}><b>{rotulo}</b> <span className="muted" style={{ fontSize: 12 }}>· {ajuda}</span></label>
            <span className="flex" style={{ gap: 6 }}>
              <button type="button" className="botao claro pequeno" onClick={() => setAberta(aberta === k ? null : k)}>{aberta === k ? 'Esconder prévia' : 'Ver prévia'}</button>
              {padrao.data && v[k] !== padrao.data[k] && <button type="button" className="botao claro pequeno" onClick={() => setV({ ...v, [k]: padrao.data![k] })}>Voltar ao padrão</button>}
            </span>
          </div>
          <TextoComVariaveis id={`msg-agenda-${k}`} linhas={4} maxLength={1500} value={v[k]} onChange={(t) => setV({ ...v, [k]: t })} variaveis={VARS_AGENDA} style={{ resize: 'vertical', fontFamily: 'inherit' }} />
          {aberta === k && <div className="aviso" style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}><b>Exemplo:</b>{'\n'}{previaAgenda(v[k])}</div>}
        </div>
      ))}
      <Salvar s={salvar} valor={v} />
    </div>
  );
}

interface CfgAvisos { ativo: boolean; hora: number; emailsEquipe: string[]; diasAntesMaleta: number; diasAntesTitulo: number }

function Avisos() {
  const { v, setV, salvar, carregando } = useConfig<CfgAvisos>('avisos');
  const [emails, setEmails] = useState('');
  const previa = useQuery({ queryKey: ['avisos-previa'], queryFn: () => api<{ chave: string; para: string; assunto: string }[]>('/avisos/previa') });
  const hist = useQuery({ queryKey: ['avisos-historico'], queryFn: () => api<any[]>('/avisos/historico') });
  const qc = useQueryClient();
  const executar = useMutation({ mutationFn: () => api<{ enviados: number; jaEnviados: number; falhas: number }>('/avisos/executar', { corpo: {} }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['avisos-historico'] }); } });
  useEffect(() => { if (v) setEmails(v.emailsEquipe.join(', ')); }, [v?.emailsEquipe.join()]);
  if (carregando || !v) return <Carregando />;
  const enviados = new Set((hist.data ?? []).map((h) => h.chave));
  const pendentes = (previa.data ?? []).filter((p) => !enviados.has(p.chave));
  const valor = { ...v, emailsEquipe: emails.split(/[,;\s]+/).map((e) => e.trim()).filter(Boolean) };
  return (
    <div className="cartao form">
      <div className="secao">Avisos automáticos por e-mail</div>
      <label className="check l2"><input type="checkbox" checked={v.ativo} onChange={(e) => setV({ ...v, ativo: e.target.checked })} /> Enviar avisos todos os dias</label>
      <Campo rotulo="A partir de que hora" ajuda="Horário de Brasília"><select value={v.hora} onChange={(e) => setV({ ...v, hora: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}h</option>)}</select></Campo>
      <div />
      <Campo rotulo="Lembrar o acerto da maleta" ajuda="Dias antes da data limite"><input type="number" min={0} max={15} value={v.diasAntesMaleta} onChange={(e) => setV({ ...v, diasAntesMaleta: Number(e.target.value) })} /></Campo>
      <Campo rotulo="Lembrar a parcela" ajuda="Dias antes do vencimento"><input type="number" min={0} max={15} value={v.diasAntesTitulo} onChange={(e) => setV({ ...v, diasAntesTitulo: Number(e.target.value) })} /></Campo>
      <Campo rotulo="E-mails da equipe para o resumo do dia" className="l2" ajuda="Separe por vírgula. Em branco, não envia resumo."><input value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="gerencia@aritana..., financeiro@aritana..." /></Campo>
      <p className="muted" style={{ gridColumn: 'span 4', margin: 0 }}>
        A representante recebe o lembrete do acerto e, se atrasar, um aviso de atraso. Cliente e representante recebem o lembrete das parcelas, com o link do boleto ou o Pix quando houver. Cada aviso sai uma vez só. Sem e-mail cadastrado, a pessoa não recebe.
      </p>
      <Salvar s={salvar} valor={valor} />
      <div className="secao">Hoje</div>
      <div style={{ gridColumn: 'span 4' }} className="coluna">
        {previa.error ? <Erro erro={previa.error} /> : (
          <div className="muted">{pendentes.length ? `${pendentes.length} aviso(s) ainda não enviado(s) hoje:` : 'Nenhum aviso pendente agora.'}</div>
        )}
        {pendentes.length > 0 && <ul style={{ margin: 0 }}>{pendentes.slice(0, 15).map((p) => <li key={p.chave}><b>{p.para}</b> · {p.assunto}</li>)}</ul>}
        {executar.error ? <Erro erro={executar.error} /> : null}
        {executar.data && <div className="aviso ok">{executar.data.enviados} enviado(s){executar.data.falhas ? `, ${executar.data.falhas} falha(s): confira o e-mail em Integrações` : ''}.</div>}
        <div><button className="botao claro" disabled={!pode('configuracoes', 'editar') || executar.isPending || !pendentes.length} onClick={() => executar.mutate()}>Enviar agora</button></div>
        {!!hist.data?.length && (
          <details>
            <summary className="muted" style={{ cursor: 'pointer' }}>Últimos enviados</summary>
            <table className="tabela" style={{ marginTop: 8 }}>
              <tbody>{hist.data.slice(0, 50).map((h) => <tr key={h.chave}><td style={{ whiteSpace: 'nowrap' }}>{dataHora(h.criadoEm)}</td><td>{h.para}</td><td>{h.assunto}</td></tr>)}</tbody>
            </table>
          </details>
        )}
      </div>
    </div>
  );
}

interface CfgImpressao { etiquetaLarguraMm: number; etiquetaAlturaMm: number; etiquetaColunas: number; etiquetaMostrarPreco: boolean; etiquetaMostrarRef: boolean; etiquetaTexto: string; rodapePedido: string }

function Impressao() {
  const { v, setV, salvar, carregando } = useConfig<CfgImpressao>('impressao');
  if (carregando || !v) return <Carregando />;
  return (
    <>
    <div className="cartao form">
      <div className="secao">Etiquetas e impressos</div>
      <Campo rotulo="Nome da empresa na etiqueta" ajuda={'No Jueri sai "Aritana Semijoias"'}><input maxLength={30} value={v.etiquetaTexto} onChange={(e) => setV({ ...v, etiquetaTexto: e.target.value })} /></Campo>
      <label className="check"><input type="checkbox" checked={v.etiquetaMostrarPreco} onChange={(e) => setV({ ...v, etiquetaMostrarPreco: e.target.checked })} /> Mostrar o preço</label>
      <label className="check"><input type="checkbox" checked={v.etiquetaMostrarRef} onChange={(e) => setV({ ...v, etiquetaMostrarRef: e.target.checked })} /> Mostrar a referência</label>
      <Campo rotulo="Rodapé do pedido da maleta e do recibo" className="l2"><input maxLength={500} value={v.rodapePedido} onChange={(e) => setV({ ...v, rodapePedido: e.target.value })} placeholder="Ex.: trocas em até 7 dias com a etiqueta" /></Campo>
      <Salvar s={salvar} valor={v} />
    </div>
    <EtiquetasPorCategoria />
    </>
  );
}

/** Modelo de etiqueta de cada categoria, como no Jueri (Produto › Categoria › Etiqueta Customizada). */
function EtiquetasPorCategoria() {
  const { v, setV, salvar, carregando } = useConfig<CfgEtiquetas>('etiquetas');
  const cats = useQuery({ queryKey: ['categorias'], queryFn: () => api<{ id: string; paiId: string | null; caminho: string }[]>('/produtos/categorias') });
  if (carregando || !v || cats.isLoading) return <Carregando />;
  const lista = cats.data ?? [];
  const efetivo = (c: { id: string; paiId: string | null; caminho: string }) => v.porCategoria[c.id] || (c.paiId && v.porCategoria[c.paiId]) || modeloSugerido(c.caminho, v.modeloPadrao);
  const ajuste = (id: string) => v.ajustes[id] ?? { esqMm: 0, topoMm: 0 };
  const mudarAjuste = (id: string, k: 'esqMm' | 'topoMm', n: number) => setV({ ...v, ajustes: { ...v.ajustes, [id]: { ...ajuste(id), [k]: n } } });
  return (
    <div className="cartao" style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="secao">Etiqueta de cada categoria</div>
      <p className="muted" style={{ marginTop: 0 }}>Os modelos são os mesmos do Jueri. Na impressão, cada peça sai no modelo da categoria dela. Sem escolha, a subcategoria segue a categoria principal.</p>
      <Campo rotulo="Modelo para categorias sem escolha"><select style={{ maxWidth: 360 }} value={v.modeloPadrao} onChange={(e) => setV({ ...v, modeloPadrao: e.target.value })}>{MODELOS.map((m) => <option key={m.id} value={m.id}>{m.nome}</option>)}</select></Campo>
      <div style={{ overflowX: 'auto' }}>
        <table className="tabela">
          <thead><tr><th>Categoria</th><th>Etiqueta</th></tr></thead>
          <tbody>
            {lista.map((c) => (
              <tr key={c.id}>
                <td>{c.caminho}</td>
                <td>
                  <select value={v.porCategoria[c.id] ?? ''} onChange={(e) => { const p = { ...v.porCategoria }; if (e.target.value) p[c.id] = e.target.value; else delete p[c.id]; setV({ ...v, porCategoria: p }); }}>
                    <option value="">Automático ({MODELOS.find((m) => m.id === efetivo({ ...c, id: '' }))?.nome ?? ''})</option>
                    {MODELOS.map((m) => <option key={m.id} value={m.id}>{m.nome}</option>)}
                  </select>
                </td>
              </tr>
            ))}
            {!lista.length && <tr><td colSpan={2} className="vazio">Nenhuma categoria cadastrada.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="secao" style={{ marginTop: 8 }}>Acertar a posição na impressora</div>
      <p className="muted" style={{ marginTop: 0 }}>O jeito mais fácil é na própria tela de impressão das etiquetas: marque "Contorno de teste", imprima e use as setas até o quadro cair certinho, depois "Guardar posição". Aqui dá para digitar o deslocamento direto (em mm; negativo volta para a esquerda ou para cima).</p>
      {MODELOS.map((m) => (
        <div key={m.id} className="flex" style={{ gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div style={{ minWidth: 220 }}><b>{m.nome}</b><div className="muted" style={{ fontSize: 12 }}>{m.descricao}</div></div>
          <Campo rotulo="Para a direita (mm)"><input type="number" step={0.5} min={-20} max={40} value={ajuste(m.id).esqMm} onChange={(e) => mudarAjuste(m.id, 'esqMm', Number(e.target.value))} /></Campo>
          <Campo rotulo="Para baixo (mm)"><input type="number" step={0.5} min={-10} max={10} value={ajuste(m.id).topoMm} onChange={(e) => mudarAjuste(m.id, 'topoMm', Number(e.target.value))} /></Campo>
        </div>
      ))}
      <Salvar s={salvar} valor={v} />
    </div>
  );
}

function OutrasRegras() {
  const g = useConfig<{ prazoDias: number }>('regras_garantia');
  const c = useConfig<{ lojaPadraoPb: number; redeLiderPb: number; diaPagamento: number }>('regras_comissao');
  const [txt, setTxt] = useState({ loja: '', rede: '' });
  useEffect(() => { if (c.v) setTxt({ loja: pctTexto(c.v.lojaPadraoPb), rede: pctTexto(c.v.redeLiderPb) }); }, [c.v?.lojaPadraoPb, c.v?.redeLiderPb]);
  if (!g.v || !c.v) return <Carregando />;
  return (
    <>
      <div className="cartao form">
        <div className="secao">Garantia</div>
        <Campo rotulo="Prazo da garantia (dias)" ajuda="O Código de Defesa do Consumidor dá no mínimo 90 dias para produto durável"><input type="number" min={0} value={g.v.prazoDias} onChange={(e) => g.setV({ prazoDias: Number(e.target.value) })} /></Campo>
        <Salvar s={g.salvar} valor={g.v} />
      </div>
      <div className="cartao form">
        <div className="secao">Comissões</div>
        <Campo rotulo="Vendedora da loja e eventos (%)" ajuda="Padrão; dá para mudar por pessoa em Comissões"><input inputMode="decimal" value={txt.loja} onChange={(e) => setTxt({ ...txt, loja: e.target.value })} /></Campo>
        <Campo rotulo="Líder sobre a rede (%)" ajuda="Sobre o vendido pelas representantes dela. 0 = desligado"><input inputMode="decimal" value={txt.rede} onChange={(e) => setTxt({ ...txt, rede: e.target.value })} /></Campo>
        <Campo rotulo="Dia do pagamento" ajuda="No mês seguinte"><input type="number" min={1} max={28} value={c.v.diaPagamento} onChange={(e) => c.setV({ ...c.v!, diaPagamento: Number(e.target.value) })} /></Campo>
        <Salvar s={c.salvar} valor={{ ...c.v, lojaPadraoPb: pbDe(txt.loja), redeLiderPb: pbDe(txt.rede) }} />
      </div>
    </>
  );
}


interface CfgParticipantes { participantes: { nome: string; email: string }[]; tipos: string[]; incluirResponsavel: boolean; enviarConvite: boolean }
const TIPOS_REUNIAO: [string, string][] = [['entrevista', 'Entrevista de candidata'], ['reuniao', 'Reunião'], ['acerto_video', 'Acerto por vídeo'], ['fechamento', 'Fechamento'], ['retirada', 'Retirada de maleta'], ['outro', 'Outro']];

/** E-mails da equipe convidados no Google Meet das reuniões: entram direto, sem "pedir para participar". */
function ParticipantesReunioes() {
  const { v, setV, salvar, carregando } = useConfig<CfgParticipantes>('participantes_reunioes');
  const reaplicar = useMutation({ mutationFn: () => api<{ atualizados: number; erros: number }>('/agenda/google/reaplicar-convidados', { corpo: {} }) });
  if (carregando || !v) return <Carregando />;
  const mudar = (i: number, n: Partial<{ nome: string; email: string }>) => setV({ ...v, participantes: v.participantes.map((p, j) => (j === i ? { ...p, ...n } : p)) });
  return (
    <div className="cartao form">
      <div className="secao">Participantes das reuniões (Google Meet)</div>
      <p className="muted l4" style={{ marginTop: 0 }}>
        Quem estiver aqui entra como convidado no evento do Google e entra direto na chamada, sem pedir autorização. A pessoa precisa entrar no Meet logada com uma conta Google <b>deste mesmo e-mail</b> (Gmail, e-mail da empresa no Google, ou uma conta Google criada com o e-mail atual dela). Saiu alguém da equipe? Tire daqui e clique em "Atualizar as reuniões já marcadas".
      </p>
      <div className="l4 coluna" style={{ gap: 6 }}>
        {v.participantes.map((p, i) => (
          <div key={i} className="flex" style={{ gap: 6, flexWrap: 'wrap' }}>
            <input placeholder="Nome (ex.: Emily)" value={p.nome} onChange={(e) => mudar(i, { nome: e.target.value })} style={{ width: 180 }} />
            <input type="email" placeholder="email@gmail.com" value={p.email} onChange={(e) => mudar(i, { email: e.target.value })} style={{ minWidth: 240, flex: 1 }} />
            <button className="botao claro pequeno" onClick={() => setV({ ...v, participantes: v.participantes.filter((_, j) => j !== i) })}>Remover</button>
          </div>
        ))}
        <div><button className="botao claro pequeno" onClick={() => setV({ ...v, participantes: [...v.participantes, { nome: '', email: '' }] })}>+ Adicionar participante</button></div>
      </div>
      <div className="l4">
        <div className="muted" style={{ fontSize: 13, margin: '8px 0 4px' }}>Em quais compromissos online eles entram:</div>
        <div className="flex" style={{ gap: 12, flexWrap: 'wrap' }}>
          {TIPOS_REUNIAO.map(([k, nome]) => (
            <label key={k} className="check"><input type="checkbox" checked={v.tipos.includes(k)} onChange={(e) => setV({ ...v, tipos: e.target.checked ? [...v.tipos, k] : v.tipos.filter((x) => x !== k) })} /> {nome}</label>
          ))}
        </div>
      </div>
      <label className="check l4"><input type="checkbox" checked={v.incluirResponsavel} onChange={(e) => setV({ ...v, incluirResponsavel: e.target.checked })} /> Convidar também o responsável pelo compromisso (pelo e-mail de login dele no sistema)</label>
      <label className="check l4"><input type="checkbox" checked={v.enviarConvite} onChange={(e) => setV({ ...v, enviarConvite: e.target.checked })} /> Mandar o convite do Google por e-mail (aparece na agenda de cada um e avisa quando remarcar ou cancelar)</label>
      <Salvar s={salvar} valor={{ ...v, participantes: v.participantes.filter((p) => p.email.trim()) }} />
      <div className="l4 flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button className="botao claro" disabled={!pode('configuracoes', 'editar') || reaplicar.isPending} onClick={() => reaplicar.mutate()}>{reaplicar.isPending ? 'Atualizando…' : 'Atualizar as reuniões já marcadas'}</button>
        {reaplicar.data && <span className="muted" style={{ fontSize: 13 }}>{reaplicar.data.atualizados} reunião(ões) atualizada(s) no Google{reaplicar.data.erros ? `, ${reaplicar.data.erros} com erro` : ''}.</span>}
        {reaplicar.error && <Erro erro={reaplicar.error} />}
        <span className="muted" style={{ fontSize: 12 }}>Salve antes. Vale para as que ainda vão acontecer.</span>
      </div>
    </div>
  );
}

interface DocPedido { chave: string; nome: string; dica: string; obrigatorio: boolean }
interface CfgHabilitacao {
  ativo: boolean;
  comercial: string[];
  juridico: string[];
  gestao?: string[];
  documentos: DocPedido[];
  referencias: number;
  lembrete: { ativo: boolean; intervaloDias: number; maximo: number; inicio: string; fim: string; dias: number[] };
  mensagemPendencias: string;
  mensagemRecusa: string;
  avisarAprovacao: boolean;
  contratoAutomatico?: boolean;
  mensagemAprovada: string;
}
const DIAS_SEMANA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const chaveDe = (nome: string) => nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'documento';

/** Recrutamento: aprovação comercial, documentos, referências, contrato e aprovação final. */
function HabilitacaoCfg() {
  const { v, setV, salvar, carregando } = useConfig<CfgHabilitacao>('habilitacao');
  const usuarios = useQuery({ queryKey: ['usuarios'], queryFn: () => api<{ id: string; nome: string; ativo: boolean }[]>('/usuarios') });
  if (carregando || !v) return <Carregando />;
  const ativos = (usuarios.data ?? []).filter((u) => u.ativo);
  const escolher = (campo: 'comercial' | 'juridico' | 'gestao', id: string, sim: boolean) => setV({ ...v, [campo]: sim ? [...(v[campo] ?? []), id] : (v[campo] ?? []).filter((x) => x !== id) });
  const mudarDoc = (i: number, n: Partial<DocPedido>) => setV({ ...v, documentos: v.documentos.map((d, j) => (j === i ? { ...d, ...n } : d)) });
  const lem = v.lembrete;
  return (
    <div className="cartao form">
      <div className="secao">Recrutamento: documentos e aprovações</div>
      <p className="muted l4" style={{ marginTop: 0 }}>
        Depois da entrevista: <b>aprovação comercial</b> → <b>documentos e referências</b> (a candidata manda pelo link, com lembretes no WhatsApp) → <b>contrato</b> (sai sozinho quando o jurídico aprova tudo) → <b>aprovação final</b> do jurídico, que libera o primeiro pedido. O card não pula etapas.
      </p>
      <label className="check l4"><input type="checkbox" checked={v.ativo} onChange={(e) => setV({ ...v, ativo: e.target.checked })} /> Ligado (desligado, a aprovação cria a revendedora ativa direto, como antes)</label>
      {(['comercial', 'juridico', 'gestao'] as const).map((campo) => (
        <div key={campo} className="l2">
          <div className="muted" style={{ fontSize: 13, marginBottom: 4 }}>{campo === 'comercial' ? 'Comercial (faz a aprovação comercial)' : campo === 'juridico' ? 'Jurídico (confere documentos e dá a aprovação final)' : 'Diretoria/gerência (autoriza mover o card mesmo faltando dados)'}</div>
          <div className="coluna" style={{ gap: 2 }}>
            {ativos.map((u) => <label key={u.id} className="check"><input type="checkbox" checked={(v[campo] ?? []).includes(u.id)} onChange={(e) => escolher(campo, u.id, e.target.checked)} /> {u.nome}</label>)}
          </div>
          {!(v[campo] ?? []).length && <div className="muted" style={{ fontSize: 12 }}>{campo === 'gestao' ? 'Ninguém marcado: só quem tem acesso total pode autorizar.' : 'Ninguém marcado: qualquer pessoa com acesso à Rede pode.'}</div>}
        </div>
      ))}
      <div className="l4">
        <div className="muted" style={{ fontSize: 13, margin: '8px 0 4px' }}>Documentos pedidos (cada arquivo é salvo com o nome do documento e da candidata):</div>
        <div className="coluna" style={{ gap: 6 }}>
          {v.documentos.map((d, i) => (
            <div key={i} className="flex" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <input placeholder="Nome (ex.: RG)" value={d.nome} onChange={(e) => mudarDoc(i, { nome: e.target.value })} style={{ width: 200 }} />
              <input placeholder="Dica para a candidata" value={d.dica} onChange={(e) => mudarDoc(i, { dica: e.target.value })} style={{ flex: 1, minWidth: 220 }} />
              <label className="check"><input type="checkbox" checked={d.obrigatorio} onChange={(e) => mudarDoc(i, { obrigatorio: e.target.checked })} /> Obrigatório</label>
              <button className="botao claro pequeno" onClick={() => setV({ ...v, documentos: v.documentos.filter((_, j) => j !== i) })}>Remover</button>
            </div>
          ))}
          <div><button className="botao claro pequeno" onClick={() => setV({ ...v, documentos: [...v.documentos, { chave: '', nome: '', dica: '', obrigatorio: true }] })}>+ Documento</button></div>
        </div>
      </div>
      <Campo rotulo="Contatos de referência exigidos" className="l2"><input type="number" min={0} max={5} value={v.referencias} onChange={(e) => setV({ ...v, referencias: Math.max(0, Math.min(5, Number(e.target.value) || 0)) })} /></Campo>
      <div className="l4">
        <label className="check"><input type="checkbox" checked={lem.ativo} onChange={(e) => setV({ ...v, lembrete: { ...lem, ativo: e.target.checked } })} /> Lembrar a candidata no WhatsApp do que falta</label>
        <div className="flex" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }}>
          <span>a cada</span><input type="number" min={1} max={30} value={lem.intervaloDias} onChange={(e) => setV({ ...v, lembrete: { ...lem, intervaloDias: Math.max(1, Math.min(30, Number(e.target.value) || 1)) } })} style={{ width: 70 }} /><span>dia(s), até</span>
          <input type="number" min={1} max={30} value={lem.maximo} onChange={(e) => setV({ ...v, lembrete: { ...lem, maximo: Math.max(1, Math.min(30, Number(e.target.value) || 1)) } })} style={{ width: 70 }} /><span>lembretes, das</span>
          <input type="time" value={lem.inicio} onChange={(e) => setV({ ...v, lembrete: { ...lem, inicio: e.target.value } })} /><span>às</span>
          <input type="time" value={lem.fim} onChange={(e) => setV({ ...v, lembrete: { ...lem, fim: e.target.value } })} />
        </div>
        <div className="flex" style={{ gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
          {DIAS_SEMANA.map((n, d) => <label key={d} className="check"><input type="checkbox" checked={lem.dias.includes(d)} onChange={(e) => setV({ ...v, lembrete: { ...lem, dias: e.target.checked ? [...lem.dias, d].sort() : lem.dias.filter((x) => x !== d) } })} /> {n}</label>)}
        </div>
      </div>
      <Campo rotulo="Mensagem do que falta ({{primeiro_nome}}, {{pendencias}}, {{link}})" className="l4"><textarea rows={5} value={v.mensagemPendencias} onChange={(e) => setV({ ...v, mensagemPendencias: e.target.value })} /></Campo>
      <Campo rotulo="Mensagem de documento recusado ({{documento}}, {{motivo}}, {{link}})" className="l4"><textarea rows={3} value={v.mensagemRecusa} onChange={(e) => setV({ ...v, mensagemRecusa: e.target.value })} /></Campo>
      <label className="check l4"><input type="checkbox" checked={v.contratoAutomatico !== false} onChange={(e) => setV({ ...v, contratoAutomatico: e.target.checked })} /> Gerar e enviar o contrato sozinho quando a documentação ficar completa (desmarcado: a equipe move o card para a etapa do contrato, gera os links do contrato e do pedido e manda ela mesma; o card avança quando os dois forem assinados)</label>
      <label className="check l4"><input type="checkbox" checked={v.avisarAprovacao} onChange={(e) => setV({ ...v, avisarAprovacao: e.target.checked })} /> Avisar a candidata na aprovação final</label>
      {v.avisarAprovacao && <Campo rotulo="Mensagem da aprovação ({{primeiro_nome}})" className="l4"><textarea rows={3} value={v.mensagemAprovada} onChange={(e) => setV({ ...v, mensagemAprovada: e.target.value })} /></Campo>}
      <Salvar s={salvar} valor={{ ...v, documentos: v.documentos.filter((d) => d.nome.trim()).map((d) => ({ ...d, chave: d.chave || chaveDe(d.nome) })) }} />
    </div>
  );
}

/** Número de WhatsApp que manda tudo o que é do financeiro para a cliente. */
function WhatsappFinanceiro() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['config', 'whatsapp_envios'], queryFn: () => api<{ financeiroCanalId: string }>('/configuracoes/chave/whatsapp_envios') });
  const canais = usarCanais();
  const [v, setV] = useState<string | null>(null);
  useEffect(() => { if (q.data) setV(q.data.financeiroCanalId ?? ''); }, [q.data]);
  const salvar = useMutation({ mutationFn: () => api('/configuracoes/chave/whatsapp_envios', { metodo: 'PUT', corpo: { financeiroCanalId: v ?? '' } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['config', 'whatsapp_envios'] }) });
  if (v === null) return <Carregando />;
  const ativos = (canais.data ?? []).filter((c: any) => c.ativo !== false && !c.excluidoEm && c.tipo !== 'instagram');
  return (
    <div className="cartao form">
      <div className="secao">WhatsApp do financeiro</div>
      <p className="muted l4" style={{ margin: 0 }}>Tudo o que o financeiro manda para a cliente sai por este número: comprovante de pagamento, boleto e Pix (inclusive o da pré-baixa), resumo do acerto e o botão WhatsApp da cobrança. Os outros avisos (maleta montada, contrato, agenda) continuam saindo pelo número padrão. A trilha de cobrança automática usa o número escolhido em Cobrança › Configurações.</p>
      <Campo rotulo="Número do financeiro" className="l2">
        <select value={v} onChange={(e) => setV(e.target.value)}>
          <option value="">Padrão (o primeiro número ativo)</option>
          {ativos.map((c: any) => <option key={c.id} value={c.id}>{c.nome}{c.numero ? ` · ${c.numero}` : ''}{c.tipo === 'oficial' ? ' (oficial: só modelo aprovado fora das 24h)' : ''}</option>)}
        </select>
      </Campo>
      {salvar.error && <div className="l4"><Erro erro={salvar.error} /></div>}
      <div className="l4 flex"><button className="botao" disabled={!pode('configuracoes', 'editar') || salvar.isPending} onClick={() => salvar.mutate()}>Salvar</button>{salvar.isSuccess && <span className="muted">Salvo.</span>}</div>
    </div>
  );
}
