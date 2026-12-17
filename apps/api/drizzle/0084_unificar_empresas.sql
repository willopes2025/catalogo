-- Unifica a empresa "Loja" na Matriz: era o mesmo CNPJ cadastrado duas vezes. O Caixa da loja entra no Caixa.
-- Nada é apagado: a Loja fica inativa e todos os lançamentos, vendas, contas e locais passam para a Matriz.
-- Só age quando há outra empresa ativa com o mesmo CNPJ da Matriz (em qualquer outro caso, não faz nada).
DO $$
DECLARE m uuid; l uuid; cx_m uuid; cx_l uuid;
BEGIN
  SELECT id INTO m FROM empresas WHERE tipo = 'matriz' ORDER BY criado_em LIMIT 1;
  IF m IS NULL THEN RETURN; END IF;
  -- Cada empresa ativa com o mesmo CNPJ da Matriz é a mesma empresa cadastrada duas vezes: junta na Matriz.
  FOR l IN SELECT e.id FROM empresas e WHERE e.id <> m AND e.ativo AND e.cnpj IS NOT NULL AND e.cnpj <> '' AND regexp_replace(e.cnpj, '\D', '', 'g') = (SELECT regexp_replace(cnpj, '\D', '', 'g') FROM empresas WHERE id = m) LOOP

  -- Caixa (dinheiro): o da loja entra no da Matriz.
  cx_m := NULL;
  SELECT id INTO cx_m FROM contas WHERE empresa_id = m AND tipo = 'caixa' AND ativo ORDER BY (nome = 'Caixa') DESC, nome LIMIT 1;
  FOR cx_l IN SELECT id FROM contas WHERE empresa_id = l AND tipo = 'caixa' LOOP
    IF cx_m IS NULL THEN
      UPDATE contas SET empresa_id = m, nome = 'Caixa' WHERE id = cx_l;
      cx_m := cx_l;
    ELSE
      UPDATE titulos SET conta_id = cx_m WHERE conta_id = cx_l;
      UPDATE venda_pagamentos SET conta_id = cx_m WHERE conta_id = cx_l;
      UPDATE pix_recebidos SET conta_id = cx_m WHERE conta_id = cx_l;
      UPDATE contas SET saldo_inicial = coalesce((SELECT saldo_inicial FROM contas WHERE id = cx_m), 0) + coalesce((SELECT saldo_inicial FROM contas WHERE id = cx_l), 0) WHERE id = cx_m;
      UPDATE configuracoes SET valor = replace(valor::text, cx_l::text, cx_m::text)::jsonb WHERE valor::text LIKE '%' || cx_l::text || '%';
      UPDATE contas SET ativo = false, empresa_id = m, nome = nome || ' (juntada ao Caixa)' WHERE id = cx_l;
    END IF;
  END LOOP;

  -- As demais contas da loja (se houver) passam para a Matriz.
  UPDATE contas SET empresa_id = m WHERE empresa_id = l;

  -- Tudo o que era da Loja passa a ser da Matriz.
  UPDATE locais_estoque SET empresa_id = m WHERE empresa_id = l;
  UPDATE caixas SET empresa_id = m WHERE empresa_id = l;
  UPDATE vendas SET empresa_id = m WHERE empresa_id = l;
  UPDATE titulos SET empresa_id = m WHERE empresa_id = l;
  UPDATE maletas SET empresa_id = m WHERE empresa_id = l;
  UPDATE notas_fiscais SET empresa_id = m WHERE empresa_id = l;
  UPDATE rh_funcionarios SET empresa_id = m WHERE empresa_id = l;
  UPDATE rh_registros r SET empresa_id = m WHERE empresa_id = l AND NOT EXISTS (SELECT 1 FROM rh_registros x WHERE x.empresa_id = m AND x.nsr = r.nsr);
  IF EXISTS (SELECT 1 FROM rh_ponto_empresas WHERE empresa_id = m) THEN DELETE FROM rh_ponto_empresas WHERE empresa_id = l; ELSE UPDATE rh_ponto_empresas SET empresa_id = m WHERE empresa_id = l; END IF;
  IF EXISTS (SELECT 1 FROM rh_certificados WHERE empresa_id = m) THEN DELETE FROM rh_certificados WHERE empresa_id = l; ELSE UPDATE rh_certificados SET empresa_id = m WHERE empresa_id = l; END IF;

  -- Usuários com acesso só à Loja passam a ter a Matriz.
  UPDATE usuarios SET empresas = (SELECT coalesce(jsonb_agg(DISTINCT CASE WHEN e = l::text THEN m::text ELSE e END), '[]'::jsonb) FROM jsonb_array_elements_text(empresas) e) WHERE empresas ? l::text;

  -- Configurações por empresa (ex.: contas das vendas): fica a da Matriz.
  UPDATE configuracoes SET valor = valor - l::text WHERE jsonb_typeof(valor) = 'object' AND valor ? l::text AND valor ? m::text;
  UPDATE configuracoes SET valor = replace(valor::text, l::text, m::text)::jsonb WHERE valor::text LIKE '%' || l::text || '%';

  -- A empresa "Loja" fica inativa (não é apagada: o histórico da auditoria aponta para ela).
  UPDATE empresas SET ativo = false, nome = nome || ' (unificada na Matriz)' WHERE id = l;
  UPDATE empresas SET nome = 'Aritana Semijoias' WHERE id = m AND nome LIKE '%(Matriz)%';

  IF EXISTS (SELECT 1 FROM rh_registros WHERE empresa_id = l) THEN RAISE NOTICE 'Atenção: ficaram registros de ponto na Loja com NSR repetido.'; END IF;
  RAISE NOTICE 'Unificação feita: % → Matriz %, caixa %', l, m, cx_m;
  END LOOP;
END $$;
