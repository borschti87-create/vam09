-- Vor der Aktivierung von ADMIN_TOTP_REQUIRED als Datenbankbetreiber anwenden.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.admin_totp_usage (
    factor_id text PRIMARY KEY,
    last_step bigint NOT NULL CHECK (last_step >= 0)
);

GRANT SELECT, INSERT, UPDATE ON public.admin_totp_usage TO vam09_app;

COMMIT;
