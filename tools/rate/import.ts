// Writes the rater's export into the city files' `rating` fields.
//   node tools/rate/import.ts path/to/ratings.json
// Everything is validated before anything is written: an unknown city or venue, a
// non-boolean value, or a venue already rated the other way aborts with no change.
// Then run `npm run check` in setup/roadtrip.
import { readFileSync, writeFileSync } from 'node:fs';

const CITIES = new URL('../../setup/roadtrip/src/lib/data/cities/', import.meta.url);
const file = process.argv[2];
if (!file) throw new Error('usage: node tools/rate/import.ts ratings.json');

const input = JSON.parse(readFileSync(file, 'utf8'));
if (input?.version !== 1 || typeof input.ratings !== 'object') throw new Error('not a version-1 rater export');

const errors: string[] = [];
const writes: [URL, object][] = [];
let set = 0;

for (const [cityId, byName] of Object.entries(input.ratings as Record<string, Record<string, unknown>>)) {
	if (!/^[a-z0-9-]+$/.test(cityId)) { errors.push(`bad city id ${JSON.stringify(cityId)}`); continue; }
	const path = new URL(`${cityId}.json`, CITIES);
	let city;
	try { city = JSON.parse(readFileSync(path, 'utf8')); } catch { errors.push(`no city file for ${cityId}`); continue; }

	for (const [name, value] of Object.entries(byName)) {
		if (typeof value !== 'boolean') { errors.push(`${cityId} / ${name}: rating must be true or false`); continue; }
		// A cross-listed venue (same name, several categories) gets the one answer everywhere.
		const recs = city.recommendations.filter((r: { name: string }) => r.name === name);
		if (!recs.length) { errors.push(`${cityId} / ${name}: no such recommendation`); continue; }
		for (const r of recs) {
			if (r.rating !== null && r.rating !== value) errors.push(`${cityId} / ${name}: already rated ${r.rating}`);
			else if (r.rating === null) { r.rating = value; set++; }
		}
	}
	writes.push([path, city]);
}

if (errors.length) {
	console.error(`Nothing written. ${errors.length} problem(s):\n  ${errors.join('\n  ')}`);
	process.exit(1);
}
for (const [path, city] of writes) writeFileSync(path, JSON.stringify(city, null, 2) + '\n'); // the ingest's own format
console.log(`Set ${set} rating(s) across ${writes.length} city file(s).`);
