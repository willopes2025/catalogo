import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { data, reais, telefone } from '../formato';
import { Carregando, Erro } from '../componentes/ui';

/** CPF/CNPJ com pontos (000.000.000-00). */
export const fmtDoc = (d: string | null | undefined) => {
  const n = (d ?? '').replace(/\D/g, '');
  if (n.length === 11) return n.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  if (n.length === 14) return n.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  return d ?? '';
};

export interface DadosCorreios {
  numero: number;
  codigoRastreio: string | null;
  remetente: { nome: string; fantasia: string; documento: string | null; telefone: string | null; endereco: string; cep: string; cidade: string | null; uf: string | null };
  faltandoRemetente: string[];
  destinatario: { nome: string; documento: string | null; telefone: string | null; telefone2?: string | null; email?: string | null; cep: string; logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; cidade: string | null; uf: string | null };
  faltando: string[];
  pessoaId: string;
  pecas: number;
  valor: number;
  conteudo: { conteudo: string; quantidade: number; valor: number }[];
  notaFiscal: { numero: string | null; serie: string | null; chave: string | null } | null;
}

// Code 128 (larguras barra/espaço de cada símbolo; 106 = parada).
const P = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];

/** Código de barras Code 128 em SVG: conjunto C para só dígitos em número par (CEP), B para o resto (rastreio). */
function CodigoBarras({ valor, altura = 40 }: { valor: string; altura?: number }) {
  const soDigitos = /^\d+$/.test(valor) && valor.length % 2 === 0;
  const cods: number[] = [];
  if (soDigitos) {
    cods.push(105);
    for (let i = 0; i < valor.length; i += 2) cods.push(Number(valor.slice(i, i + 2)));
  } else {
    cods.push(104);
    for (const ch of valor) cods.push(Math.min(95, Math.max(0, ch.charCodeAt(0) - 32)));
  }
  cods.push(cods.reduce((t, c, i) => t + c * (i === 0 ? 1 : i), 0) % 103, 106);
  const larguras = cods.flatMap((c) => P[c].split('').map(Number));
  const total = larguras.reduce((a, b) => a + b, 0) + 20;
  let x = 10;
  const barras: JSX.Element[] = [];
  larguras.forEach((w, i) => {
    if (i % 2 === 0) barras.push(<rect key={i} x={x} y={0} width={w} height={altura} fill="#000" />);
    x += w;
  });
  return <svg viewBox={`0 0 ${total} ${altura}`} preserveAspectRatio="none" style={{ width: '100%', height: altura, display: 'block' }}>{barras}</svg>;
}

const fmtCep = (c: string) => (c.length === 8 ? `${c.slice(0, 5)}-${c.slice(5)}` : c || '—');

const estilo = (formato: string, via: string) => `
  @page { size: ${via === 'etiqueta' && formato === '10x15' ? '100mm 150mm' : 'A4'}; margin: ${via === 'etiqueta' && formato === '10x15' ? '0' : '10mm'}; }
  body { background: #fff !important; }
  .acoes-impressao { position: fixed; top: 12px; right: 12px; display: flex; gap: 8px; z-index: 5; }
  @media print { .acoes-impressao, .aviso-impressao { display: none !important; } }
  .etq { width: 100mm; height: 150mm; box-sizing: border-box; padding: 4mm; border: ${formato === '10x15' ? '0' : '1px dashed #999'}; color: #000; font-family: Arial, Helvetica, sans-serif; display: flex; flex-direction: column; gap: 2.5mm; background: #fff; overflow: hidden; }
  .etq .topo { display: flex; justify-content: space-between; align-items: center; border-bottom: 1.5px solid #000; padding-bottom: 2mm; }
  .etq .topo img { width: 26mm; }
  .etq .topo .info { text-align: right; font-size: 9pt; line-height: 1.3; }
  .etq .bloco { border: 1.5px solid #000; padding: 2.5mm; }
  .etq .rot { font-size: 8pt; font-weight: 700; letter-spacing: .5px; text-transform: uppercase; background: #000; color: #fff; display: inline-block; padding: .4mm 1.5mm; margin-bottom: 1.5mm; }
  .etq .dest .nome { font-size: 13pt; font-weight: 700; line-height: 1.15; }
  .etq .dest .end { font-size: 11pt; line-height: 1.3; }
  .etq .dest .cep { font-size: 16pt; font-weight: 700; margin-top: 1mm; }
  .etq .rem { font-size: 8.5pt; line-height: 1.3; }
  .etq .rastreio { text-align: center; font-size: 11pt; font-weight: 700; letter-spacing: 1px; }
  .etq .uso { border: 1px dashed #000; flex: 1; min-height: 16mm; font-size: 7.5pt; padding: 1.5mm; color: #333; }
  .decl { max-width: 190mm; margin: 0 auto; color: #000; font-family: Arial, Helvetica, sans-serif; font-size: 10pt; background: #fff; }
  .decl h1 { text-align: center; font-size: 15pt; margin: 0 0 4mm; letter-spacing: 1px; }
  .decl table { width: 100%; border-collapse: collapse; }
  .decl td, .decl th { border: 1px solid #000; padding: 1.6mm 2mm; vertical-align: top; text-align: left; }
  .decl th { background: #e9e9e9; font-size: 9pt; }
  .decl .num { text-align: right; }
  .decl .duas { display: grid; grid-template-columns: 1fr 1fr; gap: 0; }
  .decl .duas > div { border: 1px solid #000; padding: 2mm; }
  .decl .duas > div + div { border-left: 0; }
  .decl .t { font-weight: 700; font-size: 9pt; text-transform: uppercase; margin-bottom: 1mm; }
  .decl .linha { margin: 1mm 0; }
  .decl .sec { margin-top: 4mm; }
  .decl .assin { margin-top: 12mm; display: flex; gap: 12mm; align-items: flex-end; }
  .decl .assin div { flex: 1; border-top: 1px solid #000; text-align: center; padding-top: 1mm; font-size: 9pt; }
`;

function Endereco({ d }: { d: DadosCorreios['destinatario'] }) {
  return (
    <>
      <div>{[d.logradouro, d.numero].filter(Boolean).join(', ')}{d.complemento ? ` · ${d.complemento}` : ''}</div>
      <div>{d.bairro}</div>
      <div>{d.cidade}{d.uf ? ` / ${d.uf}` : ''}</div>
    </>
  );
}

/** Etiqueta de envio dos Correios (10×15 térmica ou em folha A4) e declaração de conteúdo da maleta. */
export function ImprimirCorreios() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const via = params.get('via') === 'declaracao' ? 'declaracao' : 'etiqueta';
  const formato = params.get('formato') === 'a4' ? 'a4' : '10x15';
  const q = useQuery({ queryKey: ['correios', id], queryFn: () => api<DadosCorreios>(`/maletas/${id}/correios`) });
  useEffect(() => {
    document.body.style.background = '#fff';
    return () => { document.body.style.background = ''; };
  }, []);
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const c = q.data!;
  const d = c.destinatario;
  const r = c.remetente;
  const faltas = [...c.faltando.map((f) => `${f} da consignatária`), ...c.faltandoRemetente.map((f) => `${f} da empresa`)];
  return (
    <>
      <style>{estilo(formato, via)}</style>
      <div className="acoes-impressao"><button className="botao" onClick={() => window.print()}>Imprimir ou salvar PDF</button><button className="botao claro" onClick={() => window.close()}>Fechar</button></div>
      {faltas.length > 0 && <div className="aviso-impressao" style={{ background: '#fff4d6', border: '1px solid #e0b84a', padding: 10, margin: 12, borderRadius: 6, maxWidth: 520 }}>Falta no cadastro: <b>{faltas.join(', ')}</b>. Complete antes de imprimir para a etiqueta sair certa.</div>}
      {via === 'etiqueta' ? (
        <div style={{ padding: formato === 'a4' ? 0 : 0 }}>
          <div className="etq">
            <div className="topo">
              <img src="/logo-marrom.png" alt="Aritana" />
              <div className="info">
                <div><b>Maleta nº {c.numero}</b> · {c.pecas} peça(s)</div>
                <div>{c.notaFiscal?.numero ? `NF-e nº ${c.notaFiscal.numero}${c.notaFiscal.serie ? ` · série ${c.notaFiscal.serie}` : ''}` : 'Declaração de conteúdo'}</div>
              </div>
            </div>
            {c.codigoRastreio && (
              <div>
                <CodigoBarras valor={c.codigoRastreio} altura={46} />
                <div className="rastreio">{c.codigoRastreio}</div>
              </div>
            )}
            <div className="bloco dest">
              <div className="rot">Destinatário</div>
              <div className="nome">{d.nome}</div>
              <div className="end"><Endereco d={d} /></div>
              <div className="cep">CEP {fmtCep(d.cep)}</div>
              {(d.telefone || d.documento) && <div style={{ fontSize: '9pt' }}>{[d.telefone ? `Tel. ${telefone(d.telefone)}` : '', d.documento ? `CPF ${fmtDoc(d.documento)}` : ''].filter(Boolean).join(' · ')}</div>}
              {d.cep.length === 8 && <div style={{ marginTop: '1.5mm', width: '55mm' }}><CodigoBarras valor={d.cep} altura={30} /></div>}
            </div>
            <div className="bloco rem">
              <div className="rot">Remetente</div>
              <div><b>{r.nome}</b>{r.documento ? ` · CNPJ ${r.documento}` : ''}</div>
              <div>{r.endereco}</div>
              <div>CEP {fmtCep(r.cep)}{r.telefone ? ` · Tel. ${telefone(r.telefone)}` : ''}</div>
            </div>
            <div className="uso">Uso dos Correios / observações</div>
          </div>
        </div>
      ) : (
        <div className="decl">
          <h1>DECLARAÇÃO DE CONTEÚDO</h1>
          <div className="duas">
            <div>
              <div className="t">Remetente</div>
              <div className="linha"><b>Nome:</b> {r.nome}</div>
              <div className="linha"><b>Endereço:</b> {r.endereco}</div>
              <div className="linha"><b>Cidade/UF:</b> {[r.cidade, r.uf].filter(Boolean).join(' / ')} &nbsp; <b>CEP:</b> {fmtCep(r.cep)}</div>
              <div className="linha"><b>CPF/CNPJ:</b> {r.documento ?? ''}</div>
            </div>
            <div>
              <div className="t">Destinatário</div>
              <div className="linha"><b>Nome:</b> {d.nome}</div>
              <div className="linha"><b>Endereço:</b> {[d.logradouro, d.numero, d.complemento, d.bairro].filter(Boolean).join(', ')}</div>
              <div className="linha"><b>Cidade/UF:</b> {[d.cidade, d.uf].filter(Boolean).join(' / ')} &nbsp; <b>CEP:</b> {fmtCep(d.cep)}</div>
              <div className="linha"><b>CPF/CNPJ:</b> {fmtDoc(d.documento)}</div>
              <div className="linha"><b>Telefone:</b> {d.telefone ? telefone(d.telefone) : ''}{d.email ? <> &nbsp; <b>E-mail:</b> {d.email}</> : null}</div>
            </div>
          </div>
          <div className="sec">
            <table>
              <thead>
                <tr><th colSpan={4} style={{ textAlign: 'center' }}>IDENTIFICAÇÃO DOS BENS</th></tr>
                <tr><th style={{ width: 40 }}>Item</th><th>Conteúdo</th><th className="num" style={{ width: 70 }}>Quant.</th><th className="num" style={{ width: 110 }}>Valor</th></tr>
              </thead>
              <tbody>
                {c.conteudo.map((g, i) => <tr key={g.conteudo}><td>{i + 1}</td><td>{g.conteudo} (semijoia) · maleta nº {c.numero}</td><td className="num">{g.quantidade}</td><td className="num">{reais(g.valor)}</td></tr>)}
              </tbody>
              <tfoot>
                <tr><th colSpan={2}>Totais</th><th className="num">{c.pecas}</th><th className="num">{reais(c.valor)}</th></tr>
                <tr><th colSpan={4}>Peso total (kg): ______________</th></tr>
              </tfoot>
            </table>
          </div>
          <div className="sec" style={{ border: '1px solid #000', padding: '2.5mm' }}>
            <div className="t">Declaração</div>
            <p style={{ margin: '1mm 0', textAlign: 'justify' }}>Declaro que não me enquadro no conceito de contribuinte previsto no art. 4º da Lei Complementar nº 87/1996, uma vez que não realizo, com habitualidade ou em volume que caracterize intuito comercial, operações de circulação de mercadoria, ainda que se iniciem no exterior, ou estou dispensado da emissão da nota fiscal por força da legislação tributária vigente, responsabilizando-me, nos termos da lei e a quem de direito, por informações inverídicas.</p>
            <p style={{ margin: '1mm 0', textAlign: 'justify' }}>Declaro ainda que não estou postando conteúdo inflamável, explosivo, causador de combustão espontânea, tóxico, corrosivo, gás ou qualquer outro conteúdo que constitua perigo, conforme o art. 13 da Lei Postal nº 6.538/78.</p>
            <div className="assin"><div style={{ flex: 0.8 }}>{r.cidade ?? ''}, {data(new Date().toISOString().slice(0, 10))}</div><div>Assinatura do declarante/remetente</div></div>
          </div>
          <div className="sec" style={{ border: '1px solid #000', padding: '2.5mm', fontSize: '8.5pt' }}>
            <b>Observação:</b> constitui crime contra a ordem tributária suprimir ou reduzir tributo, ou contribuição social e qualquer acessório (Lei 8.137/90, art. 1º, V).
          </div>
        </div>
      )}
    </>
  );
}
