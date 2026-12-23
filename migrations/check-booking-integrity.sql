-- Gibt ausschließlich Anzahlen aus. Die ersten drei Spalten prüfen die neue Migration.
-- Die letzten drei Spalten prüfen zusätzliche Regeln, die weiterhin die Anwendung durchsetzt.
SELECT
    (SELECT COUNT(*) FROM bookings WHERE start_hour + hours > 24) AS bookings_past_midnight,
    (SELECT COUNT(*) FROM bookings
        WHERE (approval_status = 'pending' AND (cancelled OR paid))
           OR (approval_status = 'rejected' AND (NOT cancelled OR paid))) AS inconsistent_approval_states,
    (SELECT COUNT(*) FROM slots AS slot
        LEFT JOIN bookings AS booking ON booking.id = slot.booking_id
        WHERE slot.booking_id IS NOT NULL AND
            (booking.id IS NULL OR booking.room <> slot.room OR booking.day <> slot.day)) AS slots_with_wrong_booking,
    (SELECT COUNT(*) FROM slots AS slot
        JOIN bookings AS booking ON booking.id = slot.booking_id
        WHERE slot.hour < booking.start_hour OR slot.hour >= booking.start_hour + booking.hours) AS slots_outside_booking_hours,
    (SELECT COUNT(*) FROM slots AS slot
        JOIN bookings AS booking ON booking.id = slot.booking_id
        WHERE booking.cancelled OR booking.approval_status = 'rejected') AS slots_on_inactive_bookings,
    (SELECT COUNT(*) FROM bookings AS booking
        WHERE NOT booking.cancelled AND booking.approval_status <> 'rejected' AND booking.hours <> (
            SELECT COUNT(*) FROM slots AS slot
            WHERE slot.booking_id = booking.id AND slot.room = booking.room AND slot.day = booking.day
              AND slot.hour >= booking.start_hour AND slot.hour < booking.start_hour + booking.hours
        )) AS bookings_with_missing_slots;
