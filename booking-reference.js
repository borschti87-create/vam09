import { randomBytes } from 'node:crypto';

export const bookingReferenceSchema = `
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS public_reference text
        CHECK (public_reference IS NULL OR public_reference ~ '^KUH-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$');
    CREATE UNIQUE INDEX IF NOT EXISTS bookings_public_reference_unique
        ON bookings(public_reference) WHERE public_reference IS NOT NULL;
`;

export function bookingReference(booking) {
    return booking.public_reference ?? booking.id.slice(0, 8).toUpperCase();
}

function newBookingReference() {
    const groups = randomBytes(6).toString('hex').toUpperCase().match(/.{4}/g);
    return `KUH-${groups.join('-')}`;
}

export async function insertBookingWithReference(client, fields, generateReference = newBookingReference) {
    for (let attempt = 0; attempt < 3; attempt++) {
        const { rows: [booking] } = await client.query(`
            INSERT INTO bookings (id, room, day, start_hour, hours, name, email, cents, approval_status, public_reference)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING *, day::text AS day
        `, [...fields, generateReference()]);
        if (booking) return booking;

        const existing = await client.query('SELECT 1 FROM bookings WHERE id=$1', [fields[0]]);
        if (existing.rows.length) return null;
    }
    throw Object.assign(new Error('Es konnte keine Buchungsnummer erzeugt werden.'), { status: 503 });
}
