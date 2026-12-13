export const bookingReminderSchema = `
    CREATE TABLE IF NOT EXISTS booking_request_reminders (
        id smallint PRIMARY KEY CHECK (id = 1),
        next_attempt_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        attempt_started_at timestamptz,
        reported_count integer
    );
    INSERT INTO booking_request_reminders (id) VALUES (1) ON CONFLICT DO NOTHING;
`;

export async function remindAboutOpenBookingRequests(db, dashboardUrl, send, now = new Date()) {
    const { rows: [attempt] } = await db.query(`
        WITH pending AS (
            SELECT COUNT(*)::int AS total
            FROM bookings
            WHERE approval_status='pending' AND NOT cancelled AND contact_deleted_at IS NULL
              AND EXISTS (SELECT 1 FROM booking_request_reminders WHERE id=1 AND next_attempt_at <= $1::timestamptz)
        )
        UPDATE booking_request_reminders AS reminder
        SET next_attempt_at=$1::timestamptz + INTERVAL '1 hour',
            attempt_started_at=CASE WHEN attempt_started_at > $1::timestamptz - INTERVAL '24 hours'
                THEN attempt_started_at ELSE $1::timestamptz END,
            reported_count=CASE WHEN attempt_started_at > $1::timestamptz - INTERVAL '24 hours'
                THEN reported_count ELSE pending.total END
        FROM pending
        WHERE id=1 AND next_attempt_at <= $1::timestamptz AND pending.total > 0
        RETURNING attempt_started_at, reported_count, next_attempt_at
    `, [now.toISOString()]);
    if (!attempt) return;

    const count = attempt.reported_count;
    const body = [
        'Hallo KuH-Team,',
        '',
        count === 1 ? 'Im Buchungskalender ist noch eine Anfrage offen.' :
            `Im Buchungskalender sind noch ${count} Anfragen offen.`,
        'Bitte prüft die offenen Anfragen in der Buchungsverwaltung.',
        '',
        `Offene Anfragen öffnen: ${dashboardUrl.href}`
    ].join('\n');
    const key = `kuh-request-reminder/${dashboardUrl.hostname}/${new Date(attempt.attempt_started_at).toISOString()}`;
    const sent = await send('KuH: Offene Buchungsanfragen bearbeiten', body, key);
    if (!sent) return;

    await db.query(`
        UPDATE booking_request_reminders
        SET next_attempt_at=GREATEST(CURRENT_TIMESTAMP, $1::timestamptz) + INTERVAL '24 hours',
            attempt_started_at=NULL, reported_count=NULL
        WHERE id=1 AND next_attempt_at=$2
    `, [now.toISOString(), attempt.next_attempt_at]);
}
