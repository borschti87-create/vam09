import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { bookingReminderSchema, remindAboutOpenBookingRequests, remindAboutOverdueWithdrawals } from '../booking-reminder.js';

test('Sammelmail bündelt offene Anfragen und hält die Versandfrist je Datenbank ein', async () => {
    const db = new PGlite();
    try {
        await db.exec(`
            CREATE TABLE bookings (approval_status text, cancelled boolean, contact_deleted_at timestamptz);
            INSERT INTO bookings VALUES ('approved', false, NULL), ('pending', true, NULL),
                ('pending', false, CURRENT_TIMESTAMP);
            ${bookingReminderSchema}
        `);
        const url = new URL('https://kuh.example.invalid/admin.html#admin-anfragen');
        const messages = [];
        const send = async (...message) => {
            messages.push(message);
            return true;
        };
        const start = Date.now() + 60_000;
        const at = hours => new Date(start + hours * 3_600_000);
        await remindAboutOpenBookingRequests(db, url, send, at(0));
        assert.equal(messages.length, 0);

        await db.exec("INSERT INTO bookings VALUES ('pending', false, NULL), ('pending', false, NULL)");
        const fail = async (...message) => {
            messages.push(message);
            throw new Error('simulierter Mailausfall');
        };
        await assert.rejects(remindAboutOpenBookingRequests(db, url, fail, at(0)), /Mailausfall/);
        await remindAboutOpenBookingRequests(db, url, send, at(0.5));
        assert.equal(messages.length, 1);
        await Promise.all([
            remindAboutOpenBookingRequests(db, url, send, at(1)),
            remindAboutOpenBookingRequests(db, url, send, at(1))
        ]);
        assert.equal(messages.length, 2);
        assert.deepEqual(messages[0], messages[1]);
        assert.match(messages[1][1], /noch 2 Anfragen offen/);
        assert.ok(messages[1][1].includes(url.href));

        await remindAboutOpenBookingRequests(db, url, send, at(24.99));
        assert.equal(messages.length, 2);
        await db.exec("UPDATE bookings SET approval_status='approved'");
        await remindAboutOpenBookingRequests(db, url, send, at(25));
        assert.equal(messages.length, 2);

        await db.exec("INSERT INTO bookings VALUES ('pending', false, NULL)");
        await remindAboutOpenBookingRequests(db, url, send, at(25));
        assert.equal(messages.length, 3);
        assert.match(messages[2][1], /noch eine Anfrage offen/);
        assert.notEqual(messages[2][2], messages[1][2]);
    } finally {
        await db.close();
    }
});

test('Widerrufserinnerung berücksichtigt nur alte offene Vorgänge und hat ihren eigenen Tagesrhythmus', async () => {
    const db = new PGlite();
    try {
        await db.exec(`
            CREATE TABLE bookings (approval_status text, cancelled boolean, contact_deleted_at timestamptz);
            INSERT INTO bookings VALUES ('pending', false, NULL);
            CREATE TABLE booking_withdrawals (received_at timestamptz, processed_at timestamptz);
            ${bookingReminderSchema}
        `);
        const now = new Date(Date.now() + 60_000);
        await db.query(`INSERT INTO booking_withdrawals VALUES
            ($1::timestamptz - INTERVAL '168 hours' + INTERVAL '1 second', NULL),
            ($1::timestamptz - INTERVAL '200 hours', $1)`, [now.toISOString()]);
        const url = new URL('https://kuh.example.invalid/admin.html#admin-widerrufe');
        const messages = [];
        const send = async (...message) => {
            messages.push(message);
            return true;
        };
        await remindAboutOverdueWithdrawals(db, url, send, now);
        assert.equal(messages.length, 0);

        await db.query(`INSERT INTO booking_withdrawals VALUES
            ($1::timestamptz - INTERVAL '168 hours', NULL)`, [now.toISOString()]);
        await remindAboutOpenBookingRequests(db, new URL('/admin.html#admin-anfragen', url), send, now);
        await Promise.all([
            remindAboutOverdueWithdrawals(db, url, send, now),
            remindAboutOverdueWithdrawals(db, url, send, now)
        ]);

        assert.equal(messages.length, 2);
        assert.match(messages[1][0], /Offene Widerrufe/);
        assert.match(messages[1][1], /Ein Widerruf ist seit mindestens sieben Tagen offen\./);
        assert.ok(messages[1][1].includes(url.href));
        assert.match(messages[1][2], /^kuh-withdrawal-reminder\//);

        const tomorrow = new Date(now.getTime() + 24 * 3_600_000);
        await remindAboutOverdueWithdrawals(db, url, send, new Date(tomorrow.getTime() - 1));
        assert.equal(messages.length, 2);
        await db.exec('UPDATE booking_withdrawals SET processed_at=CURRENT_TIMESTAMP');
        await remindAboutOverdueWithdrawals(db, url, send, tomorrow);
        assert.equal(messages.length, 2);
    } finally {
        await db.close();
    }
});
