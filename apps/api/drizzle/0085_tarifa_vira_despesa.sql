-- A tarifa informada na baixa (taxa da maquininha ou do banco) passa a ser uma despesa paga pela mesma conta:
-- lança a despesa das baixas antigas que só tinham a tarifa registrada (ex.: recebeu 663,73 com 19,91 de taxa).
INSERT INTO "titulos" ("empresa_id", "tipo", "descricao", "categoria", "plano_conta_id", "centro_custo_id", "valor", "vencimento", "forma_pagamento", "status", "pago_em", "valor_pago", "conta_id", "origem_tipo", "origem_id")
SELECT t."empresa_id", 'pagar',
  CASE WHEN t."forma_pagamento" IN ('credito', 'debito') THEN 'Taxa da maquininha · ' ELSE 'Tarifa · ' END || t."descricao",
  CASE WHEN t."forma_pagamento" IN ('credito', 'debito') THEN 'Taxas de cartão' ELSE 'Tarifas bancárias' END,
  CASE WHEN t."forma_pagamento" IN ('credito', 'debito') THEN (SELECT "id" FROM "plano_contas" WHERE "chave" = 'taxas_cartao' LIMIT 1) ELSE NULL END,
  t."centro_custo_id", t."tarifa", t."pago_em", 'debito_em_conta', 'pago', t."pago_em", t."tarifa", t."conta_id", 'tarifa_baixa', t."id"
FROM "titulos" t
WHERE t."status" = 'pago' AND t."tarifa" > 0 AND t."pago_em" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "titulos" x WHERE x."origem_tipo" = 'tarifa_baixa' AND x."origem_id" = t."id" AND x."status" <> 'cancelado');
