-- Bestandsprüfung vorab ausführen. Diese Migration wird manuell und einmalig angewendet.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE bookings
    ADD CONSTRAINT bookings_end_on_same_day CHECK (start_hour + hours <= 24),
    ADD CONSTRAINT bookings_approval_state_consistent CHECK (
        (approval_status <> 'pending' OR (NOT cancelled AND NOT paid))
        AND (approval_status <> 'rejected' OR (cancelled AND NOT paid))
    ),
    ADD CONSTRAINT bookings_id_room_day_unique UNIQUE (id, room, day);

ALTER TABLE slots
    ADD CONSTRAINT slots_booking_room_day_fk
    FOREIGN KEY (booking_id, room, day) REFERENCES bookings (id, room, day);

COMMIT;
