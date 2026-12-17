import { useEffect, useRef, useState } from 'react';
import { api, ErroApi } from '../api';
import { reais } from '../formato';
import { BuscaPeca, type PecaSugerida } from './BuscaPeca';
import { FotoPeca, LinhaFiltro, useFiltroColunas } from './Peca';

export interface ItemLido {
  produtoId: string;
  precoAtacado?: number | null;
  codigoBarras: string;
  referencia: string;
  descricao: string;
  foto?: string | null;
  preco: number;
  custo: number;
  quantidade: number;
}

const COLUNAS = { codigo: (i: ItemLido) => i.codigoBarras, ref: (i: ItemLido) => i.referencia, descricao: (i: ItemLido) => i.descricao, preco: (i: ItemLido) => i.preco / 100, qtd: (i: ItemLido) => i.quantidade, total: (i: ItemLido) => (i.preco * i.quantidade) / 100 };
const NUMERICAS = ['preco', 'qtd', 'total'];

/**
 * Campo do leitor de código de barras: a peça é bipada (o leitor "digita" o código e aperta Enter)
 * e entra na lista. Bipar o mesmo código de novo soma a quantidade.
 */
/** Toquezinho de erro (dois bipes graves) para quem está bipando sem olhar a tela. */
function bipeDeErro() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [0, 0.22].forEach((t) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'square';
      o.frequency.value = 330;
      g.gain.setValueAtTime(0.15, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.18);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t);
      o.stop(ctx.currentTime + t + 0.2);
    });
    setTimeout(() => void ctx.close(), 800);
  } catch {
    /* sem som: o aviso na tela já basta */
  }
}

export function Leitor({ itens, mudar, editavelQtd = true, usarAtacado = false, localId, opcoes, exigirSaldo = false, buscarTodas = false }: { itens: ItemLido[]; mudar: (i: ItemLido[]) => void; editavelQtd?: boolean; usarAtacado?: boolean; /** Procura pela descrição só o que tem saldo neste local. */ localId?: string; /** Procura pela descrição só nesta lista (ex.: peças da maleta). */ opcoes?: PecaSugerida[]; /** Recusa na hora (com aviso sonoro) a peça sem estoque no local. */ exigirSaldo?: boolean; /** Na busca pelo nome, mostra também as peças sem saldo no local. */ buscarTodas?: boolean }) {
  const precoDe = (i: ItemLido) => (usarAtacado ? i.precoAtacado ?? i.preco : i.preco);
  const [erro, setErro] = useState<string | null>(null);
  const [ultimo, setUltimo] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const tabela = useFiltroColunas(itens, COLUNAS, NUMERICAS);
  // Lista esvaziou (registrou a entrada, finalizou a venda…): cursor de volta no leitor para a próxima peça.
  const tinha = useRef(itens.length);
  useEffect(() => {
    if (tinha.current > 0 && itens.length === 0) ref.current?.focus();
    tinha.current = itens.length;
  }, [itens.length]);

  async function ler(c: string) {
    if (!c) return;
    setErro(null);
    try {
      const checar = exigirSaldo && localId;
      const p = await api<{ id: string; codigoBarras: string; referencia: string; descricao: string; preco: number; precoAtacado: number | null; custo: number; ativo: boolean; fotos?: string[] | null; saldo?: number }>(`/produtos/codigo/${encodeURIComponent(c)}${checar ? `?localId=${localId}` : ''}`);
      if (!p.ativo) throw new Error(`${p.descricao} está inativo.`);
      const existe = itens.find((i) => i.produtoId === p.id);
      if (checar && typeof p.saldo === 'number' && (existe?.quantidade ?? 0) + 1 > p.saldo) {
        throw new Error(p.saldo <= 0 ? `${p.descricao} (${p.codigoBarras}) está SEM ESTOQUE neste local. Não entrou na lista.` : `${p.descricao} (${p.codigoBarras}): só tem ${p.saldo} no estoque e já está${p.saldo > 1 ? 'm' : ''} na lista. Não entrou de novo.`);
      }
      mudar(existe ? itens.map((i) => (i.produtoId === p.id ? { ...i, quantidade: i.quantidade + 1 } : i)) : [{ produtoId: p.id, codigoBarras: p.codigoBarras, referencia: p.referencia, descricao: p.descricao, foto: p.fotos?.[0] ?? null, preco: p.preco, precoAtacado: p.precoAtacado, custo: p.custo, quantidade: 1 }, ...itens]);
      setUltimo(p.descricao);
    } catch (e) {
      setErro(e instanceof ErroApi ? e.dados.mensagem ?? 'Erro' : (e as Error).message);
      bipeDeErro();
    } finally {
      ref.current?.focus();
    }
  }

  const total = itens.reduce((a, i) => a + precoDe(i) * i.quantidade, 0);
  const pecas = itens.reduce((a, i) => a + i.quantidade, 0);

  return (
    <div className="coluna">
      <BuscaPeca entradaRef={ref} aoCodigo={ler} aoEscolher={(p) => ler(p.codigoBarras)} localId={localId} mostrarSemSaldo={buscarTodas} opcoes={opcoes} />
      {erro && <div className="aviso erro">{erro}</div>}
      {!erro && ultimo && <div className="muted">Última peça: <b>{ultimo}</b></div>}
      {itens.length > 0 && (
        /* No celular: um cartão por peça, com + e − na quantidade. */
        <div className="leitor-cartoes">
          {itens.map((i) => (
            <div key={i.produtoId} className="leitor-cartao">
              <FotoPeca src={i.foto} alt={i.descricao} tamanho={52} />
              <div className="leitor-info">
                <b>{i.descricao}</b>
                <span className="muted">{i.codigoBarras}{i.referencia && i.referencia !== i.codigoBarras ? ` · ${i.referencia}` : ''}</span>
                <span>{reais(precoDe(i))}{i.quantidade > 1 ? ` × ${i.quantidade} = ${reais(precoDe(i) * i.quantidade)}` : ''}</span>
              </div>
              <div className="leitor-acoes">
                {editavelQtd && (
                  <div className="leitor-qtd">
                    <button type="button" aria-label="Menos" onClick={() => mudar(i.quantidade > 1 ? itens.map((x) => (x.produtoId === i.produtoId ? { ...x, quantidade: x.quantidade - 1 } : x)) : itens.filter((x) => x.produtoId !== i.produtoId))}>−</button>
                    <span>{i.quantidade}</span>
                    <button type="button" aria-label="Mais" onClick={() => mudar(itens.map((x) => (x.produtoId === i.produtoId ? { ...x, quantidade: x.quantidade + 1 } : x)))}>+</button>
                  </div>
                )}
                <button type="button" className="leitor-tirar" onClick={() => mudar(itens.filter((x) => x.produtoId !== i.produtoId))}>Tirar</button>
              </div>
            </div>
          ))}
          <div className="resumo-linha"><span>{pecas} peça(s)</span><b>{reais(total)}</b></div>
        </div>
      )}
      {itens.length > 0 && (
        <table className="tabela leitor-tabela">
          <thead>
            <tr><th></th><th>Código</th><th>Ref.</th><th>Descrição</th><th className="num">Preço</th><th className="num">Qtd.</th><th className="num">Total</th><th></th></tr>
            {itens.length > 1 && <LinhaFiltro celulas={[null, 'codigo', 'ref', 'descricao', 'preco', 'qtd', 'total', null]} numericas={NUMERICAS} filtro={tabela.filtro} setFiltro={tabela.setFiltro} ordem={tabela.ordem} ordenar={tabela.ordenar} />}
          </thead>
          <tbody>
            {tabela.filtrados.map((i) => (
              <tr key={i.produtoId}>
                <td><FotoPeca src={i.foto} alt={i.descricao} /></td>
                <td className="muted">{i.codigoBarras}</td>
                <td>{i.referencia}</td>
                <td>{i.descricao}</td>
                <td className="num">{reais(precoDe(i))}</td>
                <td className="num">
                  {editavelQtd ? <input type="number" min={1} value={i.quantidade} onChange={(e) => mudar(itens.map((x) => (x.produtoId === i.produtoId ? { ...x, quantidade: Math.max(1, Number(e.target.value) || 1) } : x)))} /> : i.quantidade}
                </td>
                <td className="num">{reais(precoDe(i) * i.quantidade)}</td>
                <td><button type="button" className="botao perigo pequeno" onClick={() => mudar(itens.filter((x) => x.produtoId !== i.produtoId))}>Tirar</button></td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={5}>Total{tabela.ativo ? ` (todas as ${itens.length} linhas, não só as filtradas)` : ''}</td><td className="num">{pecas}</td><td className="num">{reais(total)}</td><td></td></tr></tfoot>
        </table>
      )}
    </div>
  );
}
