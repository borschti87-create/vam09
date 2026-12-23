export function createPublicCalendarReadLimit(maxConcurrent) {
    let active = 0;

    return async function readPublicCalendar(read) {
        if (active >= maxConcurrent) {
            throw Object.assign(new Error('Der Kalender ist gerade ausgelastet. Bitte versuche es in ein paar Sekunden erneut.'), {
                status: 503,
                retryAfter: 2
            });
        }

        active++;
        try {
            return await read();
        } finally {
            active--;
        }
    };
}
