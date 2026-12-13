ALTER TABLE "vendas" ADD COLUMN IF NOT EXISTS "cadastrado_por" uuid REFERENCES "usuarios"("id") ON DELETE set null;--> statement-breakpoint
UPDATE "vendas" SET "cadastrado_por" = "vendedor_id" WHERE "cadastrado_por" IS NULL;--> statement-breakpoint
ALTER TABLE "venda_pagamentos" ADD COLUMN IF NOT EXISTS "conta_id" uuid REFERENCES "contas"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "venda_pagamentos" ADD COLUMN IF NOT EXISTS "bandeira" text;
--> statement-breakpoint
ALTER TABLE "freelancers" ADD COLUMN IF NOT EXISTS "comissao_pb" integer;
