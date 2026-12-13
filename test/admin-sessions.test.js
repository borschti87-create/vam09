import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { adminSessionSchema, createAdminSession, touchAdminSession, deleteExpiredAdminSessions } from '../admin-sessions.js';

test('Admin-Sitzungen laufen nach Inaktivität oder spätestens nach der absoluten Frist ab', async () => {
    const db = new PGlite();
    try {
        await db.exec(adminSessionSchema);
        const expires = await createAdminSession(db, 'synthetic-active');
        await db.query("UPDATE admin_sessions SET last_seen_at=CURRENT_TIMESTAMP - INTERVAL '3 hours' WHERE token_hash=$1",
            ['synthetic-active']);
        assert.equal(await touchAdminSession(db, 'synthetic-active'), 4 * 60 * 60 * 1000);

        await db.query(`INSERT INTO admin_sessions VALUES
            ('synthetic-idle', CURRENT_TIMESTAMP + INTERVAL '3 hours', CURRENT_TIMESTAMP - INTERVAL '4 hours'),
            ('synthetic-expired', CURRENT_TIMESTAMP - INTERVAL '1 second', CURRENT_TIMESTAMP - INTERVAL '5 minutes'),
            ('synthetic-short', CURRENT_TIMESTAMP + INTERVAL '1 hour', CURRENT_TIMESTAMP - INTERVAL '5 minutes')`);
        assert.equal(await touchAdminSession(db, 'synthetic-idle'), undefined);
        assert.equal(await touchAdminSession(db, 'synthetic-expired'), undefined);
        const remaining = await touchAdminSession(db, 'synthetic-short');
        assert.ok(remaining > 0 && remaining <= 60 * 60 * 1000);

        await deleteExpiredAdminSessions(db);
        const { rows } = await db.query('SELECT token_hash, expires_at FROM admin_sessions ORDER BY token_hash');
        assert.deepEqual(rows.map(row => row.token_hash), ['synthetic-active', 'synthetic-short']);
        assert.equal(new Date(rows[0].expires_at).toISOString(), expires.toISOString());
    } finally {
        await db.close();
    }
});
