import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const periodMs = 30_000;

function decodeSecret(secret) {
    const key = Buffer.alloc(20);
    let offset = 0;
    let pending = 0;
    let bits = 0;
    for (const character of secret) {
        pending = (pending << 5) | base32.indexOf(character);
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            key[offset++] = pending >>> bits;
            pending &= (1 << bits) - 1;
        }
    }
    return key;
}

export function readAdminTotpFactors(configured, required) {
    if (required !== undefined && required !== 'true' && required !== 'false') {
        throw new Error('ADMIN_TOTP_REQUIRED muss true oder false sein.');
    }
    if (!configured?.trim()) {
        if (required === 'true') throw new Error('Für die Zwei-Faktor-Anmeldung fehlt ADMIN_TOTP_SECRETS.');
        return [];
    }

    const secrets = configured.split(',').map(value => value.trim().toUpperCase());
    if (secrets.some(secret => !/^[A-Z2-7]{32}$/.test(secret)) || new Set(secrets).size !== secrets.length) {
        throw new Error('ADMIN_TOTP_SECRETS benötigt verschiedene Base32-Schlüssel mit je 32 Zeichen.');
    }

    return secrets.sort().map(secret => {
        const key = decodeSecret(secret);
        return { key, id: createHash('sha256').update(key).digest('hex') };
    });
}

function codeAtStep(key, step) {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = createHmac('sha1', key).update(counter).digest();
    const offset = digest[digest.length - 1] & 15;
    const value = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
    return Buffer.from(String(value).padStart(6, '0'));
}

export function matchAdminTotp(factors, code, now = Date.now()) {
    if (typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) return null;
    const entered = Buffer.from(code);
    const currentStep = Math.floor(now / periodMs);
    let match = null;
    for (const { key, id } of factors) {
        // Ein Zeitschritt Toleranz gleicht geringe Abweichungen der Geräteuhr aus.
        for (const step of [currentStep + 1, currentStep, currentStep - 1]) {
            if (step >= 0 && timingSafeEqual(entered, codeAtStep(key, step)) && match === null) {
                match = { id, step };
            }
        }
    }
    return match;
}

export const adminTotpSchema = `
    CREATE TABLE IF NOT EXISTS public.admin_totp_usage (
        factor_id text PRIMARY KEY,
        last_step bigint NOT NULL CHECK (last_step >= 0)
    );
`;

export async function consumeAdminTotp(client, { id, step }) {
    const { rows } = await client.query(`
        INSERT INTO public.admin_totp_usage (factor_id, last_step) VALUES ($1, $2)
        ON CONFLICT (factor_id) DO UPDATE SET last_step = EXCLUDED.last_step
        WHERE admin_totp_usage.last_step < EXCLUDED.last_step
        RETURNING 1
    `, [id, step]);
    return rows.length > 0;
}
