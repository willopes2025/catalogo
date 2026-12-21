-- Disparo em massa com anexo (vídeo, imagem, áudio ou PDF): o texto vai como legenda.
ALTER TABLE "crm_disparos" ADD COLUMN IF NOT EXISTS "midia" jsonb;
