CREATE TABLE "loja_pedidos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"numero" serial NOT NULL,
	"token" text NOT NULL,
	"cliente_nome" text NOT NULL,
	"cliente_telefone" text NOT NULL,
	"cliente_email" text,
	"cliente_cidade" text,
	"entrega" text DEFAULT 'combinar' NOT NULL,
	"endereco" text,
	"observacao" text,
	"itens" jsonb NOT NULL,
	"total" integer NOT NULL,
	"status" text DEFAULT 'novo' NOT NULL,
	"reserva_ate" timestamp with time zone NOT NULL,
	"venda_id" uuid,
	"lead_id" uuid,
	"motivo_cancelamento" text,
	"origem_utm" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"confirmado_em" timestamp with time zone,
	"faturado_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loja_pedidos_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "loja_vistas" (
	"produto_id" uuid PRIMARY KEY NOT NULL,
	"visitas" integer DEFAULT 0 NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "produtos" ADD COLUMN "catalogo_alterado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "produtos" ADD COLUMN "catalogo_alterado_por" uuid;--> statement-breakpoint
ALTER TABLE "loja_pedidos" ADD CONSTRAINT "loja_pedidos_venda_id_vendas_id_fk" FOREIGN KEY ("venda_id") REFERENCES "public"."vendas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loja_pedidos" ADD CONSTRAINT "loja_pedidos_lead_id_crm_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loja_vistas" ADD CONSTRAINT "loja_vistas_produto_id_produtos_id_fk" FOREIGN KEY ("produto_id") REFERENCES "public"."produtos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loja_pedidos_status_idx" ON "loja_pedidos" USING btree ("status","criado_em");