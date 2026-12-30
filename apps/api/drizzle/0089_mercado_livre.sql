CREATE TABLE IF NOT EXISTS "ml_anuncios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"produto_id" uuid NOT NULL REFERENCES "produtos"("id") ON DELETE cascade,
	"item_id" text,
	"status" text DEFAULT 'rascunho' NOT NULL,
	"link" text,
	"categoria_id" text,
	"categoria_nome" text,
	"atributos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"quantidade_enviada" integer,
	"preco_enviado" integer,
	"erro" text,
	"publicado_em" timestamp with time zone,
	"sincronizado_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ml_anuncios_produto_uq" ON "ml_anuncios" ("produto_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ml_anuncios_item_uq" ON "ml_anuncios" ("item_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ml_pedidos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chave" text NOT NULL,
	"pedidos_ml" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text NOT NULL,
	"comprador" text,
	"billing_id" text,
	"itens" jsonb NOT NULL,
	"total" integer NOT NULL,
	"tarifa" integer DEFAULT 0 NOT NULL,
	"envio_id" text,
	"envio_status" text,
	"envio_substatus" text,
	"venda_id" uuid REFERENCES "vendas"("id") ON DELETE set null,
	"lancando" boolean DEFAULT false NOT NULL,
	"erro" text,
	"nota_enviada_em" timestamp with time zone,
	"nota_erro" text,
	"nota_tentativas" integer DEFAULT 0 NOT NULL,
	"comprado_em" timestamp with time zone NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ml_pedidos_chave_uq" ON "ml_pedidos" ("chave");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ml_pedidos_venda_idx" ON "ml_pedidos" ("venda_id");
