// Would-return rater: serves a one-page phone UI for filling `rating` (D18), one
// venue at a time. Lives outside setup/roadtrip, so it is never built or deployed.
//
//   node tools/rate/serve.ts          then open the printed http://<LAN-IP>:5180 on the phone
//   node tools/rate/import.ts ratings.json   (the file the page's Export button saves)
//
// shortcut: LAN-only, no auth, read-only (it serves public venue data, never writes);
// stop it when done rather than leaving it running on a shared network.
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { readRatings } from './ratings.ts';
import { CATEGORIES, STATUS_META } from '../../setup/roadtrip/src/lib/registry.ts';

const CITIES = new URL('../../setup/roadtrip/src/lib/data/cities/', import.meta.url);
const PAGE = new URL('./index.html', import.meta.url);
const PORT = Number(process.env.PORT ?? 5180);

// One card per venue name per city: a venue cross-listed in two categories is one
// would-return answer, and the ingest writes it to every rec with that name.
function venues() {
	const out = [];
	const ratings = readRatings();
	for (const f of readdirSync(CITIES).filter((f) => f.endsWith('.json')).sort()) {
		const city = JSON.parse(readFileSync(new URL(f, CITIES), 'utf8'));
		const seen = new Set<string>();
		for (const r of city.recommendations ?? []) {
			if (seen.has(r.name)) continue;
			seen.add(r.name);
			out.push({
				city: city.id,
				cityName: city.name,
				name: r.name,
				category: CATEGORIES[r.categoryNum]?.name ?? '',
				status: STATUS_META[r.status]?.label ?? r.status,
				note: r.note ?? '',
				answer: ratings[city.id]?.[r.name] ?? null
			});
		}
	}
	return out;
}

createServer((req, res) => {
	if (req.url === '/venues.json') {
		res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
		res.end(JSON.stringify(venues()));
	} else if (req.url === '/' || req.url === '/index.html') {
		res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
		res.end(readFileSync(PAGE));
	} else {
		res.writeHead(404).end();
	}
}).listen(PORT, '0.0.0.0', () => {
	const ips = Object.values(networkInterfaces())
		.flat()
		.filter((i) => i && i.family === 'IPv4' && !i.internal)
		.map((i) => `http://${i!.address}:${PORT}`);
	console.log(`Rater on ${[`http://localhost:${PORT}`, ...ips].join('  ')}`);
});
