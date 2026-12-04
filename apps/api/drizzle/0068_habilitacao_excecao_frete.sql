ALTER TABLE "habilitacoes" ADD COLUMN "excecao_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "habilitacoes" ADD COLUMN "excecao_por" uuid;--> statement-breakpoint
ALTER TABLE "habilitacoes" ADD COLUMN "excecao_motivo" text;--> statement-breakpoint
ALTER TABLE "vendas" ADD COLUMN "frete" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "habilitacoes" ADD CONSTRAINT "habilitacoes_excecao_por_usuarios_id_fk" FOREIGN KEY ("excecao_por") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;