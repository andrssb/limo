-- Descobrir: mesmo índice do 0038 com o CNPJ junto, para mostrar cada empresa uma
-- vez só (raiz do CNPJ) sem ler a tabela. Em produção entrou com a carga de dez/2026.
CREATE INDEX IF NOT EXISTS disc_companies_ativa_cnae4_size_state_v2_idx
  ON disc_companies (left(main_cnae, 4), company_size, state) INCLUDE (capital_social, id, main_cnae, cnpj)
  WHERE registration_status = 'ATIVA';
