import pg from 'pg';
import { bookingSchema } from './booking-schema.js';
import { postgresConfig } from './postgres-config.js';

const connectionString = process.env.DATABASE_MIGRATION_URL;
if (!connectionString) throw new Error('Für Schemaänderungen ist DATABASE_MIGRATION_URL erforderlich.');

const client = new pg.Client({
    ...postgresConfig(connectionString, process.env.DATABASE_REQUIRE_TLS === 'true', {
        host: process.env.DATABASE_TLS_HOST,
        port: process.env.DATABASE_TLS_PORT
    }),
    application_name: 'vam09-schema-migration',
    connectionTimeoutMillis: 10000
});
try {
    await client.connect();
    await client.query(bookingSchema);
    console.log('KuH-Datenbankschema ist eingerichtet.');
} catch (error) {
    console.error('Schemaänderung fehlgeschlagen:', error.code || error.name);
    process.exitCode = 1;
} finally {
    await client.end();
}
