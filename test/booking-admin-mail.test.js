import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { adminMailSchema, enqueueAdminMail, deliverAdminMail, deleteAdminMail } from '../booking-admin-mail.js';

test('Wartende Buchungsmails überleben Fehler und verwenden bei Zustandswechsel die neue Entscheidung', async () => {
    const db = new PGlite();
    try {
        await db.exec(`
            CREATE TABLE bookings (id uuid PRIMARY KEY, day date NOT NULL DEFAULT DATE '2030-01-02',
                email text NOT NULL DEFAULT 'person@example.invalid', contact_deleted_at timestamptz,
                approval_status text NOT NULL DEFAULT 'approved', cancelled boolean NOT NULL DEFAULT false,
                paid boolean NOT NULL DEFAULT false, email_sent boolean NOT NULL DEFAULT false,
                cancellation_email_sent boolean NOT NULL DEFAULT false, payment_email_sent boolean NOT NULL DEFAULT false);
            ${adminMailSchema}
        `);
        const id = '00000000-0000-4000-8000-000000000001';
        await db.query('INSERT INTO bookings(id) VALUES ($1)', [id]);
        const transaction = db.transaction.bind(db);
        const run = (kind, send, force = false) => deliverAdminMail(transaction, id, kind, force, send);

        await assert.rejects(transaction(async client => {
            await enqueueAdminMail(client, id, 'decision', true);
            throw new Error('simulierter Transaktionsabbruch');
        }), /Transaktionsabbruch/);
        assert.equal(await run('decision', () => assert.fail('Ein zurückgerollter Auftrag darf nicht senden')), false);

        await enqueueAdminMail(db, id, 'decision', true);
        assert.equal(await run('decision', async (client, booking) => {
            assert.equal(booking.cancelled, false);
            return false;
        }), false);
        assert.equal(await run('decision', () => assert.fail('Wiederholung noch nicht fällig')), false);
        await db.query("UPDATE booking_admin_mail_jobs SET next_attempt_at=CURRENT_TIMESTAMP WHERE booking_id=$1", [id]);
        let retries = 0;
        assert.equal(await run('decision', async () => {
            retries++;
            return false;
        }), false);
        assert.equal(retries, 1);

        await transaction(async client => {
            await client.query('UPDATE bookings SET paid=true WHERE id=$1', [id]);
            await enqueueAdminMail(client, id, 'payment', false);
        });
        assert.equal(await run('payment', () => assert.fail('Zahlungsmail darf die Entscheidung nicht überholen')), false);

        await transaction(async client => {
            await client.query('UPDATE bookings SET cancelled=true, paid=false WHERE id=$1', [id]);
            await deleteAdminMail(client, id, 'payment');
            await enqueueAdminMail(client, id, 'decision', true);
        });
        let deliveries = 0;
        assert.equal(await run('decision', async (client, booking) => {
            deliveries++;
            assert.equal(booking.cancelled, true);
            await client.query('UPDATE bookings SET cancellation_email_sent=true WHERE id=$1', [id]);
            return true;
        }), true);
        assert.equal(await run('decision', () => assert.fail('Eine verschickte Entscheidung darf nicht doppelt senden')), true);
        assert.equal(await run('payment', () => assert.fail('Die alte Zahlungsmail muss verworfen sein')), false);
        assert.equal(deliveries, 1);
    } finally {
        await db.close();
    }
});
