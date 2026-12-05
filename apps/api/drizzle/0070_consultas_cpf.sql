CREATE TABLE "consultas_cpf" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cpf" text NOT NULL,
	"protocolo" text,
	"dados" jsonb NOT NULL,
	"bruto" jsonb,
	"usuario_id" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "consultas_cpf" ADD CONSTRAINT "consultas_cpf_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "consultas_cpf_cpf_idx" ON "consultas_cpf" USING btree ("cpf");