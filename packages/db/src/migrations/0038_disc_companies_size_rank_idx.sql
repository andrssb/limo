-- Descobrir: índice para a consulta por CNAE (4 dígitos) + porte + UF, só empresas
-- ATIVAS, com capital social no índice. Permite ordenar por porte/capital sem ler a
-- tabela de 14,5 mi de linhas (a busca nacional levava ~17s).
CREATE INDEX IF NOT EXISTS disc_companies_ativa_cnae4_size_state_idx
  ON disc_companies (left(main_cnae, 4), company_size, state) INCLUDE (capital_social, id, main_cnae)
  WHERE registration_status = 'ATIVA';
