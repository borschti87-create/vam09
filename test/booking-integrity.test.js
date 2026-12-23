import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migration = await readFile(new URL('../migrations/001-booking-integrity.sql', import.meta.url), 'utf8');
const preflight = await readFile(new URL('../migrations/check-booking-integrity.sql', import.meta.url), 'utf8');

test('Buchungsmigration prüft Altbestand und schützt Datum, Raum und Freigabestatus', async () => {
    const db = new PGlite();
    try {
        await db.exec(`
            CREATE TABLE bookings (
                id uuid PRIMARY KEY,
                room text NOT NULL,
                day date NOT NULL,
                start_hour smallint NOT NULL CHECK (start_hour BETWEEN 0 AND 23),
                hours smallint NOT NULL CHECK (hours BETWEEN 1 AND 8),
                approval_status text NOT NULL DEFAULT 'direct',
                cancelled boolean NOT NULL DEFAULT false,
                paid boolean NOT NULL DEFAULT false
            );
            CREATE TABLE slots (
                room text NOT NULL,
                day date NOT NULL,
                hour smallint NOT NULL CHECK (hour BETWEEN 0 AND 23),
                booking_id uuid REFERENCES bookings(id),
                PRIMARY KEY (room, day, hour)
            );
        `);
        const id = '00000000-0000-4000-8000-000000000001';
        const day = '2030-07-01';
        await db.query("INSERT INTO bookings VALUES ($1, 'proberaum', $2, 23, 2, 'pending', false, true)", [id, day]);
        await db.query("INSERT INTO slots VALUES ('werkstatt', $1, 21, $2)", [day, id]);

        const { rows: [existingIssues] } = await db.query(preflight);
        assert.equal(Number(existingIssues.bookings_past_midnight), 1);
        assert.equal(Number(existingIssues.inconsistent_approval_states), 1);
        assert.equal(Number(existingIssues.slots_with_wrong_booking), 1);
        assert.equal(Number(existingIssues.slots_outside_booking_hours), 1);
        assert.equal(Number(existingIssues.bookings_with_missing_slots), 1);
        await assert.rejects(db.exec(migration), { code: '23514' });
        await db.exec('ROLLBACK');

        await db.query('UPDATE bookings SET hours=1, paid=false WHERE id=$1', [id]);
        await assert.rejects(db.exec(migration), { code: '23503' });
        await db.exec('ROLLBACK');
        const { rows: constraints } = await db.query("SELECT conname FROM pg_constraint WHERE conname='bookings_end_on_same_day'");
        assert.equal(constraints.length, 0);

        await db.query("UPDATE slots SET room='proberaum', hour=23 WHERE booking_id=$1", [id]);
        const { rows: [clean] } = await db.query(preflight);
        assert.ok(Object.values(clean).every(count => Number(count) === 0));
        await db.exec(migration);

        await assert.rejects(db.query('UPDATE bookings SET hours=2 WHERE id=$1', [id]), { code: '23514' });
        await assert.rejects(db.query('UPDATE bookings SET paid=true WHERE id=$1', [id]), { code: '23514' });
        await assert.rejects(db.query("UPDATE bookings SET approval_status='rejected' WHERE id=$1", [id]), { code: '23514' });
        await assert.rejects(db.query("INSERT INTO slots VALUES ('werkstatt', $1, 23, $2)", [day, id]), { code: '23503' });
        await assert.rejects(db.query("INSERT INTO slots VALUES ('proberaum', $1, 23, $2)", ['2030-07-02', id]), { code: '23503' });

        await db.transaction(async client => {
            await client.query("UPDATE bookings SET approval_status='rejected', cancelled=true WHERE id=$1", [id]);
            await client.query('UPDATE slots SET booking_id=NULL WHERE booking_id=$1', [id]);
        });
        await db.query("INSERT INTO slots VALUES ('werkstatt', $1, 23, NULL)", [day]);
        const { rows: [final] } = await db.query(preflight);
        assert.ok(Object.values(final).every(count => Number(count) === 0));
    } finally {
        await db.close();
    }
});
