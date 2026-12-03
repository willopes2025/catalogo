CREATE TABLE "habilitacao_documentos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"item" text NOT NULL,
	"arquivo" text NOT NULL,
	"nome_arquivo" text NOT NULL,
	"mime" text NOT NULL,
	"tamanho" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'enviado' NOT NULL,
	"motivo" text,
	"origem" text DEFAULT 'equipe' NOT NULL,
	"usuario_id" uuid,
	"conferido_por" uuid,
	"conferido_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "habilitacao_referencias" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"telefone" text NOT NULL,
	"relacao" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "habilitacoes" (
	"lead_id" uuid PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"modelo_trabalho" text,
	"comercial_por" uuid,
	"comercial_em" timestamp with time zone,
	"final_por" uuid,
	"final_em" timestamp with time zone,
	"contrato_id" uuid,
	"lembretes" integer DEFAULT 0 NOT NULL,
	"ultimo_lembrete_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "habilitacoes_token_unique" UNIQUE("token")
);
--> statement-breakpoint
ALTER TABLE "habilitacao_documentos" ADD CONSTRAINT "habilitacao_documentos_lead_id_crm_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "habilitacao_documentos" ADD CONSTRAINT "habilitacao_documentos_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "habilitacao_documentos" ADD CONSTRAINT "habilitacao_documentos_conferido_por_usuarios_id_fk" FOREIGN KEY ("conferido_por") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "habilitacao_referencias" ADD CONSTRAINT "habilitacao_referencias_lead_id_crm_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "habilitacoes" ADD CONSTRAINT "habilitacoes_lead_id_crm_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "habilitacoes" ADD CONSTRAINT "habilitacoes_comercial_por_usuarios_id_fk" FOREIGN KEY ("comercial_por") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "habilitacoes" ADD CONSTRAINT "habilitacoes_final_por_usuarios_id_fk" FOREIGN KEY ("final_por") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "habilitacao_documentos_lead_idx" ON "habilitacao_documentos" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "habilitacao_referencias_lead_idx" ON "habilitacao_referencias" USING btree ("lead_id");--> statement-breakpoint
-- Recrutamento: novas etapas da habilitação (aprovação comercial, contrato, aprovação final e desistência), na ordem certa.
UPDATE "crm_etapas" SET "ordem" = "ordem" * 10 WHERE "funil_id" IN (SELECT "id" FROM "crm_funis" WHERE "tipo" = 'recrutamento');--> statement-breakpoint
INSERT INTO "crm_etapas" ("funil_id", "nome", "cor", "ordem", "tipo", "chave")
SELECT f."id", 'Aprovação comercial', '#b08a4f', COALESCE((SELECT e."ordem" FROM "crm_etapas" e WHERE e."funil_id" = f."id" AND e."chave" = 'entrevista' LIMIT 1), 30) + 5, 'aberta', 'aprovacao_comercial'
FROM "crm_funis" f WHERE f."tipo" = 'recrutamento' AND NOT EXISTS (SELECT 1 FROM "crm_etapas" e WHERE e."funil_id" = f."id" AND e."chave" = 'aprovacao_comercial');--> statement-breakpoint
UPDATE "crm_etapas" SET "nome" = 'Documentação' WHERE "chave" = 'documentos' AND "nome" = 'Documentos' AND "funil_id" IN (SELECT "id" FROM "crm_funis" WHERE "tipo" = 'recrutamento');--> statement-breakpoint
INSERT INTO "crm_etapas" ("funil_id", "nome", "cor", "ordem", "tipo", "chave")
SELECT f."id", 'Contrato para assinatura', '#8a6d9c', COALESCE((SELECT e."ordem" FROM "crm_etapas" e WHERE e."funil_id" = f."id" AND e."chave" = 'documentos' LIMIT 1), 40) + 3, 'aberta', 'contrato'
FROM "crm_funis" f WHERE f."tipo" = 'recrutamento' AND NOT EXISTS (SELECT 1 FROM "crm_etapas" e WHERE e."funil_id" = f."id" AND e."chave" = 'contrato');--> statement-breakpoint
INSERT INTO "crm_etapas" ("funil_id", "nome", "cor", "ordem", "tipo", "chave")
SELECT f."id", 'Aprovação final', '#5a7d9a', COALESCE((SELECT e."ordem" FROM "crm_etapas" e WHERE e."funil_id" = f."id" AND e."chave" = 'documentos' LIMIT 1), 40) + 6, 'aberta', 'aprovacao_final'
FROM "crm_funis" f WHERE f."tipo" = 'recrutamento' AND NOT EXISTS (SELECT 1 FROM "crm_etapas" e WHERE e."funil_id" = f."id" AND e."chave" = 'aprovacao_final');--> statement-breakpoint
UPDATE "crm_etapas" SET "nome" = 'Aprovada · liberada para pedido' WHERE "chave" = 'aprovada' AND "nome" = 'Aprovada' AND "funil_id" IN (SELECT "id" FROM "crm_funis" WHERE "tipo" = 'recrutamento');--> statement-breakpoint
INSERT INTO "crm_etapas" ("funil_id", "nome", "cor", "ordem", "tipo", "chave")
SELECT f."id", 'Desistência', '#c08a3e', COALESCE((SELECT max(e."ordem") FROM "crm_etapas" e WHERE e."funil_id" = f."id"), 60) + 10, 'perdido', 'desistencia'
FROM "crm_funis" f WHERE f."tipo" = 'recrutamento' AND NOT EXISTS (SELECT 1 FROM "crm_etapas" e WHERE e."funil_id" = f."id" AND e."chave" = 'desistencia');
