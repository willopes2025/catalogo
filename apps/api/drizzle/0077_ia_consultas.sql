CREATE TABLE IF NOT EXISTS "ia_consultas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"numero" serial NOT NULL,
	"conversa_id" uuid NOT NULL REFERENCES "crm_conversas"("id") ON DELETE cascade,
	"canal_id" uuid NOT NULL,
	"funcao" text,
	"pergunta" text NOT NULL,
	"pergunta_cliente" text,
	"status" text DEFAULT 'aguardando' NOT NULL,
	"resposta" text,
	"respondido_por" text,
	"respondido_em" timestamp with time zone,
	"prazo" timestamp with time zone NOT NULL,
	"ids_externos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"aprendizado" text,
	"licao_id" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ia_consultas_status_idx" ON "ia_consultas" ("status","prazo");
