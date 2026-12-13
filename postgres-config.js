export function postgresConfig(connectionString, requireTls) {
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

    // pg gibt den SSL-Optionen der URL Vorrang vor den Optionen des Clients.
    for (const parameter of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) {
        url.searchParams.delete(parameter);
    }
    return {
        connectionString: url.toString(),
        ssl: { rejectUnauthorized: true }
    };
}
