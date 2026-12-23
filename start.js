import { createServer } from 'node:http';

const renderAddress = 'https://vam09-kuh-s3qy.onrender.com';
const liveAddress = 'https://vam09.euc.nodionapp.net';

if (process.env.RENDER_EXTERNAL_URL?.replace(/\/$/, '') === renderAddress) {
    const pages = new Set([
        '/', '/index.html', '/buchung.html', '/admin.html', '/widerruf.html',
        '/archiv.html', '/satzung.html', '/impressum.html', '/datenschutz.html'
    ]);

    const server = createServer((req, res) => {
        const [path] = req.url.split('?', 1);
        const readable = req.method === 'GET' || req.method === 'HEAD';
        res.setHeader('Cache-Control', 'no-store');

        if (readable && path === '/healthz') {
            res.end('ok');
            return;
        }

        if (!readable || path === '/api' || path.startsWith('/api/')) {
            res.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end(`Die KuH-Buchungsverwaltung ist umgezogen. Neue Adresse: ${liveAddress}/`);
            return;
        }

        const location = pages.has(path) || path.startsWith('/downloads/') || path.startsWith('/assets/') ? path : '/';
        res.writeHead(302, { Location: liveAddress + location });
        res.end();
    });

    server.listen(Number(process.env.PORT || 3000), process.env.BIND_HOST || '0.0.0.0');
    server.on('listening', () => console.log(`VAM09-Weiterleitung läuft auf Port ${server.address().port}.`));
} else {
    await import('./server.js');
}
