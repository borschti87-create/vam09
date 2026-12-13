import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPublicCalendarReadLimit } from '../public-calendar-reads.js';

test('Kalenderlesezugriffe werden begrenzt und geben ihre Kapazität bei Erfolg und Fehler frei', async () => {
    const read = createPublicCalendarReadLimit(3);
    const pending = Array.from({ length: 3 }, () => Promise.withResolvers());
    const requests = pending.map(request => read(() => request.promise));

    await assert.rejects(read(() => assert.fail('Datenbank darf bei Auslastung nicht aufgerufen werden')), {
        status: 503,
        retryAfter: 2
    });

    pending[0].resolve('frei');
    assert.equal(await requests[0], 'frei');
    await assert.rejects(read(() => { throw new Error('Datenbank nicht erreichbar'); }), /nicht erreichbar/);
    assert.equal(await read(() => 'wieder verfügbar'), 'wieder verfügbar');

    pending[1].resolve();
    pending[2].resolve();
    await Promise.all(requests);
});
