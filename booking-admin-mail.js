export const adminMailSchema = `
    CREATE TABLE IF NOT EXISTS booking_admin_mail_jobs (
        booking_id uuid NOT NULL REFERENCES bookings(id),
        kind text NOT NULL CHECK (kind IN ('decision', 'payment')),
        next_attempt_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP + INTERVAL '23 hours',
        PRIMARY KEY (booking_id, kind)
    );
    CREATE INDEX IF NOT EXISTS booking_admin_mail_jobs_due ON booking_admin_mail_jobs(next_attempt_at);
`;

export async function enqueueAdminMail(client, id, kind, replace) {
    await client.query(`
        INSERT INTO booking_admin_mail_jobs (booking_id, kind) VALUES ($1, $2)
        ON CONFLICT (booking_id, kind) DO UPDATE SET
            next_attempt_at=EXCLUDED.next_attempt_at, expires_at=EXCLUDED.expires_at
        WHERE $3 OR booking_admin_mail_jobs.expires_at <= CURRENT_TIMESTAMP
    `, [id, kind, replace]);
}

export async function deleteAdminMail(client, id, kind) {
    await client.query('DELETE FROM booking_admin_mail_jobs WHERE booking_id=$1 AND kind=$2', [id, kind]);
}

export function adminMailSent(booking, kind) {
    if (kind === 'payment') return booking.payment_email_sent;
    if (booking.cancelled && booking.approval_status !== 'rejected') return booking.cancellation_email_sent;
    return booking.email_sent;
}

export async function deliverAdminMail(transaction, id, kind, force, send) {
    return transaction(async client => {
        // Zustandsänderung und Versand nehmen dieselbe Buchungssperre in derselben Reihenfolge.
        const { rows: [booking] } = await client.query(
            'SELECT *, day::text AS day FROM bookings WHERE id=$1 FOR UPDATE SKIP LOCKED', [id]);
        if (!booking) return false;

        const payment = kind === 'payment';
        const alreadySent = adminMailSent(booking, kind);
        if (!booking.email || booking.contact_deleted_at || booking.approval_status === 'pending' ||
            (payment && (!booking.paid || booking.cancelled)) || alreadySent) {
            await deleteAdminMail(client, id, kind);
            return Boolean(alreadySent);
        }

        const { rows } = await client.query(`
            SELECT 1 FROM booking_admin_mail_jobs
            WHERE booking_id=$1 AND kind=$2 AND expires_at > CURRENT_TIMESTAMP
              AND ($3 OR next_attempt_at <= CURRENT_TIMESTAMP)
              AND ($2 <> 'payment' OR NOT EXISTS (
                  SELECT 1 FROM booking_admin_mail_jobs
                  WHERE booking_id=$1 AND kind='decision' AND expires_at > CURRENT_TIMESTAMP
              ))
        `, [id, kind, force]);
        if (!rows.length) return false;

        if (await send(client, booking)) {
            await deleteAdminMail(client, id, kind);
            return true;
        }

        await client.query(`UPDATE booking_admin_mail_jobs
            SET next_attempt_at=CURRENT_TIMESTAMP + INTERVAL '5 minutes'
            WHERE booking_id=$1 AND kind=$2`, [id, kind]);
        return false;
    });
}
