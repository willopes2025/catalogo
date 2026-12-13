import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, pode } from '../api';
import { centavosParaTexto, paraCentavos } from '../formato';
import { Abas, Campo, Carregando, Erro, Topo } from '../componentes/ui';
import { ConfiguracoesFreelancers } from './ConfiguracoesFreelancers';
import { AppConsultora } from './AppConsultora';
import { Usuarios, Grupos, Modelos, Integracoes, Empresas } from './ConfiguracoesOutras';
import { Importacao } from './Importacao';
import { AvisosERegras } from './ConfiguracoesAvisos';
import { Link, useSearchParams } from 'react-router-dom';
import { Implantacao } from './Implantacao';

type Regras = Record<string, number | boolean>;

/** Campos em pontos-base aparecem como % na tela. */
const PCT = ['comissaoAvistaPb', 'comissaoPrazoPb', 'multaAtrasoPb', 'jurosMesPb', 'aumentoLimitePb', 'metaMinimaVendidaPb'];
const DIN = ['limiteInicial', 'limiteMaximo'];

const CAMPOS: [string, string, string][] = [
  ['prazoAcertoDias', 'Prazo do acerto (dias)', 'Contado a partir da retirada'],
  ['comissaoAvistaPb', 'Comissão à vista (%)', 'Quando o acerto é pago à vista'],
  ['comissaoPrazoPb', 'Comissão a prazo (%)', 'Boleto ou cartão. Igual à vista = comissão fixa'],
  ['parcelasMaximas', 'Parcelas máximas', 'No acerto a prazo'],
  ['multaAtrasoPb', 'Multa por atraso (%)', 'Cobrada uma vez. 0 = sem multa'],
  ['jurosMesPb', 'Juros por mês (%)', 'Proporcional aos dias. 0 = sem juros'],
  ['carenciaDias', 'Carência (dias)', 'Tolerância antes da multa'],
  ['diasParaBloquear', 'Dias de atraso para bloquear', 'Impede nova maleta. 0 = nunca bloqueia, só avisa'],
  ['limiteInicial', 'Limite da 1ª maleta (R$)', ''],
  ['limiteMaximo', 'Limite máximo (R$)', ''],
  ['aumentoLimitePb', 'Aumento após acerto bom (%)', 'Em dia e com a meta batida'],
  ['metaMinimaVendidaPb', 'Meta mínima vendida (%)', 'Do valor da maleta'],
  ['maletasSimultaneas', 'Maletas abertas ao mesmo tempo', 'Por representante'],
];

type Aba = 'freelancers' | 'implantacao' | 'regras' | 'avisos' | 'empresas' | 'usuarios' | 'grupos' | 'modelos' | 'consultora' | 'integracoes' | 'importacao';

export function Configuracoes() {
  const [params, setParams] = useSearchParams();
  const aba = (params.get('aba') as Aba) || 'regras';
  const setAba = (a: Aba) => setParams(a === 'regras' ? {} : { aba: a }, { replace: true });
  return (
    <>
      <Topo eb="Configurações" titulo={{ implantacao: 'Implantação', regras: 'Regras do consignado', avisos: 'Avisos, etiquetas e outras regras', empresas: 'Empresas', usuarios: 'Usuários', freelancers: 'Freelancers', grupos: 'Grupos e permissões', modelos: 'Modelos de documento', consultora: 'App da consultora', integracoes: 'Integrações', importacao: 'Importar planilhas' }[aba]} acoes={<Link to="/auditoria" className="botao claro">Auditoria</Link>} />
      <Abas ativa={aba} mudar={setAba} abas={[['implantacao', 'Implantação'], ['regras', 'Regras do consignado'], ['avisos', 'Avisos e regras'], ['empresas', 'Empresas'], ['usuarios', 'Usuários'], ['freelancers', 'Freelancers'], ['grupos', 'Grupos e permissões'], ['modelos', 'Modelos de documento'], ['consultora', 'App da consultora'], ['integracoes', 'Integrações'], ['importacao', 'Importar planilhas']]} />
      {aba === 'implantacao' && <Implantacao />}
      {aba === 'regras' && <Regras />}
      {aba === 'avisos' && <AvisosERegras />}
      {aba === 'empresas' && <Empresas />}
      {aba === 'usuarios' && <Usuarios />}
      {aba === 'freelancers' && <ConfiguracoesFreelancers />}
      {aba === 'grupos' && <Grupos />}
      {aba === 'modelos' && <Modelos />}
      {aba === 'consultora' && <AppConsultora />}
      {aba === 'integracoes' && <Integracoes />}
      {aba === 'importacao' && <Importacao />}
    </>
  );
}

function Regras() {
  const q = useQuery({ queryKey: ['regras'], queryFn: () => api<Regras>('/configuracoes/regras-consignado') });
  const [t, setT] = useState<Record<string, string>>({});
  const [perdida, setPerdida] = useState(true);
  // Faixas de comissão pelo valor vendido na maleta: [até R$, %]; a última linha sem "até" = sem teto.
  const [faixas, setFaixas] = useState<{ ate: string; pct: string }[]>([]);
  useEffect(() => {
    if (!q.data) return;
    setFaixas(((q.data.faixasComissao as unknown as { ateCentavos: number | null; pb: number }[]) ?? []).map((f) => ({ ate: f.ateCentavos == null ? '' : centavosParaTexto(f.ateCentavos), pct: String(f.pb / 100).replace('.', ',') })));
    setT(Object.fromEntries(CAMPOS.map(([k]) => [k, PCT.includes(k) ? String((q.data![k] as number) / 100).replace('.', ',') : DIN.includes(k) ? centavosParaTexto(q.data![k] as number) : String(q.data![k])])));
    setPerdida(!!q.data.perdidaPeloCusto);
  }, [q.data]);
  const salvar = useMutation({
    mutationFn: () => {
      const corpo: Regras = { perdidaPeloCusto: perdida };
      (corpo as Record<string, unknown>).faixasComissao = faixas.filter((f) => f.pct.trim()).map((f) => ({ ateCentavos: f.ate.trim() ? paraCentavos(f.ate) : null, pb: Math.round(Number(f.pct.replace(',', '.')) * 100) }));
      for (const [k] of CAMPOS) corpo[k] = PCT.includes(k) ? Math.round(Number(t[k].replace(',', '.')) * 100) : DIN.includes(k) ? paraCentavos(t[k]) : Number(t[k]);
      return api('/configuracoes/regras-consignado', { metodo: 'PUT', corpo });
    },
  });
  if (q.isLoading) return <Carregando />;
  const editavel = pode('configuracoes', 'editar');
  return (
    <>
      <div className="flex entre" style={{ marginBottom: 12 }}>
        <p className="muted">Mudanças valem para os próximos acertos e entram nos novos contratos.</p>
        {editavel && (
          <div className="flex">
            <button className="botao claro" title="Preenche a tela com as regras que a Aritana usa hoje no Jueri; confira e clique em Salvar" onClick={() => setT({ ...t, prazoAcertoDias: '30', comissaoAvistaPb: '30', comissaoPrazoPb: '30', multaAtrasoPb: '0', jurosMesPb: '0', carenciaDias: '0', diasParaBloquear: '0', metaMinimaVendidaPb: '30' })}>Usar regras do Jueri</button>
            <button className="botao" onClick={() => salvar.mutate()} disabled={salvar.isPending}>Salvar regras</button>
          </div>
        )}
      </div>
      {salvar.isSuccess && <div className="aviso ok" style={{ marginBottom: 12 }}>Regras salvas.</div>}
      {salvar.error && <div style={{ marginBottom: 12 }}><Erro erro={salvar.error} /></div>}
      <div className="cartao form">
        {CAMPOS.map(([k, r, a]) => (
          <Campo key={k} rotulo={r} ajuda={a}><input value={t[k] ?? ''} onChange={(e) => setT({ ...t, [k]: e.target.value })} inputMode="decimal" disabled={!editavel} /></Campo>
        ))}
        <div className="campo"><label>Peça perdida ou quebrada</label><select value={perdida ? 'custo' : 'preco'} onChange={(e) => setPerdida(e.target.value === 'custo')} disabled={!editavel}><option value="custo">Cobrada pelo custo</option><option value="preco">Cobrada pelo preço de venda</option></select></div>
        <p className="muted l4">A comissão pode ser trocada por nível (Rede › Níveis e metas) ou por pessoa, no cadastro dela (ex.: representantes do Jueri com 10%). A do cadastro vale primeiro, depois as faixas abaixo, depois a do nível, depois esta.</p>
      </div>
      <div className="cartao" style={{ marginTop: 14 }}>
        <div className="secao">Comissão por faixa de valor vendido</div>
        <p className="muted">Com faixas, o sistema escolhe a comissão sozinho no acerto, pelo total vendido na maleta (somando acertos parciais), à vista ou a prazo. Quem tem comissão própria no cadastro (exceção, ex.: 40% fixo) não usa as faixas. Sem faixas, vale a comissão fixa acima.</p>
        <table className="tabela" style={{ maxWidth: 520 }}>
          <thead><tr><th>Vendido até (R$)</th><th>Comissão (%)</th><th /></tr></thead>
          <tbody>
            {faixas.map((f, i) => (
              <tr key={i}>
                <td>{i > 0 && <span className="muted" style={{ fontSize: 12 }}>acima de R$ {faixas[i - 1].ate || '…'} · </span>}<input value={f.ate} placeholder="sem teto" inputMode="decimal" disabled={!editavel} onChange={(e) => setFaixas(faixas.map((x, j) => (j === i ? { ...x, ate: e.target.value } : x)))} style={{ width: 120 }} /></td>
                <td><input value={f.pct} inputMode="decimal" disabled={!editavel} onChange={(e) => setFaixas(faixas.map((x, j) => (j === i ? { ...x, pct: e.target.value } : x)))} style={{ width: 80 }} /></td>
                <td>{editavel && <button className="botao claro pequeno" onClick={() => setFaixas(faixas.filter((_, j) => j !== i))}>Tirar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {editavel && (
          <div className="flex" style={{ gap: 8, marginTop: 8 }}>
            <button className="botao claro pequeno" onClick={() => setFaixas([...faixas, { ate: '', pct: '' }])}>+ Faixa</button>
            {!faixas.length && <button className="botao claro pequeno" onClick={() => setFaixas([{ ate: '100,00', pct: '10' }, { ate: '500,00', pct: '20' }, { ate: '1.000,00', pct: '30' }, { ate: '', pct: '40' }])}>Começar com um exemplo</button>}
          </div>
        )}
        <p className="muted" style={{ fontSize: 12 }}>Clique em "Salvar regras" (no alto) para gravar as faixas.</p>
      </div>
      <RegrasVenda />
    </>
  );
}

function RegrasVenda() {
  const q = useQuery({ queryKey: ['regras-venda'], queryFn: () => api<Record<string, any>>('/configuracoes/regras-venda') });
  const [t, setT] = useState<Record<string, string>>({});
  useEffect(() => { if (q.data) setT({ descontoMaximoPb: String(q.data.descontoMaximoPb / 100).replace('.', ','), prazoTrocaDias: String(q.data.prazoTrocaDias), prazoDebitoDias: String(q.data.prazoDebitoDias), prazoCreditoDias: String(q.data.prazoCreditoDias), maquininhas: ((q.data as any).maquininhas ?? []).join(', ') }); }, [q.data]);
  const salvar = useMutation({ mutationFn: () => api('/configuracoes/regras-venda', { metodo: 'PUT', corpo: { descontoMaximoPb: Math.round(Number((t.descontoMaximoPb ?? '0').replace(',', '.')) * 100), prazoTrocaDias: Number(t.prazoTrocaDias), prazoDebitoDias: Number(t.prazoDebitoDias), prazoCreditoDias: Number(t.prazoCreditoDias), maquininhas: (t.maquininhas ?? '').split(',').map((x) => x.trim()).filter(Boolean) } }) });
  const editavel = pode('configuracoes', 'editar');
  const campo = (k: string, r: string, a: string) => <Campo rotulo={r} ajuda={a}><input value={t[k] ?? ''} onChange={(e) => setT({ ...t, [k]: e.target.value })} inputMode="decimal" disabled={!editavel} /></Campo>;
  return (
    <div className="cartao form" style={{ marginTop: 14 }}>
      <div className="secao">Regras de venda (loja, eventos e vendas avulsas)</div>
      {campo('descontoMaximoPb', 'Desconto máximo (%)', 'Acima disso, só a gerência')}
      {campo('prazoTrocaDias', 'Prazo de troca (dias)', 'Devolução depois da compra')}
      {campo('prazoDebitoDias', 'Débito cai em (dias)', 'Previsão no financeiro')}
      {campo('prazoCreditoDias', 'Crédito cai em (dias)', 'Por parcela')}
      <Campo rotulo="Maquininhas (separadas por vírgula)" className="l4" ajuda="Aparecem na venda para cartão e para o Pix por QR Code. Ex.: PagBank, Stone, InfinitePay, Mercado Pago"><input value={t.maquininhas ?? ''} onChange={(e) => setT({ ...t, maquininhas: e.target.value })} disabled={!editavel} /></Campo>
      <div className="l4">{salvar.isSuccess && <span className="muted">Salvo. </span>}{salvar.error && <Erro erro={salvar.error} />}{editavel && <button className="botao claro" onClick={() => salvar.mutate()} disabled={salvar.isPending}>Salvar regras de venda</button>}</div>
    </div>
  );
}
