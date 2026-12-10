CREATE TABLE IF NOT EXISTS "pagbank_movimentos" (
	"id" text PRIMARY KEY NOT NULL,
	"data" date NOT NULL,
	"data_venda" date,
	"parcela" integer DEFAULT 1 NOT NULL,
	"total_parcelas" integer DEFAULT 1 NOT NULL,
	"bruto" integer NOT NULL,
	"liquido" integer NOT NULL,
	"meio" text NOT NULL,
	"autorizacao" text,
	"nsu" text,
	"status" text DEFAULT 'pendente' NOT NULL,
	"titulo_id" uuid REFERENCES "titulos"("id") ON DELETE set null,
	"conciliado_em" timestamp with time zone,
	"dados" jsonb NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pagbank_mov_status_idx" ON "pagbank_movimentos" ("status","data");
