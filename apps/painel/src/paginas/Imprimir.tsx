import { Fragment, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { data, dataHora, reais, telefone } from '../formato';
import { Carregando, Erro } from '../componentes/ui';

/**
 * Foto da peça reduzida para a impressão (miniatura JPEG de ~220 px). A foto original pode ter vários MB;
 * no PDF do pedido com 100 peças isso passava de 20 MB (limite do Autentique). Reduzida, o arquivo fica pequeno.
 */
function FotoLeve({ src }: { src: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [falhou, setFalhou] = useState(false);
  useEffect(() => {
    let vivo = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const lado = 220;
        const esc = Math.min(1, lado / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * esc));
        c.height = Math.max(1, Math.round(img.naturalHeight * esc));
        const g = c.getContext('2d')!;
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        if (vivo) setUrl(c.toDataURL('image/jpeg', 0.72));
      } catch {
        if (vivo) setUrl(src); // imagem de outro site sem permissão: usa a original
      }
    };
    // Foto de outro site sem permissão de leitura: tenta mostrar a original (se nem ela abrir, some).
    img.onerror = () => vivo && setUrl(src);
    img.src = src;
    return () => {
      vivo = false;
    };
  }, [src]);
  if (falhou) return null;
  return url ? <img className="foto-imp" src={url} alt="" onError={() => setFalhou(true)} /> : <span className="foto-imp" style={{ display: 'inline-block' }} />;
}

const estiloFolha = `
  @page { size: A4; margin: 14mm; }
  body { background: #fff; }
  .folha { max-width: 190mm; margin: 0 auto; padding: 16px; background: #fff; color: #2b231d; font-size: 12.5px; }
  .folha h1 { font-size: 20px; margin: 0 0 4px; }
  .folha table { width: 100%; border-collapse: collapse; margin-top: 10px; }
  .folha th, .folha td { border-bottom: 1px solid #ddd; padding: 5px 6px; text-align: left; }
  .folha th { background: #efe7d9; }
  .folha .num { text-align: right; }
  .folha .cab { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #5c4a3d; padding-bottom: 10px; margin-bottom: 10px; }
  .folha .assinatura { margin-top: 48px; display: flex; gap: 40px; }
  .folha .assinatura div { flex: 1; border-top: 1px solid #2b231d; padding-top: 4px; text-align: center; }
  .acoes-impressao { position: fixed; top: 12px; right: 12px; display: flex; gap: 8px; }
  .folha .quebra { break-before: page; page-break-before: always; margin-top: 24px; }
  .folha .foto-imp { width: 34px; height: 34px; object-fit: cover; border-radius: 4px; display: block; }
  .folha .linha-digitavel { font-family: ui-monospace, monospace; font-size: 15px; letter-spacing: .5px; padding: 10px; border: 1px dashed #5c4a3d; margin: 10px 0; word-break: break-all; }
  @media print { .acoes-impressao { display: none; } }
`;

function Folha({ children, rodape = false }: { children: React.ReactNode; rodape?: boolean }) {
  const cfg = useQuery({ queryKey: ['config', 'impressao'], queryFn: () => api<{ rodapePedido: string }>('/configuracoes/chave/impressao'), enabled: rodape });
  useEffect(() => {
    document.body.style.background = '#fff';
    return () => { document.body.style.background = ''; };
  }, []);
  return (
    <>
      <style>{estiloFolha}</style>
      <div className="acoes-impressao"><button className="botao" onClick={() => window.print()}>Imprimir ou salvar PDF</button><button className="botao claro" onClick={() => window.close()}>Fechar</button></div>
      <div className="folha">
        {children}
        {rodape && cfg.data?.rodapePedido && <p style={{ marginTop: 24, paddingTop: 8, borderTop: '1px solid #ddd', fontSize: 11, color: '#555' }}>{cfg.data.rodapePedido}</p>}
      </div>
    </>
  );
}

/** Pedido da maleta (com valores) ou lista de separação (para o estoque, sem valores, por localização). */
export function ImprimirMaleta() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const via = params.get('via') === 'separacao' ? 'separacao' : 'pedido';
  if (params.get('via') === 'termo') return <TermoDetalhado id={id!} />;
  // O que sai junto com o pedido: promissória, contrato e/ou boleto de garantia (escolhido na maleta).
  const partes = new Set((params.get('partes') ?? 'pedido').split(','));
  const q = useQuery({ queryKey: ['maleta', id], queryFn: () => api<any>(`/maletas/${id}`) });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const m = q.data;
  const itens = m.itens.filter((i: any) => i.enviada > 0);
  return (
    <Folha rodape>
      <div className="cab">
        <div>
          <img src="/logo-marrom.png" alt="Aritana" style={{ width: 120 }} />
          <h1>{via === 'pedido' ? 'Pedido de consignação' : 'Lista de separação'} · Maleta nº {m.numero}</h1>
          <div>{m.representante} · {telefone(m.telefone)} · {m.cidade}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div>Retirada: <b>{data(m.dataRetirada)}</b></div>
          <div>Acerto até: <b>{data(m.dataLimite)}</b></div>
          <div>Saída de: {m.origem}</div>
          <div>{m.entrega === 'envio' ? `Envio ${m.codigoRastreio ?? ''}` : 'Retirada presencial'}</div>
        </div>
      </div>
      <table>
        <thead><tr><th style={{ width: 24 }}>{via === 'separacao' ? '✓' : '#'}</th>{via === 'pedido' && <th style={{ width: 40 }}>Foto</th>}<th>Código</th><th>Ref.</th><th>Descrição</th><th className="num">Qtd.</th>{via === 'pedido' && <><th className="num">Preço</th><th className="num">Total</th></>}</tr></thead>
        <tbody>
          {itens.map((i: any, n: number) => (
            <tr key={i.id}>
              <td>{via === 'separacao' ? '☐' : n + 1}</td>{via === 'pedido' && <td>{i.foto ? <FotoLeve src={i.foto} /> : null}</td>}<td>{i.codigoBarras}</td><td>{i.referencia}</td><td>{i.descricao}</td><td className="num">{i.enviada}</td>
              {via === 'pedido' && <><td className="num">{reais(i.preco)}</td><td className="num">{reais(i.preco * i.enviada)}</td></>}
            </tr>
          ))}
        </tbody>
        <tfoot><tr><th colSpan={via === 'pedido' ? 5 : 4}>Total</th><th className="num">{m.totais.pecasEnviadas}</th>{via === 'pedido' && <><th></th><th className="num">{reais(m.totais.valorEnviado)}</th></>}</tr></tfoot>
      </table>
      {via === 'pedido' && (
        <>
          <p style={{ marginTop: 14 }}>Declaro que recebi as peças acima em consignação, em perfeito estado, e que farei o acerto até {data(m.dataLimite)}, conforme o contrato.</p>
          {m.observacao && <p><b>Observação:</b> {m.observacao}</p>}
          <div className="assinatura"><div>{m.representante}</div><div>Aritana Semijoias</div></div>
        </>
      )}
      {via === 'separacao' && <div className="assinatura"><div>Separado por</div><div>Conferido por</div></div>}
      <p style={{ marginTop: 20, fontSize: 10, color: '#777' }}>Emitido em {dataHora(new Date().toISOString())} · {m.totais.pecas} peça(s) na maleta agora</p>
      {via === 'pedido' && partes.has('promissoria') && m.documentos?.filter((d: any) => d.tipo === 'promissoria').slice(-1).map((d: any) => <div key={d.id} className="quebra"><CorpoDocumento id={d.id} /></div>)}
      {via === 'pedido' && partes.has('contrato') && m.documentos?.filter((d: any) => d.tipo === 'contrato').slice(-1).map((d: any) => <div key={d.id} className="quebra"><CorpoDocumento id={d.id} /></div>)}
      {via === 'pedido' && partes.has('boleto') && m.garantiaCobrancaId && (
        <div className="quebra">
          <div className="cab"><img src="/logo-marrom.png" alt="Aritana" style={{ width: 120 }} /><div style={{ textAlign: 'right' }}>Boleto de garantia · Maleta nº {m.numero}</div></div>
          <h1>Boleto bancário de garantia</h1>
          <p>Pagadora: <b>{m.representante}</b></p>
          <p>Valor: <b>{reais(m.garantiaValor)}</b> · Vencimento: <b>{data(m.garantiaVencimento)}</b></p>
          {m.garantiaLinha && <><div>Linha digitável:</div><div className="linha-digitavel">{m.garantiaLinha}</div></>}
          {m.garantiaUrl && <p>Boleto completo (com código de barras): <span style={{ wordBreak: 'break-all' }}>{m.garantiaUrl}</span></p>}
          <p style={{ fontSize: 11.5 }}>Este boleto garante as peças da maleta no lugar da nota promissória. No acerto ele é cancelado e você paga só o que vendeu. Se pagar este boleto, o valor vira crédito para o acerto.</p>
        </div>
      )}
    </Folha>
  );
}

const estiloTermo = `
  @page { size: A4; margin: 10mm 10mm 14mm; }
  body { background: #fff; }
  .termo, .termo * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .termo { max-width: 190mm; margin: 0 auto; padding: 12px 0; background: #fff; color: #000; font-family: Helvetica, Arial, sans-serif; font-size: 11px; }
  .termo table { width: 100%; border-collapse: collapse; margin-bottom: 7px; }
  .termo th, .termo td { border: 1px solid #000; padding: 2px 5px; vertical-align: middle; }
  .termo th { background: #eee; font-weight: 700; text-align: center; }
  .termo .c { text-align: center; }
  .termo .b { font-weight: 700; }
  .termo .peq { font-size: 9.5px; }
  .termo h1 { font-size: 17px; margin: 0; text-align: center; }
  .termo .logo { width: 82px; text-align: center; }
  .termo .logo img { width: 70px; }
  .termo .cod { color: #1a0dab; text-decoration: underline; }
  .termo .foto { width: 44px; height: 44px; padding: 1px; }
  .termo .foto img, .termo .foto .foto-imp { width: 42px; height: 42px; object-fit: cover; border-radius: 0; }
  .termo .sem-foto { width: 42px; height: 42px; background: #c5cfd9; display: flex; align-items: center; justify-content: center; color: #fff; font-size: 18px; }
  .termo .tp { display: inline-block; width: 11px; height: 11px; background: #4aa3df; border: 1px solid #1d5f8a; vertical-align: middle; }
  .termo .itens tr { break-inside: avoid; page-break-inside: avoid; }
  .termo .itens td { height: 46px; }
  .termo .sub td:first-child { padding-left: 5px; }
  .termo .verde { color: #0a9a2a; font-weight: 700; }
  .termo .assina { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 26px; }
  .termo .assina .linha { width: 62%; border-bottom: 1px solid #000; }
  @media print { .acoes-impressao { display: none; } }
`;

const STATUS_PEDIDO: Record<string, string> = { aberta: 'EM ABERTO', acertada: 'BAIXADO', cancelada: 'CANCELADO' };
const FORMA_PAG: Record<string, string> = { pix: 'Pix', boleto: 'Boleto', dinheiro: 'Dinheiro', debito: 'Cartão de débito', credito: 'Cartão de crédito', cartao: 'Cartão', deposito: 'Depósito', transferencia: 'Transferência', promissoria: 'Promissória' };
const cpfCnpj = (d: string | null) => {
  const n = (d ?? '').replace(/\D/g, '');
  if (n.length === 11) return n.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  if (n.length === 14) return n.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  return d ?? '';
};
const cepFmt = (c: string | null) => { const n = (c ?? '').replace(/\D/g, ''); return n.length === 8 ? `${n.slice(0, 2)}.${n.slice(2, 5)}-${n.slice(5)}` : c ?? ''; };
const corta = (t: string, n = 42) => (t.length > n ? `${t.slice(0, n).trimEnd()}...` : t);

/** Termo de entrega de mercadoria - detalhado: o mesmo formato do "Pedido detalhado" do Jueri, para o acerto. */
function TermoDetalhado({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['maleta-termo', id], queryFn: () => api<any>(`/maletas/${id}/termo`) });
  useEffect(() => {
    document.body.style.background = '#fff';
    return () => { document.body.style.background = ''; };
  }, []);
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const t = q.data;
  const e = t.empresa;
  const c = t.consignataria;
  const pd = t.pedido;
  const tt = t.totais;
  // Resumo por categoria: a categoria principal e, embaixo, as subcategorias (como no Jueri).
  const grupos = new Map<string, { qtd: number; valor: number; subs: Map<string, { qtd: number; valor: number }> }>();
  for (const i of t.itens) {
    const principal = i.categoriaPai ?? i.categoria ?? 'Sem categoria';
    const g = grupos.get(principal) ?? { qtd: 0, valor: 0, subs: new Map() };
    g.qtd += i.quantidade;
    g.valor += i.quantidade * i.preco;
    if (i.categoriaPai && i.categoria) {
      const s = g.subs.get(i.categoria) ?? { qtd: 0, valor: 0 };
      s.qtd += i.quantidade;
      s.valor += i.quantidade * i.preco;
      g.subs.set(i.categoria, s);
    }
    grupos.set(principal, g);
  }
  // Data e hora completas (dd/mm/aaaa hh:mm), como no Jueri.
  const dh = (x: string | null) => {
    if (!x) return '';
    const d = new Date(x);
    const p2 = (n: number) => String(n).padStart(2, '0');
    return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  };
  return (
    <>
      <style>{estiloTermo}</style>
      <div className="acoes-impressao"><button className="botao" onClick={() => window.print()}>Imprimir ou salvar PDF</button><button className="botao claro" onClick={() => window.close()}>Fechar</button></div>
      <div className="termo">
        <table>
          <tbody>
            <tr><td rowSpan={4} className="logo"><img src="/logo-marrom.png" alt="Aritana" /></td><td colSpan={2}><h1>TERMO DE ENTREGA DE MERCADORIA - DETALHADO</h1></td></tr>
            <tr><td>{(e.nome ?? '').toUpperCase()}</td><td style={{ width: '25%' }}>CNPJ: {cpfCnpj(e.cnpj)}</td></tr>
            <tr><td>{(e.endereco ?? [e.cidade, e.uf].filter(Boolean).join('/')).toUpperCase()}</td><td></td></tr>
            <tr><td>{telefone(e.telefone)}</td><td></td></tr>
          </tbody>
        </table>
        <table>
          <tbody>
            <tr><td colSpan={4} className="b peq">Tipo de Preço (TP): <span className="tp" /> Varejo</td></tr>
            <tr>
              <td className="b" style={{ width: '45%' }}>{c.nome}{c.cidade ? ` - ${c.cidade}` : ''}{c.lider ? ` (Líder: ${c.lider})` : ''}{c.telefone ? ` - ${telefone(c.telefone)}` : ''}</td>
              <td className="b c" colSpan={2}>Data Acerto: {pd.baixadoEm ? dh(pd.baixadoEm) : data(pd.dataLimite)}</td>
              <td className="b c">{c.documento ? `CPF: ${cpfCnpj(c.documento)}` : ''}</td>
            </tr>
            <tr><td colSpan={4} className="b">Endereço: {c.endereco}{c.cep ? ` - CEP: ${cepFmt(c.cep)}` : ''}{c.email ? ` - E-mail: ${c.email}` : ''}</td></tr>
            <tr>
              <td className="b c" style={{ width: '15%' }}>Pedido Nº {pd.numero}</td>
              <td className="b c">Data Criação: {dh(pd.criadoEm)}</td>
              <td className="b c" colSpan={2}>Usuário: {pd.criadoPor ?? ''}</td>
            </tr>
            <tr>
              <td className={`c ${pd.status === 'acertada' ? 'verde' : 'b'}`}>{STATUS_PEDIDO[pd.status] ?? pd.status.toUpperCase()}</td>
              <td className="b c">{pd.baixadoEm ? `Data Baixa: ${dh(pd.baixadoEm)}` : `Acerto até: ${data(pd.dataLimite)}`}</td>
              <td className="b c" colSpan={2}>{pd.baixadoPor ? `Usuário: ${pd.baixadoPor}` : ''}</td>
            </tr>
          </tbody>
        </table>
        <table className="itens">
          <thead><tr><th style={{ width: 46 }}>Foto</th><th>Cód. Barras</th><th>Referência</th><th>Descrição</th><th>Qtde</th><th>Valor Unit.</th><th>V. Total</th><th>TP</th></tr></thead>
          <tbody>
            {t.itens.map((i: any, n: number) => (
              <tr key={n}>
                <td className="foto">{i.foto ? <FotoLeve src={i.foto} /> : <div className="sem-foto">▣</div>}</td>
                <td className="c"><span className="cod">{i.codigoBarras}</span></td>
                <td>{i.referencia}</td>
                <td>{corta(i.descricao)}</td>
                <td className="c">{i.quantidade}</td>
                <td className="c">{reais(i.preco)}</td>
                <td className="c">{reais(i.preco * i.quantidade)}</td>
                <td className="c"><span className="tp" /></td>
              </tr>
            ))}
            {!t.itens.length && <tr><td colSpan={8} className="c" style={{ height: 24 }}>Nenhuma peça vendida neste pedido.</td></tr>}
          </tbody>
        </table>
        <table>
          <tbody><tr><td className="b c">Desconto Total Itens: {reais(0)}</td><td className="b c">Valor Total Itens: {reais(tt.valorVendido)}</td></tr></tbody>
        </table>
        <table>
          <thead><tr><th style={{ width: '58%' }}>Categoria / Subcategoria</th><th>Qtde</th><th>Valor Total</th></tr></thead>
          <tbody>
            {[...grupos.entries()].map(([nome, g]) => (
              <Fragment key={nome}>
                <tr><td className="b">{nome}</td><td className="c">{g.qtd}</td><td className="c">{reais(g.valor)}</td></tr>
                {[...g.subs.entries()].map(([sub, s]) => <tr key={sub} className="sub"><td>{sub}</td><td className="c">{s.qtd}</td><td className="c">{reais(s.valor)}</td></tr>)}
              </Fragment>
            ))}
          </tbody>
        </table>
        <table>
          <thead><tr><th style={{ width: '45%' }}>Tipo de Preço</th><th>Qtde</th><th>Valor Total</th></tr></thead>
          <tbody><tr><td>Varejo</td><td className="c">{tt.quantidadeVendida}</td><td className="c">{reais(tt.valorVendido)}</td></tr></tbody>
        </table>
        <table>
          <tbody>
            <tr><th colSpan={2}>Quantidade Total: {tt.quantidade}</th><th colSpan={3}>Valor Total: {reais(tt.valor)}</th></tr>
            <tr><th colSpan={2}>Quantidade Total Vendida: {tt.quantidadeVendida}</th><th colSpan={3}>Valor Total Vendido: {reais(tt.valorVendido)} ({tt.percentualVendido.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%)</th></tr>
            <tr className="peq"><th>Crédito: {reais(tt.credito)}</th><th>Desconto: {reais(0)}</th><th>Acréscimo: {reais(tt.acrescimo)}</th><th>Frete: {reais(tt.frete ?? 0)}</th><th>Valor Líquido: {reais(tt.valorLiquido)}</th></tr>
            <tr className="peq"><th colSpan={3}>Comissão: {reais(tt.comissao)} ({(tt.comissaoPb / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%)</th><th colSpan={2}>Valor a Pagar: {reais(tt.valorAPagar)}</th></tr>
          </tbody>
        </table>
        <table><tbody><tr><td className="b">Pontos: {t.pontos}</td></tr></tbody></table>
        <table>
          <thead>
            <tr><th colSpan={3}>Forma Pagamento</th></tr>
            <tr><th>Tipo Pagamento</th><th>Valor</th><th>Informações</th></tr>
          </thead>
          <tbody>
            {t.pagamentos.map((g: any, n: number) => (
              <tr key={n}>
                <td className="c">{FORMA_PAG[g.forma] ?? g.forma ?? '-'}</td>
                <td className="c">{reais(g.valor)}</td>
                <td className="c">(Vencimento: {data(g.vencimento)}){g.totalParcelas > 1 ? ` · Parcela ${g.parcela}/${g.totalParcelas}` : ''}{g.status === 'pago' ? ' · Pago' : ''}</td>
              </tr>
            ))}
            {!t.pagamentos.length && <tr><td colSpan={3} className="c">{pd.status === 'aberta' ? 'Acerto ainda não feito' : 'Sem valor a pagar'}</td></tr>}
          </tbody>
        </table>
        <p className="c" style={{ marginTop: 14 }}>ASSINO E DATO ABAIXO AFIRMANDO QUE TODOS OS DADOS ACIMA RELATADOS SÃO DE INTEIRA VERACIDADE.</p>
        <div className="assina"><div className="linha" /><div>__/__/__</div></div>
      </div>
    </>
  );
}

/** Texto do contrato/promissória com o registro da assinatura (usado sozinho ou junto com o pedido). */
function CorpoDocumento({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['documento', id], queryFn: () => api<any>(`/documentos/${id}`) });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const d = q.data;
  return (
    <>
      <div className="cab"><img src="/logo-marrom.png" alt="Aritana" style={{ width: 120 }} /><div style={{ textAlign: 'right' }}>{d.status === 'assinado' ? 'Assinado eletronicamente' : `Situação: ${d.status}`}</div></div>
      <h1>{d.titulo}</h1>
      <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.55, marginTop: 10 }}>{d.conteudo}</div>
      {d.status === 'assinado' ? (
        <div style={{ marginTop: 24, border: '1px solid #ccc', padding: 10, fontSize: 11 }}>
          <b>Registro da assinatura eletrônica</b><br />
          Assinado por: {d.assinaturaNome}{d.assinaturaDocumento ? ` · CPF ${d.assinaturaDocumento.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4')}` : ''}<br />
          Data e hora: {dataHora(d.assinadoEm)} · Confirmação por código enviado a {d.enviadoPara}<br />
          Endereço de internet: {d.ip} · Aparelho: {d.userAgent}<br />
          Código de verificação do documento (SHA-256): <span style={{ wordBreak: 'break-all' }}>{d.hash}</span>
        </div>
      ) : (
        <div className="assinatura"><div>{d.pessoa}</div></div>
      )}
    </>
  );
}

/** Contrato, promissória ou aditivo, com o registro da assinatura eletrônica. */
export function ImprimirDocumento() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['documento', id], queryFn: () => api<any>(`/documentos/${id}`) });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const d = q.data;
  return (
    <Folha>
      <div className="cab"><img src="/logo-marrom.png" alt="Aritana" style={{ width: 120 }} /><div style={{ textAlign: 'right' }}>{d.status === 'assinado' ? 'Assinado eletronicamente' : `Situação: ${d.status}`}</div></div>
      <h1>{d.titulo}</h1>
      <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.55, marginTop: 10 }}>{d.conteudo}</div>
      {d.status === 'assinado' ? (
        <div style={{ marginTop: 24, border: '1px solid #ccc', padding: 10, fontSize: 11 }}>
          <b>Registro da assinatura eletrônica</b><br />
          Assinado por: {d.assinaturaNome}{d.assinaturaDocumento ? ` · CPF ${d.assinaturaDocumento.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4')}` : ''}<br />
          Data e hora: {dataHora(d.assinadoEm)} · Confirmação por código enviado a {d.enviadoPara}<br />
          Endereço de internet: {d.ip} · Aparelho: {d.userAgent}<br />
          Código de verificação do documento (SHA-256): <span style={{ wordBreak: 'break-all' }}>{d.hash}</span>
        </div>
      ) : (
        <div className="assinatura"><div>{d.pessoa}</div></div>
      )}
    </Folha>
  );
}

/** Recibo da venda (não fiscal), para a cliente. */
export function ImprimirVenda() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['venda', id], queryFn: () => api<any>(`/vendas/${id}`) });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const v = q.data;
  return (
    <Folha rodape>
      <div style={{ maxWidth: 80 * 3.78, margin: '0 auto', fontSize: 12 }}>
        <div style={{ textAlign: 'center' }}><img src="/logo-marrom.png" alt="Aritana" style={{ width: 120 }} /><div>{v.local}</div><div>Recibo da venda nº {v.numero}</div><div>{dataHora(v.criadoEm)}</div>{v.cliente && <div>Cliente: {v.cliente}</div>}</div>
        <table>
          <tbody>
            {v.itens.map((i: any) => (
              <tr key={i.id}>
                {v.itens.some((x: any) => x.foto) && <td style={{ width: 52, verticalAlign: 'top' }}>{i.foto ? <img src={i.foto} alt="" style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 4, display: 'block' }} onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null}</td>}
                <td style={{ verticalAlign: 'top' }}>{i.quantidade}x {i.descricao}<div style={{ color: '#777', fontSize: '0.9em' }}>Ref. {i.referencia || '—'}{i.codigoBarras ? ` · ${i.codigoBarras}` : ''}</div></td>
                <td className="num" style={{ verticalAlign: 'top' }}>{reais(i.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table><tbody>
          <tr><td>Subtotal</td><td className="num">{reais(v.subtotal)}</td></tr>
          {v.desconto > 0 && <tr><td>Desconto</td><td className="num">- {reais(v.desconto)}</td></tr>}
          {v.frete > 0 && <tr><td>Frete</td><td className="num">{reais(v.frete)}</td></tr>}
          {v.acrescimo > 0 && <tr><td>Acréscimo</td><td className="num">{reais(v.acrescimo)}</td></tr>}
          <tr><th>Total</th><th className="num">{reais(v.total)}</th></tr>
          {v.pagamentos.map((p: any) => <tr key={p.id}><td>{({ dinheiro: 'Dinheiro', pix: 'Pix', debito: 'Cartão de débito', credito: 'Cartão de crédito', credito_loja: 'Crédito da loja', boleto: 'Boleto / crediário' } as Record<string, string>)[p.forma] ?? p.forma}{p.parcelas > 1 ? ` ${p.parcelas}x` : ''}</td><td className="num">{reais(p.valor)}</td></tr>)}
          {v.troco > 0 && <tr><td>Troco</td><td className="num">{reais(v.troco)}</td></tr>}
        </tbody></table>
        <p style={{ textAlign: 'center', marginTop: 12 }}>Garantia conforme o Código de Defesa do Consumidor. Guarde este recibo para trocas.</p>
        <p style={{ textAlign: 'center', color: '#777' }}>Este recibo não é documento fiscal.</p>
      </div>
    </Folha>
  );
}

const TIPO_OS: Record<string, string> = { garantia: 'Garantia', conserto: 'Conserto', interna: 'Ordem interna', orcamento: 'Orçamento' };
const DECISAO_OS: Record<string, string> = { troca: 'Troca por peça nova', credito: 'Crédito para a revendedora', conserto: 'Conserto', devolucao_fornecedor: 'Devolvida ao fornecedor', recusada: 'Recusada' };

/**
 * Ordem de serviço impressa: via da cliente (padrão), via do prestador (?via=prestador, sem valores, com o que fazer
 * em cada peça) e recibo (?via=recibo, do conserto pago).
 */
export function ImprimirOS() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const via = sp.get('via') ?? 'cliente';
  const q = useQuery({ queryKey: ['os-detalhe', id], queryFn: () => api<any>(`/garantia/ordens/${id}`) });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const o = q.data;
  const itens: any[] = o.itens ?? [];
  const comFoto = itens.some((i) => i.foto);
  const quem = o.cliente ?? o.representante;
  const tituloVia = via === 'prestador' ? 'Via do prestador' : via === 'recibo' ? 'Recibo' : 'Via da cliente';
  return (
    <Folha rodape={via !== 'prestador'}>
      <div className="flex entre" style={{ alignItems: 'flex-start' }}>
        <div><img src="/logo-marrom.png" alt="Aritana" style={{ width: 130 }} /></div>
        <div style={{ textAlign: 'right' }}>
          <h2 style={{ margin: 0 }}>{via === 'recibo' ? 'Recibo' : TIPO_OS[o.tipo] ?? 'Ordem de serviço'} nº {o.numero}</h2>
          <div>{tituloVia} · {dataHora(o.criadoEm)}</div>
          {o.previsao && via !== 'recibo' && <div>Previsão de entrega: <b>{data(o.previsao)}</b></div>}
        </div>
      </div>
      <table style={{ marginTop: 12 }}>
        <tbody>
          {quem && <tr><td style={{ width: 160 }}>{o.cliente ? 'Cliente' : 'Revendedora'}</td><td><b>{quem}</b>{(o.clienteTelefone ?? o.representanteTelefone) && ` · ${telefone(o.clienteTelefone ?? o.representanteTelefone)}`}</td></tr>}
          {o.maleta && <tr><td>Maleta / pedido</td><td>nº {o.maleta}</td></tr>}
          {o.dataCompra && via !== 'prestador' && <tr><td>Compra · garantia até</td><td>{data(o.dataCompra)} · {data(o.garantiaAte)}</td></tr>}
          {o.prestador && <tr><td>Prestador</td><td>{o.prestador}{o.prestadorTelefone && ` · ${telefone(o.prestadorTelefone)}`}</td></tr>}
          <tr><td>Defeito relatado</td><td>{o.defeito}</td></tr>
        </tbody>
      </table>
      <table style={{ marginTop: 12 }}>
        <thead><tr>{comFoto && <th></th>}<th>Peça</th><th className="num">Qtd.</th><th>Serviços</th>{via !== 'prestador' && o.valor > 0 && <th className="num">Valor</th>}</tr></thead>
        <tbody>
          {itens.map((i) => (
            <tr key={i.id || i.produtoId}>
              {comFoto && <td style={{ width: 60 }}>{i.foto ? <FotoLeve src={i.foto} /> : null}</td>}
              <td>{i.descricao}<div style={{ color: '#777', fontSize: '0.9em' }}>Ref. {i.referencia ?? '—'}{i.codigoBarras ? ` · ${i.codigoBarras}` : ''}</div>{i.defeito && <div style={{ fontSize: '0.9em' }}>{i.defeito}</div>}</td>
              <td className="num">{i.quantidade}</td>
              <td>{i.servicosNomes?.join(', ') || (itens.length === 1 && o.servico) || '—'}</td>
              {via !== 'prestador' && o.valor > 0 && <td className="num">{reais(i.valor)}</td>}
            </tr>
          ))}
          {!itens.length && <tr><td colSpan={5}>Peça sem etiqueta.</td></tr>}
        </tbody>
      </table>
      {via !== 'prestador' && o.valor > 0 && (
        <table style={{ marginTop: 8, maxWidth: 320, marginLeft: 'auto' }}><tbody>
          <tr><th>Total</th><th className="num">{reais(o.valor)}</th></tr>
          {o.valorPago > 0 && <tr><td>Pago</td><td className="num">{reais(o.valorPago)}</td></tr>}
        </tbody></table>
      )}
      {o.decisao && via !== 'prestador' && <p><b>Resultado:</b> {DECISAO_OS[o.decisao] ?? o.decisao}{o.motivoDecisao && ` · ${o.motivoDecisao}`}{o.troca && ` · peça entregue: ${o.troca}`}</p>}
      {o.observacao && <p>{o.observacao}</p>}
      {via === 'cliente' && o.tipo === 'orcamento' && <p style={{ marginTop: 16 }}>Orçamento válido por 7 dias. O serviço começa depois da aprovação.</p>}
      {via !== 'recibo' && (
        <div className="flex" style={{ gap: 40, marginTop: 48 }}>
          <div style={{ flex: 1, borderTop: '1px solid #333', paddingTop: 4, textAlign: 'center' }}>{via === 'prestador' ? 'Prestador (recebi as peças)' : quem ?? 'Cliente'}</div>
          <div style={{ flex: 1, borderTop: '1px solid #333', paddingTop: 4, textAlign: 'center' }}>Aritana Semijoias</div>
        </div>
      )}
    </Folha>
  );
}

/** Crédito gerado por peças devolvidas: as peças, o valor de cada uma e o total. */
export function ImprimirCredito() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['credito', id], queryFn: () => api<any>(`/pessoas/credito/${id}`) });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const c = q.data;
  const itens: any[] = c.itens ?? [];
  return (
    <Folha rodape>
      <div className="flex entre" style={{ alignItems: 'flex-start' }}>
        <img src="/logo-marrom.png" alt="Aritana" style={{ width: 130 }} />
        <div style={{ textAlign: 'right' }}><h2 style={{ margin: 0 }}>Crédito de peças</h2><div>{dataHora(c.criadoEm)}</div></div>
      </div>
      <p><b>{c.pessoa}</b>{c.documento && ` · ${c.documento}`}</p>
      <p>{c.descricao}</p>
      {itens.length > 0 && (
        <table>
          <thead><tr><th>Peça</th><th>Ref.</th><th className="num">Qtd.</th><th className="num">Etiqueta</th><th className="num">Total</th></tr></thead>
          <tbody>
            {itens.map((i, k) => <tr key={k}><td>{i.descricao}<div style={{ color: '#777', fontSize: '0.9em' }}>{i.codigoBarras ?? ''}</div></td><td>{i.referencia ?? '—'}</td><td className="num">{i.quantidade}</td><td className="num">{reais(i.preco)}</td><td className="num">{reais(i.preco * i.quantidade)}</td></tr>)}
          </tbody>
        </table>
      )}
      <table style={{ marginTop: 8, maxWidth: 340, marginLeft: 'auto' }}><tbody>
        {itens.length > 0 && <tr><td>Peças pela etiqueta</td><td className="num">{reais(itens.reduce((a, i) => a + i.preco * i.quantidade, 0))}</td></tr>}
        <tr><th>Crédito gerado</th><th className="num">{reais(c.valor)}</th></tr>
        <tr><td>Saldo de crédito hoje</td><td className="num">{reais(c.saldo)}</td></tr>
      </tbody></table>
      <p style={{ marginTop: 16, fontSize: 12 }}>O crédito é descontado no próximo acerto ou na próxima compra.</p>
    </Folha>
  );
}
