-- Voraussetzung: separat eingerichtete Rolle vam09_app ohne Administratorrechte.
-- Als Schemaeigentümer ausführen. Zugangsdaten gehören nicht in diese Datei.
BEGIN;

SET LOCAL lock_timeout = '5s';

GRANT USAGE ON SCHEMA public TO vam09_app;
GRANT SELECT, INSERT, UPDATE ON public.bookings TO vam09_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
    public.slots, public.booking_withdrawals, public.admin_sessions,
    public.public_mail_jobs, public.booking_admin_mail_jobs
TO vam09_app;
GRANT SELECT, UPDATE ON
    public.booking_settings, public.booking_request_reminders, public.withdrawal_reminders
TO vam09_app;
GRANT SELECT, UPDATE (id) ON public.public_mail_budget TO vam09_app;
GRANT SELECT, INSERT, DELETE ON public.public_mail_attempts TO vam09_app;

ALTER ROLE vam09_app SET search_path = pg_catalog, public;

COMMIT;
