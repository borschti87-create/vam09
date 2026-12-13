import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { consumeAdminTotp, matchAdminTotp, readAdminTotpFactors } from '../admin-totp.js';

const firstSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const otherSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const password = 'synthetischer-login-nur-fuer-zwei-faktor-tests';
const now = 59_000;
const headers = { 'Content-Type': 'application/json', 'X-KuH-Request': '1' };

function secondDeviceCode() {
    const { key } = readAdminTotpFactors(otherSecret)[0];
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(1n);
    const digest = createHmac('sha1', key).update(counter).digest();
    return String((digest.readUInt32BE(digest.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function startApp(path, factorSettings = {}) {
    const clock = 'data:text/javascript,' + encodeURIComponent('Date.now = () => ' + now);
    const processHandle = spawn(process.execPath, ['--import', clock, 'server.js'], {
        env: {
            BIND_HOST: '127.0.0.1', PORT: '0', LOCAL_DB_PATH: path,
            ADMIN_PASSWORD: password, SESSION_KEY: 'synthetischer-sitzungsschluessel-fuer-tests',
            ...factorSettings
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    async function stop() {
        if (processHandle.exitCode !== null || processHandle.signalCode !== null) return;
        const exited = once(processHandle, 'exit');
        processHandle.kill();
        await exited;
    }
    try {
        const port = await new Promise((resolve, reject) => {
            let output = '';
            let errors = '';
            const timeout = setTimeout(() => reject(new Error('Testserver konnte nicht gestartet werden.')), 20000);
            processHandle.stderr.on('data', chunk => { errors += chunk; });
            processHandle.stdout.on('data', chunk => {
                output += chunk;
                const match = output.match(/KuH läuft auf Port (\d+)/);
                if (match) {
                    clearTimeout(timeout);
                    resolve(match[1]);
                }
            });
            processHandle.once('exit', code => {
                clearTimeout(timeout);
                reject(new Error('Testserver beendet: ' + code + ' ' + errors));
            });
        });
        return { url: 'http://127.0.0.1:' + port + '/api/admin/', stop };
    } catch (error) {
        await stop();
        throw error;
    }
}

function logIn(app, payload = {}) {
    return fetch(app.url + 'login', {
        method: 'POST', headers,
        body: JSON.stringify({ username: 'vam09-vorstand', password, ...payload })
    });
}

test('TOTP verwendet den RFC-Zeitcode und fordert verwertbare, eindeutige Schlüssel', () => {
    const factors = readAdminTotpFactors(firstSecret.toLowerCase(), 'true');
    assert.equal(matchAdminTotp(factors, '287082', now).step, 1);
    assert.equal(matchAdminTotp(factors, '287082', 89_000).step, 1);
    assert.equal(matchAdminTotp(factors, '287082', 90_000), null);
    assert.equal(matchAdminTotp(factors, '2870820', now), null);
    assert.equal(matchAdminTotp(factors, 287082, now), null);
    assert.throws(() => readAdminTotpFactors('', 'true'), /fehlt/);
    assert.throws(() => readAdminTotpFactors(firstSecret + ',' + firstSecret, 'true'), /verschiedene/);
});

test('Die Datenbankmigration erlaubt der Laufzeitrolle ausschließlich das Speichern und Lesen der Code-Nutzung', async () => {
    const db = new PGlite();
    try {
        await db.exec('CREATE ROLE vam09_app NOLOGIN NOSUPERUSER');
        const migration = await readFile(new URL('../migrations/003-admin-totp.sql', import.meta.url), 'utf8');
        await db.exec(migration);
        await db.exec(migration);
        await db.exec('SET ROLE vam09_app');
        const factor = { id: 'synthetischer-faktor', step: 1 };
        assert.equal(await consumeAdminTotp(db, factor), true);
        assert.equal(await consumeAdminTotp(db, factor), false);
        assert.equal(await consumeAdminTotp(db, { ...factor, step: 2 }), true);
        await assert.rejects(() => db.query('DELETE FROM public.admin_totp_usage'), { code: '42501' });
    } finally {
        await db.close();
    }
});

test('Gemeinsamer Login verlangt nach Aktivierung einen eigenen Code und verbraucht jeden Code nur einmal', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'kuh-totp-'));
    const path = join(directory, 'db');
    let app;
    try {
        app = await startApp(path);
        assert.deepEqual(await (await fetch(app.url + 'login')).json(), { totpRequired: false });
        const old = await logIn(app);
        assert.equal(old.status, 200);
        const oldCookie = old.headers.get('set-cookie').split(';')[0];
        await app.stop();

        const factorSettings = { ADMIN_TOTP_REQUIRED: 'true', ADMIN_TOTP_SECRETS: firstSecret + ',' + otherSecret };
        app = await startApp(path, factorSettings);
        assert.deepEqual(await (await fetch(app.url + 'login')).json(), { totpRequired: true });
        assert.equal((await fetch(app.url + 'session', { headers: { Cookie: oldCookie } })).status, 401);
        const missing = await logIn(app);
        assert.equal(missing.status, 401);
        assert.equal(missing.headers.get('set-cookie'), null);
        const invalid = await logIn(app, { totp: '1234567' });
        assert.equal(invalid.status, 401);
        assert.deepEqual(await invalid.json(), await missing.json());

        const wrongPassword = await logIn(app, { password: 'falsches-passwort', totp: '287082' });
        assert.equal(wrongPassword.status, 401);
        const parallel = await Promise.all([logIn(app, { totp: '287082' }), logIn(app, { totp: '287082' })]);
        assert.deepEqual(parallel.map(result => result.status).sort(), [200, 401]);

        const second = await logIn(app, { totp: secondDeviceCode() });
        assert.equal(second.status, 200);
        const secondCookie = second.headers.get('set-cookie').split(';')[0];
        assert.equal((await fetch(app.url + 'session', { headers: { Cookie: secondCookie } })).status, 200);
        await app.stop();

        app = await startApp(path, factorSettings);
        assert.equal((await logIn(app, { totp: secondDeviceCode() })).status, 401);
        assert.equal((await fetch(app.url + 'session', { headers: { Cookie: secondCookie } })).status, 200);
        await app.stop();

        app = await startApp(path, { ...factorSettings, ADMIN_TOTP_SECRETS: firstSecret });
        assert.equal((await logIn(app, { totp: secondDeviceCode() })).status, 401);
        assert.equal((await fetch(app.url + 'session', { headers: { Cookie: secondCookie } })).status, 401);
    } finally {
        await app?.stop();
        await rm(directory, { recursive: true, force: true });
    }
});
