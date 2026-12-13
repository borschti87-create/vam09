import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

const day = '2031-05-01';
const id = index => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

test('Admin-Listen blättern über mehr als 100 Einträge und erhalten direkte Buchungslinks', async t => {
    const seed = `
        INSERT INTO bookings (id, room, day, start_hour, hours, name, email, cents, approval_status)
        SELECT ('00000000-0000-4000-8000-' || lpad(entry::text, 12, '0'))::uuid,
            'proberaum', '${day}', 12, 1, 'Test', 'person@example.invalid', 500, 'pending'
        FROM generate_series(1, 110) AS entry;
        INSERT INTO booking_withdrawals (id, name, booking_reference, email, received_at)
        SELECT id, name, 'TEST', email, CURRENT_TIMESTAMP - INTERVAL '8 days' FROM bookings;
        INSERT INTO slots (room, day, hour)
        SELECT 'werkstatt', DATE '${day}' + offset_day, 16 FROM generate_series(0, 29) AS offset_day;
    `;
    const preload = `
        import { PGlite } from ${JSON.stringify(import.meta.resolve('@electric-sql/pglite'))};
        const exec = PGlite.prototype.exec;
        PGlite.prototype.exec = async function (sql, ...args) {
            const result = await exec.call(this, sql, ...args);
            if (sql.includes('CREATE TABLE IF NOT EXISTS bookings')) await exec.call(this, ${JSON.stringify(seed)});
            return result;
        };
    `;
    const password = 'synthetisches-passwort-nur-listentest';
    const server = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), 'server.js'], {
        env: {
            PATH: process.env.PATH, ADMIN_USERNAME: 'listentest', ADMIN_PASSWORD: password,
            PORT: '0', BIND_HOST: '127.0.0.1', LOCAL_DB_PATH: 'memory://'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    t.after(() => server.kill());
    const port = await new Promise((resolve, reject) => {
        let errors = '';
        const timer = setTimeout(() => reject(new Error('Lokaler Testserver konnte nicht gestartet werden.')), 20000);
        server.stderr.on('data', chunk => { errors += chunk; });
        server.stdout.on('data', chunk => {
            const match = String(chunk).match(/Port (\d+)/);
            if (match) {
                clearTimeout(timer);
                resolve(match[1]);
            }
        });
        server.once('exit', code => {
            clearTimeout(timer);
            reject(new Error(`Lokaler Testserver beendet (${code}): ${errors}`));
        });
    });

    const origin = `http://127.0.0.1:${port}/api/admin/`;
    const json = { 'Content-Type': 'application/json', 'X-KuH-Request': '1' };
    const login = await fetch(origin + 'login', {
        method: 'POST', headers: json, body: JSON.stringify({ username: 'listentest', password })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const get = path => fetch(origin + path, { headers: { Cookie: cookie } });

    async function getAll(path, list, expected) {
        const ids = [];
        let after;
        do {
            const url = new URL(path, origin);
            if (after) url.searchParams.set('after', after);
            const response = await get(url.href.slice(origin.length));
            assert.equal(response.status, 200);
            const data = await response.json();
            assert.equal(data.page.total, expected);
            assert.ok(data[list].length <= 25);
            ids.push(...data[list].map(row => row.id ?? row.day));
            assert.ok(ids.length <= expected);
            after = data.page.next;
        } while (after && ids.length < expected);
        assert.equal(after, null);
        return ids;
    }

    const expectedIds = Array.from({ length: 110 }, (_, index) => id(index + 1));
    for (const [path, list] of [
        ['requests', 'requests'],
        ['withdrawals', 'withdrawals'],
        [`schedule?day=${day}`, 'bookings'],
        ['month/details?month=2031-05&category=pending', 'bookings']
    ]) {
        assert.deepEqual(await getAll(path, list, 110), expectedIds);
    }

    const hours = await getAll('month/details?month=2031-05&category=free', 'hours', 30);
    assert.deepEqual(hours, Array.from({ length: 30 }, (_, index) => `2031-05-${String(index + 1).padStart(2, '0')}`));
    const linked = await (await get(`schedule?day=${day}&booking=${id(110)}`)).json();
    assert.equal(linked.linkedBooking.id, id(110));
    assert.equal(linked.linkedBooking.reference, '00000000');
    assert.ok(linked.bookings.every(row => row.id !== id(110)));
    assert.equal((await get('requests?after=ungueltig')).status, 400);

    const finished = await fetch(origin + 'withdrawals/' + id(25), {
        method: 'POST', headers: { ...json, Cookie: cookie }, body: '{}'
    });
    assert.equal(finished.status, 200);
    const next = await (await get('withdrawals?after=' + id(25))).json();
    assert.equal(next.page.total, 109);
    assert.ok(next.withdrawals.every(entry => entry.overdue));
    assert.equal(next.withdrawals[0].id, id(26));
});
