CREATE TABLE "formulario_rascunhos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"formulario_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"valores" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"aberto_em" timestamp with time zone DEFAULT now() NOT NULL,
	"vezes_aberto" integer DEFAULT 1 NOT NULL,
	"tentativa_erro" text,
	"tentativa_em" timestamp with time zone,
	"enviado_em" timestamp with time zone,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "formulario_rascunhos" ADD CONSTRAINT "formulario_rascunhos_formulario_id_formularios_id_fk" FOREIGN KEY ("formulario_id") REFERENCES "public"."formularios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "formulario_rascunhos" ADD CONSTRAINT "formulario_rascunhos_lead_id_crm_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "formulario_rascunhos_unico" ON "formulario_rascunhos" USING btree ("formulario_id","lead_id");