CREATE TABLE IF NOT EXISTS "ordens_servico_itens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"os_id" uuid NOT NULL REFERENCES "ordens_servico"("id") ON DELETE cascade,
	"produto_id" uuid NOT NULL REFERENCES "produtos"("id"),
	"quantidade" integer DEFAULT 1 NOT NULL,
	"preco" integer DEFAULT 0 NOT NULL,
	"servicos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"valor" integer DEFAULT 0 NOT NULL,
	"defeito" text
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "os_itens_os_idx" ON "ordens_servico_itens" ("os_id");--> statement-breakpoint
INSERT INTO "ordens_servico_itens" ("os_id", "produto_id", "quantidade", "preco", "servicos", "valor")
SELECT o."id", o."produto_id", 1, coalesce(p."preco", 0), CASE WHEN o."servico_id" IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(o."servico_id"::text) END, o."valor"
FROM "ordens_servico" o JOIN "produtos" p ON p."id" = o."produto_id"
WHERE o."produto_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "ordens_servico_itens" i WHERE i."os_id" = o."id");--> statement-breakpoint
ALTER TABLE "maleta_itens" ADD COLUMN IF NOT EXISTS "garantia" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "creditos" ADD COLUMN IF NOT EXISTS "itens" jsonb;
--> statement-breakpoint
ALTER TABLE "mesa_participantes" ADD COLUMN IF NOT EXISTS "oculta_ate" timestamp with time zone;
