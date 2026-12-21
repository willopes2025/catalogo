-- Maquininhas viram cadastro próprio (conta, prazos e taxas de cada uma), no lugar da lista separada por vírgula.
CREATE TABLE IF NOT EXISTS "maquininhas" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "nome" text NOT NULL,
  "ativo" boolean DEFAULT true NOT NULL,
  "conta_id" uuid REFERENCES "contas"("id"),
  "taxa_debito_pb" integer DEFAULT 0 NOT NULL,
  "prazo_debito_dias" integer DEFAULT 1 NOT NULL,
  "taxa_pix_pb" integer DEFAULT 0 NOT NULL,
  "antecipacao" boolean DEFAULT false NOT NULL,
  "prazo_credito_dias" integer DEFAULT 30 NOT NULL,
  "prazo_antecipacao_dias" integer DEFAULT 1 NOT NULL,
  "taxas_credito_pb" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "taxas_antecipado_pb" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "observacao" text,
  "criado_em" timestamp with time zone DEFAULT now() NOT NULL,
  "atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "maquininhas_nome_uq" ON "maquininhas" (lower("nome"));
--> statement-breakpoint
-- Traz as que estavam na lista (ou as de sempre) e as que já aparecem nas vendas, com os prazos que valiam; taxas zeradas para preencher.
INSERT INTO "maquininhas" ("nome", "prazo_debito_dias", "prazo_credito_dias", "conta_id")
SELECT n.nome,
  coalesce((SELECT (valor->>'prazoDebitoDias')::int FROM "configuracoes" WHERE "chave" = 'regras_venda'), 1),
  coalesce((SELECT (valor->>'prazoCreditoDias')::int FROM "configuracoes" WHERE "chave" = 'regras_venda'), 30),
  (SELECT c."id" FROM "contas" c WHERE c."ativo" AND c."nome" ILIKE '%' || n.nome || '%' ORDER BY c."nome" LIMIT 1)
FROM (
  SELECT DISTINCT ON (lower(trim(x))) trim(x) AS nome FROM (
    SELECT jsonb_array_elements_text(coalesce((SELECT valor->'maquininhas' FROM "configuracoes" WHERE "chave" = 'regras_venda'), '["PagBank","Stone","InfinitePay"]'::jsonb)) AS x
    UNION ALL
    SELECT "maquininha" FROM "venda_pagamentos" WHERE "maquininha" IS NOT NULL AND trim("maquininha") <> ''
  ) l WHERE trim(x) <> ''
) n
ON CONFLICT DO NOTHING;
