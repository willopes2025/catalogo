ALTER TABLE "produtos" ADD COLUMN IF NOT EXISTS "titulo_marketplace" text;--> statement-breakpoint
ALTER TABLE "produtos" ADD COLUMN IF NOT EXISTS "preco_marketplace" integer;--> statement-breakpoint
ALTER TABLE "produtos" ADD COLUMN IF NOT EXISTS "sugestao_marketplace" jsonb;--> statement-breakpoint
ALTER TABLE "produtos" ADD COLUMN IF NOT EXISTS "dados_estimados" jsonb DEFAULT '[]'::jsonb NOT NULL;
