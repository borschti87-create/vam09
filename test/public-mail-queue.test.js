import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { enqueuePublicMail, publicMailSchema, reservePublicMailAttempt } from '../public-mail-queue.js';

test('Öffentliche Mailaufträge beachten Empfängerlimit, Gesamtbudget und parallele Verarbeitung', async () => {
    const db = new PGlite();
    try {
        await db.exec(publicMailSchema);
        const reserve = (job, recipient, time) => reservePublicMailAttempt(db.transaction.bind(db), job, recipient, time);
        const newJob = async () => {
            const job = { kind: 'withdrawal-receipt', id: randomUUID() };
            await enqueuePublicMail(db, job.kind, job.id);
            return job;
        };
        const jobs = await Promise.all(Array.from({ length: 6 }, newJob));
        await enqueuePublicMail(db, jobs[0].kind, jobs[0].id);
        const count = await db.query('SELECT COUNT(*)::int AS total FROM public_mail_jobs');
        assert.equal(count.rows[0].total, 6);
        const now = new Date(Date.now() + 1000);
        const concurrent = await Promise.all([
            reserve(jobs[0], 'synthetic-recipient', now),
            reserve(jobs[0], 'synthetic-recipient', now)
        ]);
        assert.equal(concurrent.filter(Boolean).length, 1);
        for (const job of jobs.slice(1, 5)) assert.equal(await reserve(job, 'synthetic-recipient', now), true);
        assert.equal(await reserve(jobs[5], 'synthetic-recipient', now), false);

        const hourLater = new Date(now.getTime() + 3_600_000);
        assert.equal(await reserve(jobs[5], 'synthetic-recipient', hourLater), true);

        await db.query(`INSERT INTO public_mail_attempts (recipient_hash, attempted_at)
            SELECT 'other-' || sequence, $1 FROM generate_series(1, 54) AS sequence`, [hourLater.toISOString()]);
        const deferred = await newJob();
        assert.equal(await reserve(deferred, 'another-synthetic-recipient', hourLater), false);
        const nextDay = new Date(now.getTime() + 86_400_000);
        assert.equal(await reserve(deferred, 'another-synthetic-recipient', nextDay), true);
    } finally {
        await db.close();
    }
});
