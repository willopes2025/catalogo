CREATE TABLE IF NOT EXISTS "freelancers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"nome" text NOT NULL,
	"cpf" text,
	"telefone" text,
	"email" text,
	"cidade" text,
	"tipo_chave_pix" text,
	"chave_pix" text,
	"titular_pix" text,
	"banco" text,
	"observacao" text,
	"ativo" boolean DEFAULT true NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "vendas" ADD COLUMN IF NOT EXISTS "freelancer_id" uuid REFERENCES "freelancers"("id") ON DELETE set null;
