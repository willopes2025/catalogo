ALTER TABLE "crm_gatilhos" ADD COLUMN "envio_inicio" text;--> statement-breakpoint
ALTER TABLE "crm_gatilhos" ADD COLUMN "envio_fim" text;--> statement-breakpoint
ALTER TABLE "crm_gatilhos" ADD COLUMN "envio_dias" integer[] DEFAULT '{0,1,2,3,4,5,6}'::int[] NOT NULL;