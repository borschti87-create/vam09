const hour = 60 * 60 * 1000;
const recipientLimit = 5;
const globalLimit = 60;

export const publicMailSchema = `
    CREATE TABLE IF NOT EXISTS public_mail_jobs (
        kind text NOT NULL CHECK (kind IN ('booking', 'request', 'withdrawal-receipt', 'withdrawal-team')),
        object_id uuid NOT NULL,
        next_attempt_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP + INTERVAL '72 hours',
        PRIMARY KEY (kind, object_id)
    );
    CREATE INDEX IF NOT EXISTS public_mail_jobs_due ON public_mail_jobs(next_attempt_at);
    CREATE TABLE IF NOT EXISTS public_mail_budget (id smallint PRIMARY KEY CHECK (id = 1));
    INSERT INTO public_mail_budget VALUES (1) ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS public_mail_attempts (
        recipient_hash text NOT NULL,
        attempted_at timestamptz NOT NULL
    );
    CREATE INDEX IF NOT EXISTS public_mail_attempts_age ON public_mail_attempts(attempted_at);
`;

export async function enqueuePublicMail(client, kind, id) {
    await client.query('INSERT INTO public_mail_jobs (kind, object_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [kind, id]);
}

export async function reservePublicMailAttempt(transaction, { kind, id }, recipientHash, now = new Date()) {
    const nowIso = now.toISOString();
    return transaction(async client => {
        await client.query('SELECT id FROM public_mail_budget WHERE id=1 FOR UPDATE');
        const { rows } = await client.query(`SELECT 1 FROM public_mail_jobs
            WHERE kind=$1 AND object_id=$2 AND next_attempt_at <= $3 AND expires_at > $3 FOR UPDATE`, [kind, id, nowIso]);
        if (!rows.length) return false;

        const { rows: [budget] } = await client.query(`
            SELECT COUNT(*)::int AS global_count, MIN(attempted_at) AS global_oldest,
                   COUNT(*) FILTER (WHERE recipient_hash=$1 AND attempted_at > $2::timestamptz - INTERVAL '1 hour')::int AS recipient_count,
                   MIN(attempted_at) FILTER (WHERE recipient_hash=$1 AND attempted_at > $2::timestamptz - INTERVAL '1 hour') AS recipient_oldest
            FROM public_mail_attempts WHERE attempted_at > $2::timestamptz - INTERVAL '24 hours'
        `, [recipientHash, nowIso]);
        const globalDue = budget.global_count >= globalLimit ? new Date(budget.global_oldest).getTime() + 24 * hour : 0;
        const recipientDue = budget.recipient_count >= recipientLimit ? new Date(budget.recipient_oldest).getTime() + hour : 0;
        const blockedUntil = Math.max(globalDue, recipientDue);
        if (blockedUntil > now.getTime()) {
            await client.query('UPDATE public_mail_jobs SET next_attempt_at=$3 WHERE kind=$1 AND object_id=$2',
                [kind, id, new Date(blockedUntil).toISOString()]);
            return false;
        }

        await client.query(`UPDATE public_mail_jobs
            SET next_attempt_at=$3::timestamptz + INTERVAL '15 minutes',
                expires_at=LEAST(expires_at, $3::timestamptz + INTERVAL '23 hours')
            WHERE kind=$1 AND object_id=$2`, [kind, id, nowIso]);
        await client.query('INSERT INTO public_mail_attempts (recipient_hash, attempted_at) VALUES ($1, $2)', [recipientHash, nowIso]);
        return true;
    });
}
