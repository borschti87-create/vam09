import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const dedicatedVersion = 'v2.';
const dedicatedContext = Buffer.from('vam09-mail-settings-v2', 'utf8');

export function createMailSettingsCipher(legacyKey, configuredKey) {
    const input = configuredKey?.trim();
    const dedicatedKey = input ? Buffer.from(input, 'base64url') : null;
    if (dedicatedKey && (dedicatedKey.length !== 32 || dedicatedKey.toString('base64url') !== input)) {
        throw new Error('MAIL_SETTINGS_KEY muss aus 32 zufälligen Bytes im Base64url-Format bestehen.');
    }

    return {
        hasDedicatedKey: Boolean(dedicatedKey),
        seal(value) {
            const nonce = randomBytes(12);
            const cipher = createCipheriv('aes-256-gcm', dedicatedKey ?? legacyKey, nonce);
            if (dedicatedKey) cipher.setAAD(dedicatedContext);
            const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
            const encoded = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
            return dedicatedKey ? dedicatedVersion + encoded : encoded;
        },
        unseal(value) {
            const dedicated = value.startsWith(dedicatedVersion);
            if (dedicated && !dedicatedKey) throw new Error('MAIL_SETTINGS_KEY ist nicht gesetzt.');
            const encoded = dedicated ? value.slice(dedicatedVersion.length) : value;
            const encrypted = Buffer.from(encoded, 'base64url');
            if (encrypted.length <= 28 || encrypted.toString('base64url') !== encoded) {
                throw new Error('Der gespeicherte Mail-Schlüssel hat ein ungültiges Format.');
            }
            const decipher = createDecipheriv('aes-256-gcm', dedicated ? dedicatedKey : legacyKey, encrypted.subarray(0, 12));
            if (dedicated) decipher.setAAD(dedicatedContext);
            decipher.setAuthTag(encrypted.subarray(12, 28));
            return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString('utf8');
        },
        isDedicated(value) {
            return typeof value === 'string' && value.startsWith(dedicatedVersion);
        }
    };
}

export async function migrateStoredMailKey(transaction, cipher) {
    if (!cipher.hasDedicatedKey) return;

    await transaction(async client => {
        const { rows: [row] } = await client.query("SELECT settings->>'emailKey' AS encrypted FROM booking_settings WHERE id=1 FOR UPDATE");
        if (!row.encrypted) return;

        const token = cipher.unseal(row.encrypted);
        if (!cipher.isDedicated(row.encrypted)) {
            await client.query("UPDATE booking_settings SET settings=jsonb_set(settings, '{emailKey}', to_jsonb($1::text)) WHERE id=1",
                [cipher.seal(token)]);
        }
    });
}
