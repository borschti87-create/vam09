export const adminSessionSchema = `
    CREATE TABLE IF NOT EXISTS admin_sessions (
        token_hash text PRIMARY KEY,
        expires_at timestamptz NOT NULL,
        last_seen_at timestamptz NOT NULL
    );
`;

const idleInterval = "INTERVAL '4 hours'";

export async function createAdminSession(db, tokenHash) {
    const { rows: [session] } = await db.query(`
        INSERT INTO admin_sessions (token_hash, expires_at, last_seen_at)
        VALUES ($1, CURRENT_TIMESTAMP + INTERVAL '8 hours', CURRENT_TIMESTAMP)
        RETURNING expires_at
    `, [tokenHash]);
    return new Date(session.expires_at);
}

export async function touchAdminSession(db, tokenHash) {
    const { rows: [session] } = await db.query(`
        UPDATE admin_sessions
        SET last_seen_at=GREATEST(last_seen_at, CURRENT_TIMESTAMP)
        WHERE token_hash=$1 AND expires_at > CURRENT_TIMESTAMP
          AND last_seen_at > CURRENT_TIMESTAMP - ${idleInterval}
        RETURNING FLOOR(EXTRACT(EPOCH FROM LEAST(expires_at - CURRENT_TIMESTAMP, ${idleInterval})) * 1000)::int AS ttl_ms
    `, [tokenHash]);
    return session?.ttl_ms;
}

export async function deleteExpiredAdminSessions(db) {
    await db.query(`DELETE FROM admin_sessions
        WHERE expires_at <= CURRENT_TIMESTAMP OR last_seen_at <= CURRENT_TIMESTAMP - ${idleInterval}`);
}
