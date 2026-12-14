-- "Minha mesa" vira um módulo próprio nas permissões; quem já via pelo "Início" continua vendo.
UPDATE "grupos" SET "permissoes" = "permissoes" || jsonb_build_object('mesa', "permissoes"->'inicio') WHERE "permissoes" ? 'inicio' AND NOT ("permissoes" ? 'mesa');
