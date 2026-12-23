import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

test('Alte Render-Adresse leitet Seiten weiter und betreibt keine Buchungs-API', async t => {
    const server = spawn(process.execPath, ['start.js'], {
        env: {
            PATH: process.env.PATH,
            NODE_ENV: 'production',
            RENDER_EXTERNAL_URL: 'https://vam09-kuh-s3qy.onrender.com',
            PORT: '0',
            BIND_HOST: '127.0.0.1'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    t.after(() => server.kill());
    const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Weiterleitung wurde nicht gestartet.')), 5000);
        server.stdout.on('data', chunk => {
            const match = String(chunk).match(/Port (\d+)/);
            if (!match) return;
            clearTimeout(timer);
            resolve(match[1]);
        });
        server.once('exit', code => {
            clearTimeout(timer);
            reject(new Error(`Weiterleitung wurde beendet (${code}).`));
        });
    });

    const origin = `http://127.0.0.1:${port}`;
    const live = 'https://vam09.euc.nodionapp.net';
    for (const [path, destination] of [
        ['/', '/'], ['/buchung.html?raum=werkstatt', '/buchung.html'],
        ['/downloads/mitgliedsantrag.pdf', '/downloads/mitgliedsantrag.pdf']
    ]) {
        const response = await fetch(origin + path, { redirect: 'manual' });
        assert.equal(response.status, 302);
        assert.equal(response.headers.get('location'), live + destination);
    }
    assert.equal((await fetch(origin + '/api/calendar')).status, 410);
    assert.equal((await fetch(origin + '/api/bookings', { method: 'POST' })).status, 410);
    assert.equal(await (await fetch(origin + '/healthz')).text(), 'ok');
});
