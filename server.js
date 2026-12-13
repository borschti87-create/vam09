import express from 'express';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { createBookingReceipt } from './booking-receipt.js';
import { createBookingEmail } from './booking-email.js';
import { deleteExpiredBookingContacts } from './booking-retention.js';
import { bookingReminderSchema, remindAboutOpenBookingRequests, remindAboutOverdueWithdrawals, withdrawalReminderAge } from './booking-reminder.js';
import { publicMailSchema, enqueuePublicMail, reservePublicMailAttempt } from './public-mail-queue.js';
import { createPublicCalendarReadLimit } from './public-calendar-reads.js';
import { adminSessionSchema, createAdminSession, touchAdminSession, deleteExpiredAdminSessions } from './admin-sessions.js';
import { adminMailSchema, enqueueAdminMail, deleteAdminMail, adminMailSent, deliverAdminMail } from './booking-admin-mail.js';
import { bookingReference, bookingReferenceSchema, insertBookingWithReference } from './booking-reference.js';

const production = process.env.NODE_ENV === 'production';
const adminUsername = (process.env.ADMIN_USERNAME || 'vam09-vorstand').trim().toLowerCase();
const adminPassword = process.env.ADMIN_PASSWORD;
const sessionKey = process.env.SESSION_KEY || randomBytes(32);
const port = Number(process.env.PORT || 3000);
const site = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
if (!adminPassword || adminPassword.length < 24) throw new Error('ADMIN_PASSWORD benötigt mindestens 24 Zeichen.');
if (!/^[a-z0-9_.-]{3,64}$/.test(adminUsername)) throw new Error('ADMIN_USERNAME benötigt 3 bis 64 Zeichen aus a–z, 0–9, Punkt, Unter- oder Bindestrich.');
if (production && (!process.env.DATABASE_URL || !process.env.SESSION_KEY || !site)) {
    throw new Error('Im Produktionsbetrieb sind DATABASE_URL, SESSION_KEY und die öffentliche URL erforderlich.');
}
const settingsKey = createHmac('sha256', process.env.SESSION_KEY || adminPassword).update('vam09-settings-v1').digest();

const databasePoolSize = 5;
const readPublicCalendar = createPublicCalendarReadLimit(databasePoolSize - 2);
const postgres = process.env.DATABASE_URL
    ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: databasePoolSize, connectionTimeoutMillis: 10000 })
    : null;
postgres?.on('error', () => console.error('Eine inaktive Datenbankverbindung wurde unterbrochen.'));
const localDb = postgres ? null : new PGlite(process.env.LOCAL_DB_PATH || './.kuh-data');
const db = postgres || localDb;
const schema = `
    CREATE TABLE IF NOT EXISTS bookings (
        id uuid PRIMARY KEY,
        room text NOT NULL CHECK (room IN ('proberaum', 'werkstatt')),
        day date NOT NULL,
        start_hour smallint NOT NULL CHECK (start_hour BETWEEN 0 AND 23),
        hours smallint NOT NULL CHECK (hours BETWEEN 1 AND 8),
        name text NOT NULL,
        email text NOT NULL,
        cents integer NOT NULL CHECK (cents > 0),
        cancelled boolean NOT NULL DEFAULT false,
        paid boolean NOT NULL DEFAULT false,
        email_sent boolean NOT NULL DEFAULT false
    );
    CREATE TABLE IF NOT EXISTS slots (
        room text NOT NULL CHECK (room IN ('proberaum', 'werkstatt')),
        day date NOT NULL,
        hour smallint NOT NULL CHECK (hour BETWEEN 0 AND 23),
        booking_id uuid REFERENCES bookings(id),
        PRIMARY KEY (room, day, hour)
    );
    CREATE INDEX IF NOT EXISTS bookings_day ON bookings(day);
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS approval_status text NOT NULL DEFAULT 'direct'
        CHECK (approval_status IN ('direct', 'pending', 'approved', 'rejected'));
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS request_email_sent boolean NOT NULL DEFAULT false;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS contact_deleted_at timestamptz;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS rejection_reason text;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS cancellation_reason text;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS cancellation_email_sent boolean NOT NULL DEFAULT false;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS decision_email_id uuid;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS payment_email_id uuid;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS payment_email_sent boolean NOT NULL DEFAULT false;
    CREATE INDEX IF NOT EXISTS slots_day ON slots(day);
    CREATE TABLE IF NOT EXISTS booking_settings (
        id smallint PRIMARY KEY CHECK (id = 1),
        settings jsonb NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE TABLE IF NOT EXISTS booking_withdrawals (
        id uuid PRIMARY KEY,
        name text NOT NULL,
        booking_reference text NOT NULL,
        email text NOT NULL,
        received_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        processed_at timestamptz,
        customer_email_sent boolean NOT NULL DEFAULT false,
        team_email_sent boolean NOT NULL DEFAULT false
    );
    INSERT INTO booking_settings (id) VALUES (1) ON CONFLICT DO NOTHING;
    ${bookingReminderSchema}
    ${publicMailSchema}
    ${adminSessionSchema}
    ${adminMailSchema}
    ${bookingReferenceSchema}
`;
await (localDb ? localDb.exec(schema) : postgres.query(schema));

async function enforceBookingRetention() {
    try {
        await deleteExpiredAdminSessions(db);
        await deleteExpiredBookingContacts(db);
        const expiredMail = await db.query('DELETE FROM public_mail_jobs WHERE expires_at <= CURRENT_TIMESTAMP');
        if ((expiredMail.rowCount ?? expiredMail.affectedRows) > 0) console.warn('Öffentliche E-Mail-Aufträge sind ohne bestätigten Versand abgelaufen.');
        const expiredAdminMail = await db.query('DELETE FROM booking_admin_mail_jobs WHERE expires_at <= CURRENT_TIMESTAMP');
        if ((expiredAdminMail.rowCount ?? expiredAdminMail.affectedRows) > 0) console.warn('KuH-Entscheidungs- oder Zahlungsmails sind ohne bestätigten Versand abgelaufen.');
        await db.query("DELETE FROM public_mail_attempts WHERE attempted_at <= CURRENT_TIMESTAMP - INTERVAL '24 hours'");
        await db.query("DELETE FROM booking_withdrawals WHERE processed_at <= CURRENT_TIMESTAMP - INTERVAL '1 month'");
    } catch (error) {
        console.error('Löschen abgelaufener Buchungskontakte fehlgeschlagen:', error.code || error.name);
    } finally {
        setTimeout(enforceBookingRetention, 60 * 60 * 1000).unref();
    }
}
await enforceBookingRetention();

async function transaction(work) {
    if (localDb) return localDb.transaction(work);
    const client = await postgres.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

const rooms = new Map([['proberaum', 'KuH-Proberaum'], ['werkstatt', 'KuH-DIY-Werkstatt']]);
const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
});
const roomDate = () => clock.format(new Date()).replace(' kl. ', ' ').split(' ');
const euro = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const kuhEmail = 'kuh_stassfurt@mail.de';
const limited = new Map();
const limitedPublicCalendar = new Map();

function fail(status, message) {
    throw Object.assign(new Error(message), { status });
}

function logAuditEvent(action, bookingReference) {
    console.info(JSON.stringify({
        type: 'vam09.audit',
        timestamp: new Date().toISOString(),
        action,
        bookingReference
    }));
}

function dateValue(value) {
    if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) fail(400, 'Bitte ein gültiges Datum wählen.');
    const time = Date.parse(value);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) fail(400, 'Bitte ein gültiges Datum wählen.');
    return value;
}

function incrementDay(day, offset) {
    return new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10);
}

function monthRange(month) {
    if (typeof month !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) fail(400, 'Bitte einen gültigen Monat wählen.');
    const start = `${month}-01`;
    const end = new Date(Date.parse(start));
    end.setUTCMonth(end.getUTCMonth() + 1);
    return [start, end.toISOString().slice(0, 10)];
}

function slotInput(input) {
    const { room, day, hour } = input;
    if (!rooms.has(room) || !Number.isInteger(hour) || hour < 0 || hour > 23) fail(400, 'Raum oder Uhrzeit ungültig.');
    return { room, day: dateValue(day), hour };
}

function ensureFuture(day, hour) {
    const [today, currentHour] = roomDate();
    if (day < today || day > incrementDay(today, 365) || (day === today && hour <= Number(currentHour))) {
        fail(400, 'Die Startzeit muss innerhalb der nächsten 365 Tage liegen.');
    }
}

function duration(value) {
    if (!Number.isInteger(value) || value < 1 || value > 8) fail(400, 'Bitte zwischen 1 und 8 Stunden wählen.');
    return value;
}

function startTimes(openHours, hours, earliest) {
    const open = new Set(openHours);
    return openHours.filter(hour => hour > earliest &&
        Array.from({ length: hours }, (_, offset) => hour + offset).every(value => open.has(value)));
}

const paypalPattern = /^(?:(?:https:\/\/)?(?:www\.)?paypal\.(?:me\/|com\/paypalme\/))?([A-Za-z0-9]{1,40})\/?$/i;
const emailPattern = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const providerKeyPattern = /^re_[A-Za-z0-9_-]{8,200}$/;

function seal(value) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', settingsKey, nonce);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
}

function unseal(value) {
    const encrypted = Buffer.from(value, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', settingsKey, encrypted.subarray(0, 12));
    cipher.setAuthTag(encrypted.subarray(12, 28));
    return Buffer.concat([cipher.update(encrypted.subarray(28)), cipher.final()]).toString('utf8');
}

async function readSettings(client = db, lock = false) {
    const { rows } = await client.query(`SELECT settings FROM booking_settings WHERE id=1${lock ? ' FOR UPDATE' : ''}`);
    return rows[0].settings;
}

function displaySettings(saved) {
    const paypal = saved.paypal ?? (process.env.PAYPAL_ME || '').match(paypalPattern)?.[1] ?? '';
    const fallbackFrom = process.env.BOOKING_FROM ?? '';
    const emailFrom = saved.emailFrom ?? (fallbackFrom.match(/<([^<>]+)>$/)?.[1] ?? fallbackFrom);
    const emailKeySet = saved.emailKey === undefined ? Boolean(process.env.RESEND_API_KEY) : Boolean(saved.emailKey);
    return {
        paypal, paypalEnabled: saved.paypalEnabled ?? Boolean(paypal),
        emailFrom, emailKeySet, emailEnabled: saved.emailEnabled ?? Boolean(emailFrom && emailKeySet),
        approvalRequired: saved.approvalRequired === true, approvalEmail: saved.approvalEmail ?? kuhEmail
    };
}

function paypalAvailable(settings) {
    return Boolean(settings.paypalEnabled && settings.paypal);
}

function paypalLink(settings, booking) {
    if (!paypalAvailable(settings) || booking.paid) return null;
    return `https://www.paypal.com/paypalme/${settings.paypal}/${(booking.cents / 100).toFixed(2)}EUR`;
}

function rateLimit(req, group, max, windowMs, buckets = limited) {
    const now = Date.now();
    if (buckets.size >= 10000) {
        for (const [key, value] of buckets) if (value.until <= now) buckets.delete(key);
        if (buckets.size >= 10000) fail(429, 'Gerade sind zu viele Anfragen unterwegs. Bitte später erneut versuchen.');
    }
    const key = `${group}:${req.ip}`;
    const previous = buckets.get(key);
    const entry = previous?.until > now ? previous : { count: 0, until: now + windowMs };
    if (entry.count >= max) fail(429, 'Zu viele Versuche. Bitte später erneut versuchen.');
    entry.count++;
    buckets.set(key, entry);
}

function limitPublicCalendarRequests(req, res, next) {
    try {
        rateLimit(req, 'public-calendar', 120, 60_000, limitedPublicCalendar);
    } catch (error) {
        if (error.status === 429) res.set('Retry-After', '60');
        throw error;
    }
    next();
}

const adminSessionKey = createHmac('sha256', sessionKey).update(JSON.stringify(['kuh-admin', adminUsername, adminPassword])).digest();

function hashAdminSession(token) {
    return createHmac('sha256', adminSessionKey).update(token).digest('hex');
}

function matches(left, right) {
    const digest = value => createHash('sha256').update(value).digest();
    return timingSafeEqual(digest(left), digest(right));
}

async function requireAdmin(req, res, next) {
    const token = req.headers.cookie?.split(';').map(value => value.trim())
        .find(value => value.startsWith('kuh_admin='))?.slice(10) || '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) fail(401, 'Bitte im Admin-Bereich anmelden.');

    const sessionHash = hashAdminSession(token);
    const ttl = await touchAdminSession(db, sessionHash);
    if (!ttl) fail(401, 'Die Sitzung ist beendet. Bitte melde dich erneut an.');

    req.adminSessionHash = sessionHash;
    res.set('X-KuH-Session-Ttl', String(ttl));
    next();
}

const app = express();
app.disable('x-powered-by');
if (production) app.set('trust proxy', 1);
app.use((req, res, next) => {
    res.set({
        'Content-Security-Policy': "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
    });
    next();
});
app.use(['/api', '/healthz'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const healthHead = req.method === 'HEAD' && req.baseUrl.toLowerCase() === '/healthz' && req.path === '/';
    if (req.method !== 'GET' && !healthHead &&
        (req.get('X-KuH-Request') !== '1' || !req.is('application/json') || req.get('Sec-Fetch-Site') === 'cross-site')) {
        fail(403, 'Diese Anfrage ist nur über die KuH-Website möglich.');
    }
    next();
});
app.use('/api', express.json({ limit: '8kb' }));
app.get('/healthz', async (req, res) => {
    await db.query('SELECT 1');
    res.send('ok');
});
app.get('/api/availability', limitPublicCalendarRequests, async (req, res) => {
    const { room, day } = slotInput({ ...req.query, hour: 0 });
    const hours = duration(Number(req.query.hours));
    const [today, currentHour] = roomDate();
    if (day < today || day > incrementDay(today, 365)) fail(400, 'Bitte einen Tag innerhalb der nächsten 365 Tage wählen.');
    const { rows } = await readPublicCalendar(() => db.query(
        'SELECT hour FROM slots WHERE room=$1 AND day=$2 AND booking_id IS NULL ORDER BY hour', [room, day]));
    const starts = startTimes(rows.map(row => row.hour), hours, day === today ? Number(currentHour) : -1);
    res.json({ starts, cents: 500 + (hours - 1) * 300 });
});

app.get('/api/calendar', limitPublicCalendarRequests, async (req, res) => {
    const [start, end] = monthRange(req.query.month);
    const room = req.query.room;
    if (!rooms.has(room)) fail(400, 'Bitte einen gültigen Raum wählen.');
    const hours = duration(Number(req.query.hours));
    const [today, currentHour] = roomDate();
    const last = incrementDay(today, 365);
    if (end <= today || start > last) fail(400, 'Bitte einen Monat innerhalb der nächsten 365 Tage wählen.');
    const { rows, saved } = await readPublicCalendar(async () => {
        const { rows } = await db.query(
            'SELECT day::text, hour FROM slots WHERE room=$1 AND day >= $2 AND day < $3 AND booking_id IS NULL ORDER BY day, hour',
            [room, start, end]);
        return { rows, saved: await readSettings() };
    });
    const grouped = new Map();
    for (const { day, hour } of rows) {
        if (day < today || day > last) continue;
        if (!grouped.has(day)) grouped.set(day, []);
        grouped.get(day).push(hour);
    }
    const days = {};
    for (const [day, openHours] of grouped) {
        const starts = startTimes(openHours, hours, day === today ? Number(currentHour) : -1);
        if (starts.length) days[day] = starts;
    }
    const settings = displaySettings(saved);
    res.json({ days, cents: 500 + (hours - 1) * 300, paypalAvailable: paypalAvailable(settings), approvalRequired: settings.approvalRequired });
});

async function sendEmail(saved, to, subject, body, key, { attachments, html, sandbox = false } = {}) {
    const settings = displaySettings(saved);
    if (!settings.emailKeySet || (!sandbox && (!settings.emailEnabled || !settings.emailFrom))) return false;
    const token = saved.emailKey === undefined ? process.env.RESEND_API_KEY : saved.emailKey && unseal(saved.emailKey);
    const from = sandbox ? 'KuH-Mailtest <onboarding@resend.dev>' : saved.emailFrom ?? process.env.BOOKING_FROM;
    const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': key
        },
        body: JSON.stringify({ from, to: [to], reply_to: kuhEmail, subject, text: body, html, attachments }),
        signal: AbortSignal.timeout(6500)
    });
    if (!response.ok) throw Object.assign(new Error(`E-Mail-Anbieter antwortet mit HTTP ${response.status}.`), { status: response.status });
    return true;
}

async function sendDashboardReminders() {
    try {
        const saved = await readSettings();
        const { approvalEmail, emailEnabled, emailFrom, emailKeySet } = displaySettings(saved);
        if (!approvalEmail || !emailEnabled || !emailFrom || !emailKeySet) return;
        const send = (subject, body, key) => sendEmail(saved, approvalEmail, subject, body, key);
        const reminders = await Promise.allSettled([
            remindAboutOpenBookingRequests(db, new URL('/admin.html#admin-anfragen', site), send),
            remindAboutOverdueWithdrawals(db, new URL('/admin.html#admin-widerrufe', site), send)
        ]);
        for (const reminder of reminders) {
            if (reminder.status === 'rejected') {
                const error = reminder.reason;
                console.error('KuH-Erinnerungs-E-Mail fehlgeschlagen:', error.status || error.code || error.name);
            }
        }
    } catch (error) {
        console.error('KuH-Erinnerungen konnten nicht vorbereitet werden:', error.code || error.name);
    } finally {
        setTimeout(sendDashboardReminders, 5 * 60 * 1000).unref();
    }
}

function bookingDetails(booking) {
    const hour = value => `${String(value).padStart(2, '0')}:00`;
    return {
        reference: bookingReference(booking), room: rooms.get(booking.room), date: booking.day.split('-').reverse().join('.'),
        time: `${hour(booking.start_hour)}–${hour(booking.start_hour + booking.hours)} Uhr`,
        price: euro.format(booking.cents / 100), contact: kuhEmail
    };
}

async function confirmByEmail(booking, saved, client = db) {
    if (booking.email_sent || booking.cancelled) return booking.email_sent;
    const settings = displaySettings(saved);
    if (!booking.email || !settings.emailEnabled || !settings.emailFrom || !settings.emailKeySet) return false;
    const details = {
        ...bookingDetails(booking), payment: paypalLink(settings, booking),
        withdrawalLink: site ? new URL('/widerruf.html', site).href : undefined
    };
    const ref = details.reference;
    try {
        const { text, html } = createBookingEmail(details);
        const pdf = await createBookingReceipt(details);
        const attachments = [{ filename: `KuH-Buchungsbeleg-${ref}.pdf`, content: Buffer.from(pdf).toString('base64') }];
        const sent = await sendEmail(saved, booking.email, `Deine KuH-Buchung ${ref}`, text, `kuh-booking/${booking.id}`, { html, attachments });
        if (!sent) return false;
        await client.query('UPDATE bookings SET email_sent=true WHERE id=$1', [booking.id]);
        return true;
    } catch (error) {
        console.error('Buchungs-E-Mail fehlgeschlagen:', error.message);
        return false;
    }
}

async function notifyBookingRequest(booking, saved) {
    if (booking.request_email_sent) return true;
    const address = displaySettings(saved).approvalEmail;
    if (!address) return false;
    const ref = bookingReference(booking);
    const subject = `Neue KuH-Buchungsanfrage ${ref}`;
    const details = bookingDetails(booking);
    try {
        const link = new URL('/admin.html', site || `http://localhost:${port}`);
        link.searchParams.set('tag', booking.day);
        link.searchParams.set('anfrage', booking.id);
        link.searchParams.set('aktion', 'zusage');
        const email = createBookingEmail({ ...details, approvalLink: link.href });
        const pdf = await createBookingReceipt({ ...details, pending: true });
        const options = { html: email.html, attachments: [{ filename: `KuH-Anfragebeleg-${ref}.pdf`, content: Buffer.from(pdf).toString('base64') }] };
        const addressHash = createHash('sha256').update(address).digest('hex').slice(0, 16);
        const sent = await sendEmail(saved, address, subject, email.text, `kuh-pending/${booking.id}/${addressHash}`, options);
        if (sent) await db.query('UPDATE bookings SET request_email_sent=true WHERE id=$1', [booking.id]);
        return sent;
    } catch (error) {
        console.error('Anfrage-E-Mail fehlgeschlagen:', error.message);
        return false;
    }
}

async function notifyNegativeDecision(booking, saved, client) {
    const rejected = booking.approval_status === 'rejected';
    const sentColumn = rejected ? 'email_sent' : 'cancellation_email_sent';
    if (booking[sentColumn]) return true;
    if (!booking.email) return false;
    const { reference, room, date, time } = bookingDetails(booking);
    const reason = rejected ? booking.rejection_reason : booking.cancellation_reason;
    const subject = rejected ? `Deine KuH-Anfrage ${reference} wurde abgelehnt` : `Deine KuH-Buchung ${reference} wurde storniert`;
    const body = [subject, '', `${room} · ${date} · ${time} (Ortszeit)`, '',
        ...(reason ? ['Begründung des KuH-Teams:', reason, ''] : []),
        `Bei Rückfragen erreichst du das KuH-Team unter ${kuhEmail}.`].join('\n');
    const addressHash = createHash('sha256').update(booking.email).digest('hex').slice(0, 16);
    const key = booking.decision_email_id ? `kuh-decision/${booking.decision_email_id}` : `kuh-rejected/${booking.id}/${addressHash}`;
    try {
        const sent = await sendEmail(saved, booking.email, subject, body, key);
        if (sent) await client.query(`UPDATE bookings SET ${sentColumn}=true WHERE id=$1 AND decision_email_id IS NOT DISTINCT FROM $2::uuid`,
            [booking.id, booking.decision_email_id]);
        return sent;
    } catch (error) {
        console.error('KuH-Absage per E-Mail fehlgeschlagen:', error.message);
        return false;
    }
}

async function confirmPaymentByEmail(booking, saved, client) {
    if (booking.payment_email_sent) return true;
    const ref = bookingReference(booking);
    const date = booking.day.split('-').reverse().join('.');
    const body = [
        `Der Verein hat den Zahlungseingang für deine KuH-Buchung ${ref} bestätigt.`,
        `${rooms.get(booking.room)} am ${date} ab ${booking.start_hour}:00 Uhr (Ortszeit)`,
        `Betrag: ${euro.format(booking.cents / 100)}`,
        `Kontakt für Rückfragen: ${kuhEmail}`
    ].join('\n');
    try {
        const sent = await sendEmail(saved, booking.email, `KuH: Zahlung bestätigt · ${ref}`, body,
            `kuh-payment/${booking.payment_email_id}`);
        if (sent) {
            await client.query('UPDATE bookings SET payment_email_sent=true WHERE id=$1 AND payment_email_id=$2 AND paid',
                [booking.id, booking.payment_email_id]);
        }
        return sent;
    } catch (error) {
        console.error('Zahlungsbestätigung per E-Mail fehlgeschlagen:', error.message);
        return false;
    }
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const withdrawalTime = new Intl.DateTimeFormat('de-DE', {
    dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Berlin'
});

function withdrawalReceipt(entry) {
    const received = withdrawalTime.format(new Date(entry.received_at));
    return [
        'KuH · Eingangsbestätigung zum Widerruf', 'Verein Aktiver Musiker 2009 e. V.',
        '', 'Eingang am ' + received + ' Uhr (Ortszeit Staßfurt)', 'Vorgangsnummer: ' + entry.id,
        '', 'Hiermit widerrufe ich den Vertrag über die folgende KuH-Buchung.',
        'Buchung: ' + entry.booking_reference, 'Name: ' + entry.name, 'E-Mail: ' + entry.email
    ].join('\n');
}

function mailConfigured(settings) {
    return settings.emailEnabled && settings.emailFrom && settings.emailKeySet;
}

async function deliverPublicMail(kind, id, saved) {
    const settings = displaySettings(saved);
    if (!mailConfigured(settings)) return false;
    const job = { kind, id };
    const removeJob = () => db.query('DELETE FROM public_mail_jobs WHERE kind=$1 AND object_id=$2', [kind, id]);
    const reserve = to => reservePublicMailAttempt(transaction, job,
        createHmac('sha256', settingsKey).update(to.trim().toLowerCase()).digest('hex'));
    try {
        let sent;
        if (kind === 'booking' || kind === 'request') {
            const { rows: [booking] } = await db.query('SELECT *, day::text AS day FROM bookings WHERE id=$1', [id]);
            const request = kind === 'request';
            if (!booking || booking.cancelled || booking.contact_deleted_at ||
                booking.approval_status !== (request ? 'pending' : 'direct')) {
                await removeJob();
                return false;
            }
            sent = request ? booking.request_email_sent : booking.email_sent;
            if (!sent) {
                const to = request ? settings.approvalEmail : booking.email;
                if (!to || !await reserve(to)) return false;
                sent = request ? await notifyBookingRequest(booking, saved) : await transaction(async client => {
                    const { rows: [current] } = await client.query(
                        'SELECT *, day::text AS day FROM bookings WHERE id=$1 FOR UPDATE', [id]);
                    if (!current || current.cancelled || current.contact_deleted_at || current.approval_status !== 'direct') return false;
                    return confirmByEmail(current, saved, client);
                });
            }
        } else {
            const receipt = kind === 'withdrawal-receipt';
            const { rows: [entry] } = await db.query('SELECT * FROM booking_withdrawals WHERE id=$1', [id]);
            if (!entry || (!receipt && entry.processed_at)) {
                await removeJob();
                return false;
            }
            const column = receipt ? 'customer_email_sent' : 'team_email_sent';
            sent = entry[column];
            if (!sent) {
                const to = receipt ? entry.email : settings.approvalEmail || kuhEmail;
                if (!await reserve(to)) return false;
                const subject = receipt ? 'KuH: Eingang deines Widerrufs' : 'KuH: Neuer Widerruf';
                const link = !receipt && site ? '\n\n' + new URL('/admin.html#admin-widerrufe', site).href : '';
                const key = `kuh-withdrawal/${id}/${receipt ? 'receipt' : 'team'}`;
                sent = await sendEmail(saved, to, subject, withdrawalReceipt(entry) + link, key);
                if (sent) await db.query(`UPDATE booking_withdrawals SET ${column}=true WHERE id=$1`, [id]);
            }
        }
        if (sent) await removeJob();
        return sent;
    } catch (error) {
        console.error('Öffentliche E-Mail fehlgeschlagen:', error.status || error.code || error.name);
        return false;
    }
}

let adminMailSending = false;
async function sendQueuedAdminMail(id, kind, saved, force = false) {
    if (adminMailSending || !mailConfigured(displaySettings(saved))) return false;
    adminMailSending = true;
    try {
        return await deliverAdminMail(transaction, id, kind, force, (client, booking) => {
            if (kind === 'payment') return confirmPaymentByEmail(booking, saved, client);
            return booking.cancelled ? notifyNegativeDecision(booking, saved, client) : confirmByEmail(booking, saved, client);
        });
    } catch (error) {
        console.error('E-Mail aus der Buchungsverwaltung fehlgeschlagen:', error.status || error.code || error.name);
        return false;
    } finally {
        adminMailSending = false;
    }
}

async function drainMailQueues() {
    try {
        const saved = await readSettings();
        if (!mailConfigured(displaySettings(saved))) return;
        const { rows: adminJobs } = await db.query(`
            SELECT job.booking_id, job.kind FROM booking_admin_mail_jobs AS job
            WHERE job.next_attempt_at <= CURRENT_TIMESTAMP AND job.expires_at > CURRENT_TIMESTAMP
              AND (job.kind <> 'payment' OR NOT EXISTS (
                  SELECT 1 FROM booking_admin_mail_jobs AS decision
                  WHERE decision.booking_id=job.booking_id AND decision.kind='decision' AND decision.expires_at > CURRENT_TIMESTAMP
              ))
            ORDER BY job.next_attempt_at, job.booking_id, job.kind LIMIT 5
        `);
        for (const job of adminJobs) await sendQueuedAdminMail(job.booking_id, job.kind, saved);
        const { rows } = await db.query(`
            SELECT kind, object_id FROM public_mail_jobs
            WHERE next_attempt_at <= CURRENT_TIMESTAMP AND expires_at > CURRENT_TIMESTAMP
            ORDER BY next_attempt_at, kind, object_id LIMIT 10
        `);
        for (const job of rows) await deliverPublicMail(job.kind, job.object_id, saved);
    } catch (error) {
        console.error('E-Mail-Warteschlange konnte nicht verarbeitet werden:', error.code || error.name);
    } finally {
        setTimeout(drainMailQueues, 30_000).unref();
    }
}

app.post('/api/withdrawals', async (req, res) => {
    rateLimit(req, 'withdrawal', 10, 60 * 60 * 1000);
    const { id } = req.body || {};
    const field = key => typeof req.body?.[key] === 'string' ? req.body[key].trim() : '';
    const name = field('name');
    const bookingReference = field('reference');
    const email = field('email');
    if (typeof id !== 'string' || !uuid.test(id) || !name || name.length > 120 || !bookingReference || bookingReference.length > 120 ||
        /[\x00-\x1f\x7f]/.test(name + bookingReference) || email.length > 254 || !emailPattern.test(email)) {
        fail(400, 'Bitte prüfe deinen Namen, die Buchungsangabe und die E-Mail-Adresse.');
    }
    const saved = await readSettings();
    const entry = await transaction(async client => {
        const { rows: [inserted] } = await client.query(
            'INSERT INTO booking_withdrawals (id, name, booking_reference, email) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING *',
            [id, name, bookingReference, email]
        );
        const value = inserted ?? (await client.query('SELECT * FROM booking_withdrawals WHERE id=$1', [id])).rows[0];
        if (!value || value.name !== name || value.booking_reference !== bookingReference || value.email !== email) {
            fail(409, 'Bitte lade das Formular erneut, um einen weiteren Widerruf abzugeben.');
        }
        if (inserted && mailConfigured(displaySettings(saved))) {
            await enqueuePublicMail(client, 'withdrawal-receipt', value.id);
            await enqueuePublicMail(client, 'withdrawal-team', value.id);
        }
        return value;
    });
    const [emailSent] = await Promise.all([
        deliverPublicMail('withdrawal-receipt', entry.id, saved),
        deliverPublicMail('withdrawal-team', entry.id, saved)
    ]);
    const queued = emailSent ? false : (await db.query(`
        SELECT 1 FROM public_mail_jobs WHERE kind='withdrawal-receipt' AND object_id=$1 AND expires_at > CURRENT_TIMESTAMP
    `, [entry.id])).rows.length > 0;
    res.json({ receipt: withdrawalReceipt(entry), emailSent: emailSent || entry.customer_email_sent, emailQueued: queued });
});

app.post('/api/bookings', async (req, res) => {
    rateLimit(req, 'booking', 30, 60 * 60 * 1000);
    const { room, day, hour } = slotInput(req.body || {});
    const hours = duration(req.body.hours);
    const { id } = req.body;
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body.email === 'string' ? req.body.email.trim() : '';
    if (typeof id !== 'string' || !uuid.test(id) || !name || name.length > 100 || /[\x00-\x1f\x7f]/.test(name) ||
        email.length > 254 || !emailPattern.test(email)) fail(400, 'Bitte Name und gültige E-Mail-Adresse angeben.');
    if (hour + hours > 24) fail(400, 'Eine Buchung muss am selben Tag enden.');
    const cents = 500 + (hours - 1) * 300;
    const saved = await readSettings();
    const settings = displaySettings(saved);
    const booking = await transaction(async client => {
        const existing = await client.query('SELECT *, day::text AS day FROM bookings WHERE id=$1', [id]);
        if (existing.rows.length) {
            const value = existing.rows[0];
            if (value.room !== room || value.day !== day || value.start_hour !== hour || value.hours !== hours ||
                value.name !== name || value.email !== email || value.cancelled) fail(409, 'Die Buchungsanfrage ist nicht mehr gültig.');
            return value;
        }
        if ((req.body.approvalRequired === true) !== settings.approvalRequired) {
            fail(409, 'Der Buchungsablauf hat sich geändert. Bitte prüfe die Buchungsdaten und wähle die Uhrzeit erneut.');
        }
        ensureFuture(day, hour);
        const created = await insertBookingWithReference(client,
            [id, room, day, hour, hours, name, email, cents, settings.approvalRequired ? 'pending' : 'direct']);
        if (!created) fail(409, 'Die Anfrage wird bereits verarbeitet. Bitte kurz warten und erneut versuchen.');
        const { rows } = await client.query(
            `UPDATE slots SET booking_id=$1 WHERE room=$2 AND day=$3 AND hour >= $4 AND hour < $5
             AND booking_id IS NULL RETURNING hour`,
            [id, room, day, hour, hour + hours]
        );
        if (rows.length !== hours) fail(409, 'Diese Zeit ist inzwischen vergeben. Bitte wähle einen anderen Termin.');
        if (mailConfigured(settings)) {
            await enqueuePublicMail(client, settings.approvalRequired ? 'request' : 'booking', created.id);
        }
        return created;
    });
    if (booking.approval_status === 'pending') {
        await deliverPublicMail('request', booking.id, saved);
        return res.status(202).json({ status: 'pending', reference: bookingReference(booking), room: rooms.get(room), day, hour, hours, cents });
    }
    const emailSent = booking.email_sent ||
        (booking.approval_status === 'direct' && await deliverPublicMail('booking', booking.id, saved));
    res.status(201).json({
        reference: bookingReference(booking), room: rooms.get(room), day, hour, hours, cents, emailSent,
        paypal: paypalLink(settings, booking)
    });
});

const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: production, path: '/api/admin' };
app.post('/api/admin/login', async (req, res) => {
    rateLimit(req, 'login', 8, 15 * 60 * 1000);
    const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const usernameMatches = matches(username, adminUsername);
    const passwordMatches = matches(password, adminPassword);
    if (!usernameMatches || !passwordMatches) {
        logAuditEvent('admin.login.failed');
        fail(401, 'Die Anmeldedaten stimmen nicht.');
    }
    const token = randomBytes(32).toString('base64url');
    const expires = await createAdminSession(db, hashAdminSession(token));
    res.cookie('kuh_admin', token, { ...cookieOptions, expires });
    res.json({ ok: true });
});
app.use('/api/admin', requireAdmin);
app.get('/api/admin/session', (req, res) => res.json({ ok: true }));
app.post('/api/admin/logout', async (req, res) => {
    await db.query('DELETE FROM admin_sessions WHERE token_hash=$1', [req.adminSessionHash]);
    res.removeHeader('X-KuH-Session-Ttl');
    res.clearCookie('kuh_admin', cookieOptions);
    res.json({ ok: true });
});
app.get('/api/admin/settings', async (req, res) => res.json(displaySettings(await readSettings())));
app.post('/api/admin/settings', async (req, res) => {
    const { paypalEnabled, emailEnabled, removeEmailKey } = req.body || {};
    const paypalInput = typeof req.body?.paypal === 'string' ? req.body.paypal.trim() : '';
    const paypal = paypalInput.match(paypalPattern)?.[1] ?? '';
    const emailFrom = typeof req.body?.emailFrom === 'string' ? req.body.emailFrom.trim() : '';
    const emailKey = typeof req.body?.emailKey === 'string' ? req.body.emailKey.trim() : '';
    const approvalEmail = typeof req.body?.approvalEmail === 'string' ? req.body.approvalEmail.trim() : undefined;
    const { approvalRequired } = req.body || {};
    if (typeof paypalEnabled !== 'boolean' || typeof emailEnabled !== 'boolean' || typeof removeEmailKey !== 'boolean') {
        fail(400, 'Bitte gültige Einstellungen übergeben.');
    }
    if ((paypalInput || paypalEnabled) && !paypal) fail(400, 'Bitte einen gültigen PayPal.Me-Namen oder -Link eingeben.');
    if ((emailFrom || emailEnabled) && (emailFrom.length > 254 || !emailPattern.test(emailFrom))) {
        fail(400, 'Bitte eine gültige Absenderadresse eingeben.');
    }
    if (emailKey && (!providerKeyPattern.test(emailKey) || removeEmailKey)) fail(400, 'Bitte einen gültigen Resend-API-Schlüssel eingeben oder den bisherigen entfernen.');
    if ((approvalRequired !== undefined && typeof approvalRequired !== 'boolean') ||
        (approvalEmail && (approvalEmail.length > 254 || !emailPattern.test(approvalEmail)))) fail(400, 'Bitte eine gültige Vereinsadresse für Buchungsanfragen eingeben.');
    const updated = await transaction(async client => {
        const current = await readSettings(client, true);
        const next = { ...current, paypal, paypalEnabled, emailFrom, emailEnabled };
        if (approvalEmail !== undefined) next.approvalEmail = approvalEmail;
        if (approvalRequired !== undefined) next.approvalRequired = approvalRequired;
        if (removeEmailKey) next.emailKey = null;
        if (emailKey) next.emailKey = seal(emailKey);
        const result = displaySettings(next);
        if (emailEnabled && !result.emailKeySet) fail(400, 'Für E-Mail-Bestätigungen ist ein Resend-API-Schlüssel erforderlich.');
        if (result.approvalRequired && (!result.approvalEmail || !emailEnabled || !result.emailKeySet)) {
            fail(400, 'Für die Freigabe per E-Mail braucht ihr eine Vereinsadresse und aktivierten Mailversand.');
        }
        await client.query('UPDATE booking_settings SET settings=$1::jsonb WHERE id=1', [JSON.stringify(next)]);
        return result;
    });
    res.json(updated);
});
app.post('/api/admin/test-email', async (req, res) => {
    rateLimit(req, 'mail-test', 5, 60 * 60 * 1000);
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const sandbox = req.body?.sandbox === true;
    if (email.length > 254 || !emailPattern.test(email)) fail(400, 'Bitte eine gültige Test-E-Mail-Adresse eingeben.');
    const saved = await readSettings();
    const settings = displaySettings(saved);
    if (!settings.emailKeySet) fail(400, 'Bitte zuerst einen Resend-Schlüssel speichern.');
    if (!sandbox && !settings.emailEnabled) fail(400, 'Bitte den E-Mail-Versand aktivieren oder den Resend-Testabsender auswählen.');
    try {
        const details = { reference: 'TEST0001', room: 'KuH-Proberaum', date: '01.07.2030',
            time: '18:00–20:00 Uhr', price: euro.format(8), contact: kuhEmail, test: true };
        const { text, html } = createBookingEmail(details);
        const pdf = await createBookingReceipt(details);
        const attachments = [{ filename: 'KuH-Buchungsbeleg-MUSTER.pdf', content: Buffer.from(pdf).toString('base64') }];
        const sent = await sendEmail(saved, email, '[Test] KuH-Buchungsbestätigung', text,
            `kuh-test/${randomBytes(16).toString('hex')}`, { sandbox, html, attachments });
        if (!sent) fail(502, 'Der E-Mail-Versand ist nicht vollständig eingerichtet.');
    } catch (error) {
        if (!sandbox && error.status === 403) {
            fail(502, 'Resend hat den Versand abgelehnt. Prüfe, ob die Absenderdomain verifiziert und für diesen API-Schlüssel freigegeben ist.');
        }
        return res.status(502).json({ error: sandbox
            ? 'Die Test-E-Mail konnte nicht gesendet werden. Prüfe den Resend-Schlüssel und verwende die Anmeldeadresse des Resend-Kontos.'
            : 'Die Test-E-Mail konnte nicht gesendet werden. Bitte prüfe Absender und Resend-Schlüssel.' });
    }
    res.json({ ok: true });
});
const monthBookingFilters = {
    booked: "NOT cancelled AND approval_status <> 'pending'",
    unpaid: "NOT cancelled AND NOT paid AND approval_status <> 'pending'",
    cancelled: "cancelled AND approval_status <> 'rejected'",
    rejected: "approval_status = 'rejected'",
    pending: "approval_status = 'pending' AND contact_deleted_at IS NULL"
};
const adminBookingColumns = `id, public_reference, room, start_hour, hours, name, email, cents, cancelled, paid, email_sent, approval_status,
    request_email_sent, contact_deleted_at IS NOT NULL AS contact_deleted, payment_email_sent,
    rejection_reason, cancellation_reason, cancellation_email_sent, decision_email_id IS NOT NULL AS has_decision_email,
    EXISTS (SELECT 1 FROM booking_admin_mail_jobs WHERE booking_id=bookings.id
        AND kind='decision' AND expires_at > CURRENT_TIMESTAMP) AS decision_email_pending,
    EXISTS (SELECT 1 FROM booking_admin_mail_jobs WHERE booking_id=bookings.id
        AND kind='payment' AND expires_at > CURRENT_TIMESTAMP) AS payment_email_pending`;
const bookingCounts = Object.entries(monthBookingFilters)
    .map(([key, filter]) => `COUNT(*) FILTER (WHERE ${filter})::int AS ${key}`).join(', ');

app.get('/api/admin/month', async (req, res) => {
    const [start, end] = monthRange(req.query.month);
    const [times, bookings] = await Promise.all([
        db.query(`SELECT day::text, COUNT(*)::int AS free FROM slots
                  WHERE day >= $1 AND day < $2 AND booking_id IS NULL GROUP BY day ORDER BY day`, [start, end]),
        db.query(`SELECT day::text, ${bookingCounts}
                  FROM bookings WHERE day >= $1 AND day < $2 GROUP BY day ORDER BY day`, [start, end])
    ]);
    res.json({ times: times.rows, bookings: bookings.rows });
});
app.get('/api/admin/year', async (req, res) => {
    const year = req.query.year;
    if (typeof year !== 'string' || !/^20\d{2}$/.test(year)) fail(400, 'Bitte ein gültiges Jahr wählen.');
    const range = [`${year}-01-01`, `${Number(year) + 1}-01-01`];
    const [times, bookings] = await Promise.all([
        db.query(`SELECT EXTRACT(MONTH FROM day)::int AS month, COUNT(*)::int AS free FROM slots
            WHERE day >= $1 AND day < $2 AND booking_id IS NULL GROUP BY 1`, range),
        db.query(`SELECT EXTRACT(MONTH FROM day)::int AS month, ${bookingCounts} FROM bookings
            WHERE day >= $1 AND day < $2 GROUP BY 1`, range)
    ]);
    res.json({ times: times.rows, bookings: bookings.rows });
});
const adminPageSize = 25;

function adminPageId(value) {
    if (value === undefined) return null;
    if (typeof value !== 'string' || !uuid.test(value)) fail(400, 'Ungültige Position in der Liste.');
    return value;
}

function adminPage(rows, total, key = row => row.id) {
    const entries = rows.slice(0, adminPageSize);
    return { entries, page: { total, next: rows.length > adminPageSize ? key(entries.at(-1)) : null } };
}

function withBookingReference(booking) {
    const { public_reference, ...fields } = booking;
    return { ...fields, reference: bookingReference(booking) };
}

async function adminBookingPage(columns, where, args, after) {
    const cursor = '$' + (args.length + 1);
    const order = 'day, start_hour, room, id';
    const [count, rows] = await Promise.all([
        db.query(`SELECT COUNT(*)::int AS total FROM bookings WHERE ${where}`, args),
        db.query(`SELECT ${columns} FROM bookings WHERE ${where}
            AND (${cursor}::uuid IS NULL OR (${order}) > (SELECT ${order} FROM bookings WHERE id=${cursor}))
            ORDER BY ${order} LIMIT ${adminPageSize + 1}`, [...args, after])
    ]);
    const result = adminPage(rows.rows, count.rows[0].total);
    result.entries = result.entries.map(withBookingReference);
    return result;
}

app.get('/api/admin/month/details', async (req, res) => {
    const [start, end] = monthRange(req.query.month);
    const category = req.query.category;
    if (category === 'free') {
        let afterDay = null;
        let afterRoom = null;
        if (req.query.after !== undefined) {
            if (typeof req.query.after !== 'string') fail(400, 'Ungültige Position in der Liste.');
            const parts = req.query.after.split(':');
            if (parts.length !== 2 || !rooms.has(parts[1])) fail(400, 'Ungültige Position in der Liste.');
            afterDay = dateValue(parts[0]);
            afterRoom = parts[1];
            if (afterDay < start || afterDay >= end) fail(400, 'Ungültige Position in der Liste.');
        }
        const [count, hours] = await Promise.all([
            db.query(`SELECT COUNT(*)::int AS total FROM (
                SELECT day, room FROM slots WHERE day >= $1 AND day < $2 AND booking_id IS NULL GROUP BY day, room
            ) AS open_days`, [start, end]),
            db.query(`SELECT day::text, room, array_agg(hour ORDER BY hour) AS hours FROM slots
                WHERE day >= $1 AND day < $2 AND booking_id IS NULL
                  AND ($3::date IS NULL OR (day, room) > ($3::date, $4::text))
                GROUP BY day, room ORDER BY day, room LIMIT ${adminPageSize + 1}`, [start, end, afterDay, afterRoom])
        ]);
        const { entries, page } = adminPage(hours.rows, count.rows[0].total, row => `${row.day}:${row.room}`);
        return res.json({ hours: entries, page });
    }
    if (typeof category !== 'string' || !Object.hasOwn(monthBookingFilters, category)) fail(400, 'Unbekannte Buchungsliste.');
    const { entries, page } = await adminBookingPage(`day::text, ${adminBookingColumns}`,
        `day >= $1 AND day < $2 AND ${monthBookingFilters[category]}`, [start, end], adminPageId(req.query.after));
    res.json({ bookings: entries, page });
});
app.get('/api/admin/schedule', async (req, res) => {
    const day = dateValue(req.query.day);
    const after = adminPageId(req.query.after);
    const linkedId = adminPageId(req.query.booking);
    const [hours, bookings, linked] = await Promise.all([
        db.query('SELECT room, hour FROM slots WHERE day=$1 AND booking_id IS NULL ORDER BY room, hour', [day]),
        adminBookingPage(adminBookingColumns, 'day=$1', [day], after),
        linkedId ? db.query(`SELECT ${adminBookingColumns} FROM bookings WHERE day=$1 AND id=$2`, [day, linkedId]) : null
    ]);
    const linkedBooking = linked?.rows[0];
    res.json({
        hours: hours.rows, bookings: bookings.entries, page: bookings.page,
        linkedBooking: linkedBooking ? withBookingReference(linkedBooking) : undefined
    });
});
app.get('/api/admin/requests', async (req, res) => {
    const { entries, page } = await adminBookingPage('id, public_reference, room, day::text, start_hour, request_email_sent',
        monthBookingFilters.pending, [], adminPageId(req.query.after));
    res.json({ requests: entries, page });
});
app.get('/api/admin/withdrawals', async (req, res) => {
    const after = adminPageId(req.query.after);
    const [count, rows] = await Promise.all([
        db.query('SELECT COUNT(*)::int AS total FROM booking_withdrawals WHERE processed_at IS NULL'),
        db.query(`SELECT id, name, booking_reference, email, received_at,
                received_at <= CURRENT_TIMESTAMP - ${withdrawalReminderAge} AS overdue
            FROM booking_withdrawals WHERE processed_at IS NULL
              AND ($1::uuid IS NULL OR (received_at, id) > (SELECT received_at, id FROM booking_withdrawals WHERE id=$1))
            ORDER BY received_at, id LIMIT ${adminPageSize + 1}`, [after])
    ]);
    const { entries, page } = adminPage(rows.rows, count.rows[0].total);
    res.json({ withdrawals: entries, page });
});
app.post('/api/admin/withdrawals/:id', async (req, res) => {
    if (!uuid.test(req.params.id)) fail(400, 'Ungültige Vorgangsnummer.');
    await db.query('UPDATE booking_withdrawals SET processed_at=CURRENT_TIMESTAMP WHERE id=$1 AND processed_at IS NULL', [req.params.id]);
    res.json({ ok: true });
});
app.post('/api/admin/slots', async (req, res) => {
    const { room, day, hour } = slotInput(req.body || {});
    const { end, open, weekdays = [1, 2, 3, 4, 5, 6, 7] } = req.body;
    if (!Number.isInteger(end) || end <= hour || end > 24) fail(400, 'Bitte eine gültige Endzeit wählen.');
    if (typeof open !== 'boolean') fail(400, 'Bitte Zeiten freigeben oder sperren.');
    const until = req.body.until === undefined ? day : dateValue(req.body.until);
    if (until < day || until > incrementDay(day, 365)) fail(400, 'Bitte einen Zeitraum von höchstens 366 Kalendertagen wählen.');
    if (!Array.isArray(weekdays) || !weekdays.length || weekdays.length > 7 ||
        !weekdays.every(value => Number.isInteger(value) && value >= 1 && value <= 7)) {
        fail(400, 'Bitte mindestens einen gültigen Wochentag auswählen.');
    }
    const days = [];
    for (let current = day; current <= until; current = incrementDay(current, 1)) {
        const weekday = new Date(current).getUTCDay() || 7;
        if (weekdays.includes(weekday)) days.push(current);
    }
    if (!days.length) fail(400, 'Im gewählten Zeitraum liegt kein ausgewählter Wochentag.');
    if (open) {
        ensureFuture(days[0], hour);
        ensureFuture(days.at(-1), hour);
    }
    const mutation = open ? `
        INSERT INTO slots (room, day, hour)
        SELECT $1, dates.day, hours.hour
        FROM unnest($2::date[]) AS dates(day)
        CROSS JOIN generate_series($3::integer, $4::integer) AS hours(hour)
        ON CONFLICT DO NOTHING
    ` : `
        DELETE FROM slots WHERE room=$1 AND day=ANY($2::date[]) AND hour BETWEEN $3 AND $4 AND booking_id IS NULL
    `;
    const { rows: [changed] } = await db.query(`
        WITH changed AS (${mutation} RETURNING day)
        SELECT COUNT(*)::int AS "changedHours", COUNT(DISTINCT day)::int AS "changedDays" FROM changed
    `, [room, days, hour, end - 1]);
    res.json({ ok: true, ...changed });
});
app.post('/api/admin/bookings/:id', async (req, res) => {
    const { id } = req.params;
    const action = req.body?.action;
    if (!uuid.test(id) || !['cancel', 'paid', 'unpaid', 'approve', 'reject', 'retry-mail', 'retry-payment-mail', 'correct-reason'].includes(action)) fail(400, 'Ungültige Buchungsaktion.');
    const rawReason = req.body?.reason;
    if (['reject', 'cancel', 'correct-reason'].includes(action) && rawReason !== undefined && (typeof rawReason !== 'string' || rawReason.trim().length > 500)) {
        fail(400, 'Die Begründung darf höchstens 500 Zeichen haben.');
    }
    const reason = typeof rawReason === 'string' ? rawReason.trim() || null : null;
    let auditAction;
    let auditReference;
    let mailKind;
    const booking = await transaction(async client => {
        const { rows } = await client.query('SELECT *, day::text AS day FROM bookings WHERE id=$1 FOR UPDATE', [id]);
        if (!rows.length) fail(404, 'Buchung nicht gefunden.');
        const current = rows[0];
        auditReference = bookingReference(current);
        async function queueMail(booking, kind, replace = false) {
            mailKind = kind;
            if (booking.email && !booking.contact_deleted_at && !adminMailSent(booking, kind)) {
                await enqueueAdminMail(client, id, kind, replace);
            }
            return booking;
        }
        if (current.contact_deleted_at && !['paid', 'unpaid'].includes(action)) fail(409, 'Die Kontaktdaten zu diesem Termin wurden gelöscht.');
        if (action === 'retry-mail') {
            if (current.cancelled && current.approval_status !== 'rejected' && !current.decision_email_id) fail(409, 'Für diese stornierte Buchung gibt es keine E-Mail zum Nachsenden.');
            return current.cancelled || current.approval_status === 'approved' ? queueMail(current, 'decision') : current;
        }
        if (action === 'correct-reason') {
            if (!current.cancelled) fail(409, 'Diese Buchung wurde weder abgelehnt noch storniert.');
            const rejected = current.approval_status === 'rejected';
            const reasonColumn = rejected ? 'rejection_reason' : 'cancellation_reason';
            const sentColumn = rejected ? 'email_sent' : 'cancellation_email_sent';
            if (current[reasonColumn] === reason && (rejected || current.decision_email_id)) return queueMail(current, 'decision');
            const decisionEmailId = randomUUID();
            await client.query(`UPDATE bookings SET ${reasonColumn}=$2, ${sentColumn}=false, decision_email_id=$3 WHERE id=$1`, [id, reason, decisionEmailId]);
            return queueMail({ ...current, [reasonColumn]: reason, [sentColumn]: false, decision_email_id: decisionEmailId }, 'decision', true);
        }
        if (action === 'approve' || action === 'reject') {
            const state = action === 'approve' ? 'approved' : 'rejected';
            if (current.approval_status === state && !current.cancelled) return queueMail(current, 'decision');
            if (action === 'reject' && current.approval_status === 'rejected') {
                if (current.rejection_reason === reason) return queueMail(current, 'decision');
                fail(409, 'Diese Anfrage ist bereits abgelehnt. Nutze „Begründung korrigieren“, um einen neuen Text zu senden.');
            }
            if (current.approval_status !== 'pending') fail(409, 'Diese Anfrage wurde bereits entschieden.');
            if (state === 'approved') ensureFuture(current.day, current.start_hour);
            const rejectionReason = state === 'rejected' ? reason : null;
            const decisionEmailId = state === 'rejected' ? randomUUID() : null;
            await client.query('UPDATE bookings SET approval_status=$2, cancelled=$3, rejection_reason=$4, decision_email_id=$5 WHERE id=$1',
                [id, state, state === 'rejected', rejectionReason, decisionEmailId]);
            if (state === 'rejected') await client.query('UPDATE slots SET booking_id=NULL WHERE booking_id=$1', [id]);
            auditAction = state === 'approved' ? 'booking.approved' : 'booking.rejected';
            await client.query("DELETE FROM public_mail_jobs WHERE kind='request' AND object_id=$1", [id]);
            return queueMail({ ...current, approval_status: state, cancelled: state === 'rejected',
                rejection_reason: rejectionReason, decision_email_id: decisionEmailId }, 'decision', true);
        }
        if (action === 'cancel' && current.cancelled && current.approval_status !== 'rejected' && current.decision_email_id && current.cancellation_reason === reason) return queueMail(current, 'decision');
        if (current.cancelled || current.approval_status === 'pending') fail(409, 'Diese Buchung ist nicht aktiv.');
        if (action === 'paid' || action === 'retry-payment-mail') {
            if (action === 'retry-payment-mail' && !current.paid) fail(409, 'Für diese Buchung wurde noch keine Zahlung verbucht.');
            const emailId = current.payment_email_id ?? randomUUID();
            if (!current.paid || !current.payment_email_id) {
                await client.query('UPDATE bookings SET paid=true, payment_email_id=$2 WHERE id=$1', [id, emailId]);
                if (!current.paid) auditAction = 'booking.payment.recorded';
            }
            if (current.contact_deleted_at) return;
            return queueMail({ ...current, payment_email_id: emailId }, 'payment');
        }
        if (action === 'cancel') {
            if (rows[0].paid) fail(409, 'Bitte zuerst die Zahlung erstatten und den Zahlungsstatus zurücksetzen.');
            const decisionEmailId = randomUUID();
            await client.query('UPDATE bookings SET cancelled=true, cancellation_reason=$2, decision_email_id=$3 WHERE id=$1', [id, reason, decisionEmailId]);
            await client.query('UPDATE slots SET booking_id=NULL WHERE booking_id=$1', [id]);
            auditAction = 'booking.cancelled';
            await client.query("DELETE FROM public_mail_jobs WHERE kind='booking' AND object_id=$1", [id]);
            return queueMail({ ...current, cancelled: true, cancellation_reason: reason, decision_email_id: decisionEmailId }, 'decision', true);
        } else {
            await client.query('UPDATE bookings SET paid=false, payment_email_id=NULL, payment_email_sent=false WHERE id=$1', [id]);
            await deleteAdminMail(client, id, 'payment');
            if (current.paid) auditAction = 'booking.payment.reset';
        }
    });
    if (auditAction) logAuditEvent(auditAction, auditReference);
    if (booking && mailKind) {
        const saved = await readSettings();
        const force = action === 'retry-mail' || action === 'retry-payment-mail';
        const emailSent = adminMailSent(booking, mailKind) || await sendQueuedAdminMail(id, mailKind, saved, force);
        const queued = !emailSent && (await db.query(`
            SELECT 1 FROM booking_admin_mail_jobs WHERE booking_id=$1 AND kind=$2 AND expires_at > CURRENT_TIMESTAMP
        `, [id, mailKind])).rows.length > 0;
        return res.json({ ok: true, emailSent, ...(queued ? { emailQueued: true } : {}) });
    }
    if (booking && action === 'retry-mail') {
        const saved = await readSettings();
        const kind = booking.approval_status === 'pending' ? 'request' : 'booking';
        if (mailConfigured(displaySettings(saved))) await enqueuePublicMail(db, kind, booking.id);
        return res.json({ ok: true, emailSent: await deliverPublicMail(kind, booking.id, saved) });
    }
    res.json({ ok: true });
});

const root = fileURLToPath(new URL('.', import.meta.url));
const pages = ['index.html', 'buchung.html', 'admin.html', 'archiv.html', 'impressum.html', 'datenschutz.html', 'satzung.html', 'widerruf.html'];
const files = [...pages, 'style.css', 'buchung.js', 'admin.js', 'home.js', 'widerruf.js'];
app.get('/', (req, res) => res.sendFile(join(root, 'index.html')));
for (const file of files) app.get(`/${file}`, (req, res) => res.sendFile(join(root, file)));
for (const dir of ['assets', 'downloads']) app.use(`/${dir}`, express.static(join(root, dir), { index: false }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Anfrage nicht gefunden.' }));
app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status || 500;
    if (status === 503 && error.retryAfter) {
        return res.set('Retry-After', String(error.retryAfter)).status(status).json({ error: error.message });
    }
    if (status >= 500) console.error(error.code || error.message);
    res.status(status).json({ error: status >= 500 ? 'Der Server ist gerade nicht erreichbar. Bitte später erneut versuchen.' : error.message });
});
const server = app.listen(port, process.env.BIND_HOST || '0.0.0.0');
server.on('listening', () => {
    console.log(`KuH läuft auf Port ${server.address().port}.`);
    void drainMailQueues();
    if (production && site && process.env.BOOKING_REMINDERS_ENABLED === 'true') void sendDashboardReminders();
});
