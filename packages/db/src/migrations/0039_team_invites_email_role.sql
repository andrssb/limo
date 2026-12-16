-- Convite por link e por e-mail: o convite guarda o papel que a pessoa vai ter
-- no time e, quando mandado por e-mail, o endereço (só esse e-mail aceita).
ALTER TABLE team_invites ADD COLUMN IF NOT EXISTS email varchar(320);
ALTER TABLE team_invites ADD COLUMN IF NOT EXISTS role user_role NOT NULL DEFAULT 'sdr';
ALTER TABLE team_invites ADD COLUMN IF NOT EXISTS email_sent_at timestamp;
