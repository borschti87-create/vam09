import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { bookingSchema } from '../booking-schema.js';
import { postgresConfig } from '../postgres-config.js';

test('Verifiziertes PostgreSQL-TLS hat Vorrang vor unsicheren URL-Optionen', () => {
    const url = 'postgresql://test@booking.internal/bookings?sslmode=no-verify&ssl=0&application_name=test-app';
    const { connectionParameters } = new pg.Client(postgresConfig(url, true));
    assert.deepEqual(connectionParameters.ssl, { rejectUnauthorized: true });
    assert.equal(connectionParameters.host, 'booking.internal');
    assert.equal(connectionParameters.application_name, 'test-app');
    assert.deepEqual(postgresConfig(url, false), { connectionString: url });
    const dedicated = new pg.Client(postgresConfig(url, true, { host: 'tls.booking.example', port: '5433' }));
    assert.equal(dedicated.host, 'tls.booking.example');
    assert.equal(dedicated.port, 5433);
    assert.throws(() => postgresConfig(url, true, { host: 'wrong/path' }));
    assert.throws(() => postgresConfig(url, true, { port: '65536' }));
    assert.throws(() => postgresConfig('postgres://test@booking.internal/db?host=another.internal', true));
});

test('KuH-Laufzeitrolle kann Geschäftsdaten verwenden, besitzt aber keine Schemaänderungsrechte', async () => {
    const db = new PGlite();
    try {
        await db.exec(bookingSchema);
        await db.exec('CREATE ROLE vam09_app LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS');
        await db.exec(await readFile(new URL('../migrations/002-booking-runtime-grants.sql', import.meta.url), 'utf8'));
        await db.exec('SET ROLE vam09_app');
        await db.query('SELECT public_reference FROM public.bookings LIMIT 0');
        await db.query('SELECT id FROM public.public_mail_budget WHERE id=1 FOR UPDATE');
        await db.query("UPDATE public.booking_settings SET settings='{}' WHERE id=1");
        await db.query("INSERT INTO public.slots (room, day, hour) VALUES ('proberaum', '2030-01-01', 10)");
        await db.query("DELETE FROM public.slots WHERE room='proberaum' AND day='2030-01-01'");
        for (const statement of [
            'CREATE TABLE public.permission_test (id integer)',
            'ALTER TABLE public.bookings ADD COLUMN permission_test integer',
            'CREATE ROLE permission_test',
            'DELETE FROM public.bookings'
        ]) {
            await assert.rejects(() => db.query(statement), { code: '42501' });
        }
    } finally {
        await db.close();
    }
});
