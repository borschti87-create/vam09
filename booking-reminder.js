const bookingReminderTable = 'booking_request_reminders';
const withdrawalReminderTable = 'withdrawal_reminders';
export const withdrawalReminderAge = "INTERVAL '168 hours'";

export const bookingReminderSchema = [bookingReminderTable, withdrawalReminderTable].map(table => `
    CREATE TABLE IF NOT EXISTS ${table} (
        id smallint PRIMARY KEY CHECK (id = 1),
        next_attempt_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        attempt_started_at timestamptz,
        reported_count integer
    );
    INSERT INTO ${table} (id) VALUES (1) ON CONFLICT DO NOTHING;
`).join('\n');

async function sendReminder(db, dashboardUrl, send, now, reminder) {
    const { table, filter, keyPrefix, subject, message, instruction, linkText } = reminder;
    const { rows: [attempt] } = await db.query(`
        WITH pending AS (
            SELECT COUNT(*)::int AS total FROM ${filter}
              AND EXISTS (SELECT 1 FROM ${table} WHERE id=1 AND next_attempt_at <= $1::timestamptz)
        )
        UPDATE ${table} AS reminder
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

    const body = [
        'Hallo KuH-Team,',
        '',
        message(attempt.reported_count),
        instruction,
        '',
        `${linkText}: ${dashboardUrl.href}`
    ].join('\n');
    const key = `${keyPrefix}/${dashboardUrl.hostname}/${new Date(attempt.attempt_started_at).toISOString()}`;
    const sent = await send(subject, body, key);
    if (!sent) return;

    await db.query(`
        UPDATE ${table}
        SET next_attempt_at=GREATEST(CURRENT_TIMESTAMP, $1::timestamptz) + INTERVAL '24 hours',
            attempt_started_at=NULL, reported_count=NULL
        WHERE id=1 AND next_attempt_at=$2
    `, [now.toISOString(), attempt.next_attempt_at]);
}

export function remindAboutOpenBookingRequests(db, dashboardUrl, send, now = new Date()) {
    return sendReminder(db, dashboardUrl, send, now, {
        table: bookingReminderTable,
        filter: "bookings WHERE approval_status='pending' AND NOT cancelled AND contact_deleted_at IS NULL",
        keyPrefix: 'kuh-request-reminder',
        subject: 'KuH: Offene Buchungsanfragen bearbeiten',
        message: count => count === 1 ? 'Im Buchungskalender ist noch eine Anfrage offen.'
            : `Im Buchungskalender sind noch ${count} Anfragen offen.`,
        instruction: 'Bitte prüft die offenen Anfragen in der Buchungsverwaltung.',
        linkText: 'Offene Anfragen öffnen'
    });
}

export function remindAboutOverdueWithdrawals(db, dashboardUrl, send, now = new Date()) {
    return sendReminder(db, dashboardUrl, send, now, {
        table: withdrawalReminderTable,
        filter: `booking_withdrawals WHERE processed_at IS NULL AND received_at <= $1::timestamptz - ${withdrawalReminderAge}`,
        keyPrefix: 'kuh-withdrawal-reminder',
        subject: 'KuH: Offene Widerrufe bearbeiten',
        message: count => count === 1 ? 'Ein Widerruf ist seit mindestens sieben Tagen offen.'
            : `${count} Widerrufe sind seit mindestens sieben Tagen offen.`,
        instruction: 'Bitte prüft die offenen Widerrufe in der Buchungsverwaltung.',
        linkText: 'Widerrufe öffnen'
    });
}
