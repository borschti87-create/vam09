import { bookingReminderSchema } from './booking-reminder.js';
import { publicMailSchema } from './public-mail-queue.js';
import { adminSessionSchema } from './admin-sessions.js';
import { adminTotpSchema } from './admin-totp.js';
import { adminMailSchema } from './booking-admin-mail.js';
import { bookingReferenceSchema } from './booking-reference.js';

export const bookingSchema = `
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
    ${adminTotpSchema}
    ${adminMailSchema}
    ${bookingReferenceSchema}
`;
