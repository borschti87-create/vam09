import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createMailSettingsCipher, migrateStoredMailKey } from '../mail-settings-key.js';

test('Vorhandener Mail-Schlüssel wird einmalig und unabhängig vom Sitzungsschlüssel verschlüsselt', async () => {
    const db = new PGlite();
    try {
        await db.exec('CREATE TABLE booking_settings (id int PRIMARY KEY, settings jsonb NOT NULL)');
        const legacyKey = randomBytes(32);
        const dedicated = randomBytes(32).toString('base64url');
        const legacy = createMailSettingsCipher(legacyKey);
        const token = 'nur_synthetischer_mailwert';
        const settings = { emailKey: legacy.seal(token), emailEnabled: true, emailFrom: 'test@example.invalid' };
        await db.query('INSERT INTO booking_settings VALUES (1, $1)', [JSON.stringify(settings)]);
        const read = async () => (await db.query('SELECT settings FROM booking_settings')).rows[0].settings;
        const transaction = db.transaction.bind(db);

        await migrateStoredMailKey(transaction, legacy);
        assert.deepEqual(await read(), settings);

        const upgraded = createMailSettingsCipher(legacyKey, dedicated);
        await migrateStoredMailKey(transaction, upgraded);
        const migrated = await read();
        assert.ok(upgraded.isDedicated(migrated.emailKey));
        assert.deepEqual({ ...migrated, emailKey: settings.emailKey }, settings);
        assert.equal(upgraded.unseal(migrated.emailKey), token);

        const rotated = createMailSettingsCipher(randomBytes(32), dedicated);
        await migrateStoredMailKey(transaction, rotated);
        assert.deepEqual(await read(), migrated);
        assert.equal(rotated.unseal(migrated.emailKey), token);
        assert.equal(rotated.unseal(rotated.seal(token)), token);
        assert.throws(() => legacy.unseal(migrated.emailKey), /MAIL_SETTINGS_KEY/);

        const wrongKey = createMailSettingsCipher(legacyKey, randomBytes(32).toString('base64url'));
        await assert.rejects(migrateStoredMailKey(transaction, wrongKey));
        assert.deepEqual(await read(), migrated);
        assert.throws(() => createMailSettingsCipher(legacyKey, 'zu-kurz'), /32 zufälligen Bytes/);
    } finally {
        await db.close();
    }
});
