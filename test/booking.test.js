import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { deleteExpiredBookingContacts } from '../booking-retention.js';

const password = 'nur-fuer-den-lokalen-buchungstest-2026';
const username = 'test-vorstand';
const tomorrow = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString().slice(0, 10);
const urlQuery = new URLSearchParams({ room: 'proberaum', day: tomorrow, hours: '2' });
const month = tomorrow.slice(0, 7);
const mailKey = 're_testProviderKey123';
const mailFrom = 'booking@example.invalid';

test('Löschfrist beginnt am Terminende und erhält die Zahlungsdaten', async () => {
    const db = new PGlite();
    try {
        await db.exec(`
            CREATE TABLE bookings (id integer, day date, start_hour integer, hours integer,
                name text NOT NULL, email text NOT NULL, contact_deleted_at timestamptz, cents integer, paid boolean,
                rejection_reason text, cancellation_reason text);
            INSERT INTO bookings VALUES
                (1, (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Berlin')::date - 35, 23, 1, 'Alt', 'alt@example.invalid', NULL, 500, true, 'Alt', 'Alt'),
                (2, (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Berlin')::date - 20, 23, 1, 'Neu', 'neu@example.invalid', NULL, 800, false, 'Neu', 'Neu'),
                (3, (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Berlin')::date + 45, 23, 1, 'Geplant', 'geplant@example.invalid', NULL, 500, false, NULL, NULL);
        `);
        await deleteExpiredBookingContacts(db);
        const { rows } = await db.query('SELECT id, name, email, contact_deleted_at, cents, paid, rejection_reason, cancellation_reason FROM bookings ORDER BY id');
        assert.ok(rows[0].contact_deleted_at);
        assert.deepEqual([rows[0].name, rows[0].email, rows[0].cents, rows[0].paid], ['', '', 500, true]);
        assert.deepEqual(rows.map(row => row.rejection_reason), [null, 'Neu', null]);
        assert.deepEqual(rows.map(row => row.cancellation_reason), [null, 'Neu', null]);
        assert.deepEqual(rows.slice(1).map(row => [row.email, row.contact_deleted_at]), [['neu@example.invalid', null], ['geplant@example.invalid', null]]);
        await deleteExpiredBookingContacts(db);
        assert.deepEqual((await db.query('SELECT contact_deleted_at FROM bookings WHERE id=1')).rows[0].contact_deleted_at, rows[0].contact_deleted_at);
    } finally {
        await db.close();
    }
});

test('Öffnungszeiten, konkurrierende Reservierungen und Verwaltung', async t => {
    const mockEmailProvider = `
        const original = globalThis.fetch;
        let paymentEmailKey;
        let rejectionEmailRetried = false;
        let originalRejectionKey;
        globalThis.fetch = async (url, options) => {
            if (url !== 'https://api.resend.com/emails') return original(url, options);
            const data = JSON.parse(options.body);
            if (data.subject.includes('wurde abgelehnt')) {
                const reason = data.text.split('Begründung des KuH-Teams:\\n')[1]?.split('\\n\\n')[0];
                const key = options.headers['Idempotency-Key'];
                if (!['Der Raum wird an diesem Tag gewartet.', 'Test Test Test'].includes(reason) || data.to[0] !== 'booking@example.invalid') {
                    return new Response(null, { status: 400 });
                }
                if (!rejectionEmailRetried) {
                    rejectionEmailRetried = true;
                    originalRejectionKey = key;
                    return new Response(null, { status: 503 });
                }
                if ((reason === 'Test Test Test') === (key === originalRejectionKey)) return new Response(null, { status: 400 });
            }
            if (data.subject.startsWith('Neue KuH-')) {
                const [attachment] = data.attachments ?? [];
                const reference = data.subject.split(' ').at(-1);
                if (data.to[0] !== 'board@example.invalid' || !data.text.includes('/admin.html?tag=') ||
                    !data.text.includes('&anfrage=') || !data.text.includes('&aktion=zusage') || data.text.includes('booking@example.invalid') ||
                    !data.html?.includes('Buchung zusagen') || !data.html.includes('&amp;aktion=zusage') ||
                    data.attachments?.length !== 1 || attachment.filename !== 'KuH-Anfragebeleg-' + reference + '.pdf' ||
                    !Buffer.from(attachment.content, 'base64').toString('ascii', 0, 5).startsWith('%PDF-')) return new Response(null, { status: 400 });
            } else if (data.subject.endsWith('wurde storniert')) {
                if (data.to[0] !== 'booking@example.invalid' || data.attachments ||
                    !data.text.includes('17:00–19:00 Uhr') ||
                    !data.text.includes('Begründung des KuH-Teams:\\nDefekte Technik\\n')) return new Response(null, { status: 400 });
            } else if (data.subject.startsWith('Deine KuH-Buchung')) {
                const [attachment] = data.attachments ?? [];
                const reference = data.subject.split(' ').at(-1);
                if (!data.html?.includes('Deine Buchungsdaten') || !data.html.includes('Mit PayPal bezahlen') ||
                    !data.text.includes('Für Vereinsmitglieder ist die Raumnutzung kostenlos.') ||
                    !data.text.includes('https://www.paypal.com/paypalme/TestVerein/') ||
                    !data.text.includes('Zahlung vor Ort ist nach Absprache möglich.') ||
                    data.attachments?.length !== 1 || attachment.filename !== 'KuH-Buchungsbeleg-' + reference + '.pdf' ||
                    !Buffer.from(attachment.content, 'base64').toString('ascii', 0, 5).startsWith('%PDF-')) return new Response(null, { status: 400 });
            } else if (data.subject === '[Test] KuH-Buchungsbestätigung') {
                const [attachment] = data.attachments ?? [];
                if (!data.html?.includes('Muster einer Buchungsbestätigung') || data.html.includes('paypal.com') ||
                    attachment?.filename !== 'KuH-Buchungsbeleg-MUSTER.pdf' ||
                    !Buffer.from(attachment.content, 'base64').toString('ascii', 0, 5).startsWith('%PDF-')) return new Response(null, { status: 400 });
            } else if (data.attachments) return new Response(null, { status: 400 });
            if (data.subject === 'KuH: Eingang deines Widerrufs' || data.subject === 'KuH: Neuer Widerruf') {
                const team = data.subject === 'KuH: Neuer Widerruf';
                const key = options.headers['Idempotency-Key'];
                if (data.to[0] !== (team ? 'board@example.invalid' : 'booking@example.invalid') ||
                    !key.startsWith('kuh-withdrawal/') || !key.endsWith(team ? '/team' : '/receipt') ||
                    !data.text.includes('Eingang am ') || !data.text.includes('Hiermit widerrufe ich') ||
                    !data.text.includes('Buchung: Testtermin')) return new Response(null, { status: 400 });
            }
            if (data.subject.startsWith('KuH: Zahlung bestätigt')) {
                const key = options.headers['Idempotency-Key'];
                if (!key.startsWith('kuh-payment/') || !data.text.includes('8,00') ||
                    data.to[0] !== 'booking@example.invalid' || data.text.includes('paypal.com')) return new Response(null, { status: 400 });
                if (!paymentEmailKey) {
                    paymentEmailKey = key;
                    return new Response(null, { status: 503 });
                }
                if (key !== paymentEmailKey) return new Response(null, { status: 400 });
            }
            const sandbox = data.from === 'KuH-Mailtest <onboarding@resend.dev>';
            const valid = options.headers.Authorization === 'Bearer ${mailKey}' &&
                options.headers['Idempotency-Key'].startsWith('kuh-') && data.reply_to === 'kuh_stassfurt@mail.de' &&
                (sandbox ? data.to[0] === 'kuh_stassfurt@mail.de' && data.subject === '[Test] KuH-Buchungsbestätigung'
                    : data.from === '${mailFrom}' && data.to[0].endsWith('@example.invalid'));
            return new Response(null, { status: valid ? 202 : 400 });
        };
    `;
    const process = spawn('node', ['--import', 'data:text/javascript,' + encodeURIComponent(mockEmailProvider), 'server.js'], {
        env: {
            PATH: globalThis.process.env.PATH,
            ADMIN_PASSWORD: password,
            ADMIN_USERNAME: username,
            PORT: '0',
            BIND_HOST: '127.0.0.1',
            LOCAL_DB_PATH: 'memory://',
            PAYPAL_ME: 'TestVerein'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    t.after(() => process.kill());
    let serverOutput = '';
    process.stdout.setEncoding('utf8');
    process.stdout.on('data', chunk => { serverOutput += chunk; });
    const port = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('Serverstart dauerte zu lange.')), 15000);
        process.stderr.on('data', chunk => { output += chunk; });
        process.stdout.on('data', chunk => {
            output += chunk;
            const match = output.match(/Port (\d+)/);
            if (match) {
                clearTimeout(timer);
                resolve(match[1]);
            }
        });
        process.once('exit', code => {
            clearTimeout(timer);
            reject(new Error(`Server beendete sich mit Code ${code}: ${output}`));
        });
    });
    const origin = `http://127.0.0.1:${port}`;
    let cookie;
    async function api(path, method = 'GET', body, admin = false) {
        const headers = {};
        if (admin) headers.cookie = cookie;
        if (method !== 'GET') {
            headers['Content-Type'] = 'application/json';
            headers['X-KuH-Request'] = '1';
        }
        const response = await fetch(origin + path, { method, headers, body: JSON.stringify(body) });
        return { status: response.status, headers: response.headers, body: await response.json() };
    }
    assert.equal((await fetch(origin + '/healthz')).status, 200);
    const healthHead = await fetch(origin + '/healthz', { method: 'HEAD' });
    assert.equal(healthHead.status, 200);
    assert.equal(healthHead.headers.get('cache-control'), 'no-store');
    assert.equal(await healthHead.text(), '');
    assert.equal((await fetch(origin + '/healthz', { method: 'POST' })).status, 403);
    assert.equal((await fetch(origin + '/api/admin/settings', { method: 'HEAD' })).status, 403);
    assert.equal((await fetch(origin + '/server.js')).status, 404);
    assert.equal((await fetch(origin + '/downloads/mitgliedsantrag.pdf')).status, 200);
    assert.equal((await api(`/api/admin/schedule?day=${tomorrow}`)).status, 401);
    assert.equal((await fetch(origin + '/api/admin/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password })
    })).status, 403);
    const missingName = await api('/api/admin/login', 'POST', { password });
    const wrongName = await api('/api/admin/login', 'POST', { username: 'wrong', password });
    const wrongPassword = await api('/api/admin/login', 'POST', { username, password: 'wrong' });
    for (const rejected of [missingName, wrongName, wrongPassword]) {
        assert.equal(rejected.status, 401);
        assert.equal(rejected.body.error, 'Die Anmeldedaten stimmen nicht.');
        assert.equal(rejected.headers.get('set-cookie'), null);
    }
    const auth = await api('/api/admin/login', 'POST', { username: username.toUpperCase(), password });
    assert.equal(auth.status, 200);
    cookie = auth.headers.get('set-cookie').split(';')[0];
    const savedSettings = { paypal: 'paypal.me/TestVerein', paypalEnabled: true,
        emailFrom: mailFrom, emailEnabled: true, emailKey: mailKey, removeEmailKey: false };
    assert.equal((await api('/api/admin/settings')).status, 401);
    assert.equal((await api('/api/admin/test-email', 'POST', { email: 'board@example.invalid' }, true)).status, 400);
    const setup = await api('/api/admin/settings', 'POST', savedSettings, true);
    assert.equal(setup.status, 200);
    assert.deepEqual(setup.body, {
        paypal: 'TestVerein', paypalEnabled: true, emailFrom: mailFrom, emailEnabled: true, emailKeySet: true,
        approvalRequired: false, approvalEmail: 'kuh_stassfurt@mail.de'
    });
    assert.deepEqual((await api('/api/admin/settings', 'GET', undefined, true)).body, setup.body);
    assert.equal((await api('/api/admin/test-email', 'POST', { email: 'board@example.invalid' }, true)).status, 200);

    const slot = { room: 'proberaum', day: tomorrow, hour: 16, end: 20 };
    assert.deepEqual((await api(`/api/availability?${urlQuery}`)).body.starts, []);
    assert.equal((await api('/api/admin/slots', 'POST', { ...slot, open: true }, true)).status, 200);
    assert.deepEqual((await api(`/api/availability?${urlQuery}`)).body, { starts: [16, 17, 18], cents: 800 });
    const calendar = `/api/calendar?room=proberaum&month=${month}&hours=2`;
    assert.deepEqual((await api(calendar)).body, { days: { [tomorrow]: [16, 17, 18] }, cents: 800, paypalAvailable: true, approvalRequired: false });
    assert.equal((await api('/api/calendar?room=proberaum&month=2026-15&hours=2')).status, 400);

    const base = { ...slot, hour: 17, hours: 2, name: 'Test', email: 'booking@example.invalid' };
    const first = { ...base, id: randomUUID() };
    const second = { ...base, id: randomUUID() };
    const results = await Promise.all([first, second].map(payload => api('/api/bookings', 'POST', payload)));
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
    const winner = results.findIndex(result => result.status === 201);
    const booked = results[winner].body;
    const successful = [first, second][winner];
    assert.match(booked.reference, /^KUH-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    assert.equal(booked.emailSent, true);
    assert.match(booked.paypal, /TestVerein\/8\.00EUR$/);
    assert.equal((await api('/api/bookings', 'POST', successful)).body.reference, booked.reference);
    assert.deepEqual((await api(`/api/availability?${urlQuery}`)).body.starts, []);
    assert.deepEqual((await api(calendar)).body.days, {});
    assert.deepEqual((await api(`/api/admin/month?month=${month}`, 'GET', undefined, true)).body, {
        times: [{ day: tomorrow, free: 2 }], bookings: [{ day: tomorrow, booked: 1, unpaid: 1, cancelled: 0, rejected: 0, pending: 0 }]
    });
    const monthDetails = (category, selectedMonth = month, admin = true) =>
        api(`/api/admin/month/details?month=${selectedMonth}&category=${category}`, 'GET', undefined, admin);
    assert.equal((await monthDetails('free', month, false)).status, 401);
    assert.equal((await monthDetails('invalid')).status, 400);
    assert.deepEqual((await monthDetails('free')).body.hours, [{ day: tomorrow, room: 'proberaum', hours: [16, 19] }]);
    for (const category of ['booked', 'unpaid']) {
        assert.deepEqual((await monthDetails(category)).body.bookings.map(booking => booking.id), [successful.id]);
    }

    const list = await api(`/api/admin/schedule?day=${tomorrow}`, 'GET', undefined, true);
    assert.equal(list.body.bookings.length, 1);
    assert.equal(list.body.bookings[0].email, base.email);
    assert.equal(list.body.bookings[0].reference, booked.reference);
    const action = `/api/admin/bookings/${successful.id}`;
    const yearPath = `/api/admin/year?year=${tomorrow.slice(0, 4)}`;
    assert.equal((await api(yearPath)).status, 401);
    const yearTotals = (await api(yearPath, 'GET', undefined, true)).body;
    assert.deepEqual(yearTotals.times, [{ month: Number(tomorrow.slice(5, 7)), free: 2 }]);
    assert.deepEqual(yearTotals.bookings, [{ month: Number(tomorrow.slice(5, 7)), booked: 1, unpaid: 1, cancelled: 0, rejected: 0, pending: 0 }]);
    assert.equal((await api(action, 'POST', { action: 'retry-payment-mail' }, true)).status, 409);
    assert.deepEqual((await api(action, 'POST', { action: 'paid' }, true)).body, { ok: true, emailSent: false, emailQueued: true });
    const paidBooking = (await api(`/api/admin/schedule?day=${tomorrow}`, 'GET', undefined, true)).body.bookings[0];
    assert.equal(paidBooking.paid, true);
    assert.equal(paidBooking.payment_email_sent, false);
    assert.equal(paidBooking.payment_email_pending, true);
    assert.deepEqual((await api(action, 'POST', { action: 'retry-payment-mail' }, true)).body, { ok: true, emailSent: true });
    assert.equal((await api(`/api/admin/schedule?day=${tomorrow}`, 'GET', undefined, true)).body.bookings[0].payment_email_sent, true);
    assert.equal((await api(action, 'POST', { action: 'cancel' }, true)).status, 409);
    assert.equal((await api(action, 'POST', { action: 'unpaid' }, true)).status, 200);
    assert.equal((await api(action, 'POST', { action: 'unpaid' }, true)).status, 200);
    assert.deepEqual((await api(action, 'POST', { action: 'cancel', reason: 'Defekte Technik' }, true)).body, { ok: true, emailSent: true });
    assert.deepEqual((await api(action, 'POST', { action: 'cancel', reason: 'Defekte Technik' }, true)).body, { ok: true, emailSent: true });
    const cancelledBooking = (await monthDetails('cancelled')).body.bookings[0];
    assert.equal(cancelledBooking.cancellation_reason, 'Defekte Technik');
    assert.equal(cancelledBooking.cancellation_email_sent, true);
    assert.deepEqual((await api(`/api/availability?${urlQuery}`)).body.starts, [16, 17, 18]);
    const off = await api('/api/admin/settings', 'POST', { ...savedSettings, emailKey: '', emailEnabled: false, paypalEnabled: false }, true);
    assert.equal(off.body.emailKeySet, true);
    assert.equal((await api(calendar)).body.paypalAvailable, false);
    assert.equal((await api('/api/admin/test-email', 'POST', { email: 'board@example.invalid' }, true)).status, 400);
    assert.equal((await api('/api/admin/test-email', 'POST', { email: 'kuh_stassfurt@mail.de', sandbox: true }, true)).status, 200);
    const noIntegrations = await api('/api/bookings', 'POST', { ...base, id: randomUUID(), hour: 16 });
    assert.equal(noIntegrations.status, 201);
    assert.equal(noIntegrations.body.emailSent, false);
    assert.equal(noIntegrations.body.paypal, null);
    const remove = await api('/api/admin/settings', 'POST', { ...savedSettings, emailKey: '', emailEnabled: false, removeEmailKey: true }, true);
    assert.equal(remove.body.emailKeySet, false);
    assert.equal((await api('/api/admin/settings', 'POST', { ...savedSettings, emailKey: '' }, true)).status, 400);
    assert.equal((await api('/api/admin/slots', 'POST', { ...slot, open: false }, true)).status, 200);
    assert.deepEqual((await api(`/api/availability?${urlQuery}`)).body.starts, []);

    const after = offset => new Date(Date.parse(tomorrow) + offset * 86400000).toISOString().slice(0, 10);
    const weekday = day => new Date(day).getUTCDay() || 7;
    const range = { room: 'werkstatt', day: tomorrow, until: after(2), hour: 12, end: 14,
        weekdays: [weekday(tomorrow), weekday(after(2))], open: true };
    assert.equal((await api('/api/admin/slots', 'POST', range)).status, 401);
    assert.equal((await api('/api/admin/slots', 'POST', { ...range, until: after(-1) }, true)).status, 400);
    assert.equal((await api('/api/admin/slots', 'POST', { ...range, weekdays: [] }, true)).status, 400);
    assert.deepEqual((await api('/api/admin/slots', 'POST', range, true)).body, { ok: true, changedHours: 4, changedDays: 2 });
    assert.deepEqual((await api('/api/admin/slots', 'POST', range, true)).body, { ok: true, changedHours: 0, changedDays: 0 });
    const workshopHours = async day => (await api(`/api/availability?room=werkstatt&day=${day}&hours=1`)).body.starts;
    assert.deepEqual(await workshopHours(tomorrow), [12, 13]);
    assert.deepEqual(await workshopHours(after(1)), []);
    assert.deepEqual(await workshopHours(after(2)), [12, 13]);
    const workshop = { ...base, id: randomUUID(), room: 'werkstatt', day: after(2), hour: 12, hours: 1 };
    const workshopCreated = await api('/api/bookings', 'POST', workshop);
    assert.equal(workshopCreated.status, 201);
    assert.notEqual(workshopCreated.body.reference, booked.reference);
    assert.deepEqual((await api('/api/admin/slots', 'POST', { ...range, open: false }, true)).body,
        { ok: true, changedHours: 3, changedDays: 2 });
    assert.deepEqual(await workshopHours(tomorrow), []);
    assert.deepEqual(await workshopHours(after(2)), []);
    const workshopSchedule = await api(`/api/admin/schedule?day=${after(2)}`, 'GET', undefined, true);
    assert.equal(workshopSchedule.body.bookings.find(booking => booking.id === workshop.id).cancelled, false);
    assert.equal((await api(`/api/admin/bookings/${workshop.id}`, 'POST', { action: 'cancel' }, true)).status, 200);
    assert.deepEqual(await workshopHours(after(2)), [12]);

    assert.equal((await api('/api/admin/settings', 'POST', { ...savedSettings, approvalRequired: true, approvalEmail: '' }, true)).status, 400);
    const approval = await api('/api/admin/settings', 'POST', { ...savedSettings, approvalRequired: true, approvalEmail: 'board@example.invalid' }, true);
    assert.equal(approval.status, 200);
    assert.equal(approval.body.approvalRequired, true);
    assert.equal((await api(calendar)).body.approvalRequired, true);
    assert.equal((await api('/api/admin/requests')).status, 401);
    const candidate = { ...workshop, id: randomUUID() };
    assert.equal((await api('/api/bookings', 'POST', candidate)).status, 409);
    candidate.approvalRequired = true;
    const pending = await api('/api/bookings', 'POST', candidate);
    assert.equal(pending.status, 202);
    assert.equal(pending.body.status, 'pending');
    assert.equal(pending.body.paypal, undefined);
    assert.equal((await api('/api/bookings', 'POST', { ...candidate, id: randomUUID() })).status, 409);
    const pendingList = await api('/api/admin/requests', 'GET', undefined, true);
    assert.deepEqual(pendingList.body.requests.map(row => [row.id, row.request_email_sent]), [[candidate.id, true]]);
    const candidatePath = `/api/admin/bookings/${candidate.id}`;
    assert.equal((await api(candidatePath, 'POST', { action: 'approve' })).status, 401);
    assert.equal((await api(candidatePath, 'POST', { action: 'paid' }, true)).status, 409);
    const candidateMonth = candidate.day.slice(0, 7);
    assert.deepEqual((await monthDetails('pending', candidateMonth)).body.bookings.map(booking => booking.id), [candidate.id]);
    assert.equal((await api(candidatePath, 'POST', { action: 'reject', reason: 'x'.repeat(501) }, true)).status, 400);
    assert.deepEqual((await api(candidatePath, 'POST', { action: 'reject', reason: 'Der Raum wird an diesem Tag gewartet.' }, true)).body, { ok: true, emailSent: false, emailQueued: true });
    assert.deepEqual((await api(candidatePath, 'POST', { action: 'retry-mail' }, true)).body, { ok: true, emailSent: true });
    assert.equal((await api(candidatePath, 'POST', { action: 'reject', reason: 'Test Test Test' }, true)).status, 409);
    assert.deepEqual((await api(candidatePath, 'POST', { action: 'correct-reason', reason: 'Test Test Test' }, true)).body, { ok: true, emailSent: true });
    const corrected = (await api(`/api/admin/schedule?day=${candidate.day}`, 'GET', undefined, true)).body.bookings.find(booking => booking.id === candidate.id);
    assert.equal(corrected.rejection_reason, 'Test Test Test');
    assert.deepEqual((await monthDetails('rejected', candidateMonth)).body.bookings.map(booking => booking.id), [candidate.id]);
    assert.deepEqual((await monthDetails('pending', candidateMonth)).body.bookings, []);
    assert.equal((await api(candidatePath, 'POST', { action: 'approve' }, true)).status, 409);
    assert.deepEqual(await workshopHours(after(2)), [12]);
    const secondCandidate = { ...candidate, id: randomUUID() };
    const secondPending = await api('/api/bookings', 'POST', secondCandidate);
    assert.equal(secondPending.status, 202);
    const secondPath = `/api/admin/bookings/${secondCandidate.id}`;
    assert.deepEqual((await api(secondPath, 'POST', { action: 'approve' }, true)).body, { ok: true, emailSent: true });
    assert.equal((await api(secondPath, 'POST', { action: 'reject' }, true)).status, 409);
    assert.deepEqual((await api('/api/admin/requests', 'GET', undefined, true)).body.requests, []);
    assert.match((await api('/api/bookings', 'POST', secondCandidate)).body.paypal, /TestVerein\/5\.00EUR$/);
    assert.deepEqual(await workshopHours(after(2)), []);

    const withdrawal = { id: randomUUID(), name: 'Testperson', reference: 'Testtermin', email: 'booking@example.invalid' };
    assert.equal((await fetch(origin + '/widerruf.html')).status, 200);
    assert.equal((await api('/api/admin/withdrawals')).status, 401);
    assert.equal((await api('/api/withdrawals', 'POST', { ...withdrawal, reference: '' })).status, 400);
    const received = await api('/api/withdrawals', 'POST', withdrawal);
    assert.equal(received.status, 200);
    assert.equal(received.body.emailSent, true);
    assert.match(received.body.receipt, /Buchung: Testtermin/);
    assert.deepEqual((await api('/api/withdrawals', 'POST', withdrawal)).body, received.body);
    assert.equal((await api('/api/withdrawals', 'POST', { ...withdrawal, name: 'Dritte Person' })).status, 409);
    const openWithdrawals = await api('/api/admin/withdrawals', 'GET', undefined, true);
    assert.deepEqual(openWithdrawals.body.withdrawals.map(row => row.id), [withdrawal.id]);
    assert.equal((await api('/api/admin/withdrawals/' + withdrawal.id, 'POST', {}, true)).status, 200);
    assert.deepEqual((await api('/api/admin/withdrawals', 'GET', undefined, true)).body.withdrawals, []);

    // Beide öffentlichen Kalenderpfade nutzen dasselbe IP-Kontingent. Die Admin-API hat ein eigenes Budget.
    let limitedCalendar;
    for (let index = 0; index <= 120; index++) {
        const path = index % 2 === 0 ? calendar : `/api/availability?${urlQuery}`;
        const response = await api(path);
        if (response.status === 429) {
            limitedCalendar = response;
            break;
        }
        assert.equal(response.status, 200);
    }
    assert.equal(limitedCalendar?.headers.get('retry-after'), '60');
    assert.equal((await api(calendar)).status, 429);
    assert.equal((await api(`/api/availability?${urlQuery}`)).status, 429);
    assert.equal((await api(`/api/admin/schedule?day=${tomorrow}`, 'GET', undefined, true)).status, 200);
    const session = await api('/api/admin/session', 'GET', undefined, true);
    assert.equal(session.headers.get('x-kuh-session-ttl'), String(4 * 60 * 60 * 1000));
    const otherLogin = await api('/api/admin/login', 'POST', { username, password });
    assert.equal(otherLogin.status, 200);
    const otherCookie = otherLogin.headers.get('set-cookie').split(';')[0];
    assert.notEqual(otherCookie, cookie);
    const logout = await api('/api/admin/logout', 'POST', {}, true);
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie'), /^kuh_admin=;/);
    assert.equal((await api('/api/admin/session', 'GET', undefined, true)).status, 401);
    cookie = otherCookie;
    assert.equal((await api('/api/admin/session', 'GET', undefined, true)).status, 200);
    const close = once(process, 'close');
    process.kill();
    await close;

    const auditEntries = serverOutput.split('\n')
        .filter(line => line.startsWith('{"type":"vam09.audit",'))
        .map(line => JSON.parse(line));
    assert.deepEqual(auditEntries.map(entry => [entry.action, entry.bookingReference]), [
        ['admin.login.failed', undefined],
        ['admin.login.failed', undefined],
        ['admin.login.failed', undefined],
        ['booking.payment.recorded', booked.reference],
        ['booking.payment.reset', booked.reference],
        ['booking.cancelled', booked.reference],
        ['booking.cancelled', workshopCreated.body.reference],
        ['booking.rejected', pending.body.reference],
        ['booking.approved', secondPending.body.reference]
    ]);
    for (const entry of auditEntries) {
        assert.match(entry.timestamp, /^\d{4}-\d{2}-\d{2}T/);
        assert.deepEqual(Object.keys(entry).sort(),
            entry.bookingReference ? ['action', 'bookingReference', 'timestamp', 'type'] : ['action', 'timestamp', 'type']);
    }
});
