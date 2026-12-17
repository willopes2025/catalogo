-- Caixa retroativo: aberto depois, para lançar as vendas de um dia que já passou.
ALTER TABLE "caixas" ADD COLUMN IF NOT EXISTS "data_retroativa" date;
