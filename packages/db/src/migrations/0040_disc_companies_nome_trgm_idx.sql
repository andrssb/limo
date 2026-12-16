-- Descobrir: busca pelo nome da empresa (nome fantasia + razão social, sem acento),
-- só ATIVAS. Na base cheia leva ~45 min e ~860 MB: em produção foi criado à mão
-- com CREATE INDEX CONCURRENTLY em 16/12/2026.
CREATE INDEX IF NOT EXISTS disc_companies_nome_trgm_idx ON disc_companies
  USING gin ((translate(lower(coalesce(trade_name,'') || ' ' || legal_name), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')) gin_trgm_ops)
  WHERE registration_status = 'ATIVA';
