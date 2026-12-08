CREATE TABLE "cobranca_wide" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"titulo_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"numero" text NOT NULL,
	"valor" integer NOT NULL,
	"status" text DEFAULT 'enviado' NOT NULL,
	"enviado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"baixado_em" timestamp with time zone,
	"erro_baixa" text,
	"usuario_id" uuid
);
--> statement-breakpoint
ALTER TABLE "cobranca_wide" ADD CONSTRAINT "cobranca_wide_titulo_id_titulos_id_fk" FOREIGN KEY ("titulo_id") REFERENCES "public"."titulos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobranca_wide" ADD CONSTRAINT "cobranca_wide_pessoa_id_pessoas_id_fk" FOREIGN KEY ("pessoa_id") REFERENCES "public"."pessoas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobranca_wide" ADD CONSTRAINT "cobranca_wide_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cobranca_wide_titulo_idx" ON "cobranca_wide" USING btree ("titulo_id");