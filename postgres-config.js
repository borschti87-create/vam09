export function postgresConfig(connectionString, requireTls, { host, port } = {}) {
    if (!requireTls) return { connectionString };

    let url;
    try {
        url = new URL(connectionString);
    } catch {
        throw new Error('Die PostgreSQL-Verbindungsadresse ist ungültig.');
    }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.searchParams.has('host')) {
        throw new Error('Für geprüftes PostgreSQL-TLS ist eine Verbindungsadresse mit eindeutigem Hostnamen erforderlich.');
    }

    if (host) {
        if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host)) {
            throw new Error('DATABASE_TLS_HOST benötigt einen DNS-Hostnamen.');
        }
        url.hostname = host;
    }
    if (port) {
        if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
            throw new Error('DATABASE_TLS_PORT benötigt einen Port zwischen 1 und 65535.');
        }
        url.port = port;
    }

    // pg gibt den SSL-Optionen der URL Vorrang vor den Optionen des Clients.
    for (const parameter of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) {
        url.searchParams.delete(parameter);
    }
    return {
        connectionString: url.toString(),
        ssl: { rejectUnauthorized: true }
    };
}
