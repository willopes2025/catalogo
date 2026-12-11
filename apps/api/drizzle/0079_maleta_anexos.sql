CREATE TABLE IF NOT EXISTS "maleta_anexos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"maleta_id" uuid NOT NULL REFERENCES "maletas"("id") ON DELETE cascade,
	"pessoa_id" uuid NOT NULL REFERENCES "pessoas"("id") ON DELETE cascade,
	"tipo" text NOT NULL,
	"arquivo" text NOT NULL,
	"nome" text NOT NULL,
	"mime" text NOT NULL,
	"tamanho" integer NOT NULL,
	"usuario_id" uuid REFERENCES "usuarios"("id") ON DELETE set null,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "maleta_anexos_pessoa_idx" ON "maleta_anexos" ("pessoa_id");
