import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { PDFDocument } from 'pdf-lib';
import { bookingReference, bookingReferenceSchema, insertBookingWithReference } from '../booking-reference.js';
import { createBookingReceipt } from '../booking-receipt.js';

test('Neue Buchungsnummern sind eindeutig und vorhandene Belege behalten ihre Referenz', async () => {
    const db = new PGlite();
    try {
        await db.exec(`
            CREATE TABLE bookings (id uuid PRIMARY KEY, room text, day date NOT NULL, start_hour smallint,
                hours smallint, name text, email text, cents integer, approval_status text);
            INSERT INTO bookings (id, day) VALUES ('abcdef00-0000-4000-8000-000000000001', DATE '2030-07-01');
            ${bookingReferenceSchema}
        `);
        const { rows: [legacy] } = await db.query('SELECT * FROM bookings');
        assert.equal(legacy.public_reference, null);
        assert.equal(bookingReference(legacy), 'ABCDEF00');

        const fields = suffix => [`abcdef00-0000-4000-8000-00000000000${suffix}`, 'proberaum', '2030-07-01', 12, 1,
            'Test', 'person@example.invalid', 500, 'pending'];
        const reference = 'KUH-1111-2222-3333';
        const first = await insertBookingWithReference(db, fields(2), () => reference);
        const candidates = [reference, 'KUH-4444-5555-6666'];
        const second = await insertBookingWithReference(db, fields(3), () => candidates.shift());
        assert.equal(bookingReference(first), reference);
        assert.equal(bookingReference(second), 'KUH-4444-5555-6666');
        assert.equal(candidates.length, 0);
        assert.equal(await insertBookingWithReference(db, fields(2), () => 'KUH-7777-8888-9999'), null);
        await assert.rejects(db.query('UPDATE bookings SET public_reference=$1 WHERE id=$2',
            [reference, second.id]), { code: '23505' });

        const receipt = await createBookingReceipt({
            reference: bookingReference(second), room: 'KuH-Proberaum', date: '01.07.2030',
            time: '12:00–13:00 Uhr', price: '5,00 €', contact: 'test@example.invalid'
        });
        assert.match((await PDFDocument.load(receipt)).getTitle(), /KUH-4444-5555-6666$/);
    } finally {
        await db.close();
    }
});
