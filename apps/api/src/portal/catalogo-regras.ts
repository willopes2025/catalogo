import { SQL, sql } from 'drizzle-orm';
import { locaisEstoque, pedidosPecas, produtos, saldos } from '../db/schema';

/** Regras que montam o catálogo de onde as revendedoras pedem peças (Configurações › App da consultora). */
export interface RegrasCatalogo {
  estoqueMinimo: number;
  categoriasOcultas: string[];
  exigeFoto: boolean;
  cadastradoDesde: string | null;
  cadastradoAte: string | null;
  precoMinimo: number | null;
  precoMaximo: number | null;
}

/** Peças já pedidas por revendedoras e ainda aguardando a Aritana: ficam separadas para elas (o "carrinho"). */
export const reservadoEmPedidos = sql<number>`coalesce((select sum((i->>'quantidade')::int) from ${pedidosPecas} pp, jsonb_array_elements(pp.itens) i where pp.status = 'novo' and i->>'produtoId' = ${produtos.id}::text),0)::int`;

/** Estoque físico da matriz (depósitos, fora a área de avarias). */
export const estoqueMatriz = sql<number>`coalesce((select sum(s.quantidade) from ${saldos} s join ${locaisEstoque} l on l.id = s.local_id where s.produto_id = ${produtos.id} and l.tipo = 'deposito' and l.nome <> 'Avarias e garantia'),0)::int`;

/** O que uma revendedora ainda pode pedir: estoque da matriz menos o que já está separado em pedidos aguardando. */
export const disponivelParaPedido = sql<number>`(${estoqueMatriz} - ${reservadoEmPedidos})::int`;

/** Condições do catálogo (peça ativa, liberada, com o mínimo em estoque e dentro das regras escolhidas). */
export function filtrosCatalogo(r: RegrasCatalogo): SQL[] {
  const f: SQL[] = [sql`${produtos.ativo} = true`, sql`${produtos.exibeCatalogo} = true`, sql`${disponivelParaPedido} >= ${Math.max(1, r.estoqueMinimo || 1)}`];
  if (r.categoriasOcultas.length) f.push(sql`(${produtos.categoriaId} is null or ${produtos.categoriaId} not in (${sql.join(r.categoriasOcultas.map((c) => sql`${c}::uuid`), sql`, `)}))`);
  if (r.exigeFoto) f.push(sql`jsonb_array_length(${produtos.fotos}) > 0`);
  if (r.cadastradoDesde) f.push(sql`${produtos.criadoEm} >= ${r.cadastradoDesde}::date`);
  if (r.cadastradoAte) f.push(sql`${produtos.criadoEm} < (${r.cadastradoAte}::date + 1)`);
  if (r.precoMinimo != null) f.push(sql`${produtos.preco} >= ${r.precoMinimo}`);
  if (r.precoMaximo != null) f.push(sql`${produtos.preco} <= ${r.precoMaximo}`);
  return f;
}
