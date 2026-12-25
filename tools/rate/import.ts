// Adds the rater's export to data/ratings.json, then re-runs the ingest, which copies
// the answers into the city files' `rating` fields and the summary counts.
//   node tools/rate/import.ts path/to/ratings.json
// Everything is validated before anything is written: an unknown city or venue, an
// unexpected value, or a venue already answered another way aborts with no change.
// Then run `npm run check` in setup/roadtrip.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RATINGS_PATH, readRatings, type Answer } from './ratings.ts';

const CITIES = new URL('../../setup/roadtrip/src/lib/data/cities/', import.meta.url);
const INGEST = fileURLToPath(new URL('../ingest-guides.mjs', import.meta.url));
const file = process.argv[2];
if (!file) throw new Error('usage: node tools/rate/import.ts ratings.json');

const input = JSON.parse(readFileSync(file, 'utf8'));
if (input?.version !== 1 || typeof input.ratings !== 'object') throw new Error('not a version-1 rater export');

const errors: string[] = [];
const cities = readRatings();
let added = 0;

for (const [cityId, byName] of Object.entries(input.ratings as Record<string, Record<string, unknown>>)) {
	if (!/^[a-z0-9-]+$/.test(cityId)) { errors.push(`bad city id ${JSON.stringify(cityId)}`); continue; }
	let city;
	try { city = JSON.parse(readFileSync(new URL(`${cityId}.json`, CITIES), 'utf8')); } catch { errors.push(`no city file for ${cityId}`); continue; }

	const answers = (cities[cityId] ??= {});
	for (const [name, value] of Object.entries(byName)) {
		if (typeof value !== 'boolean' && value !== 'never-went') { errors.push(`${cityId} / ${name}: must be true, false or "never-went"`); continue; }
		if (!city.recommendations.some((r: { name: string }) => r.name === name)) { errors.push(`${cityId} / ${name}: no such recommendation`); continue; }
		if (!Object.hasOwn(answers, name)) { answers[name] = value as Answer; added++; }
		else if (answers[name] !== value) errors.push(`${cityId} / ${name}: already answered ${answers[name]}`);
	}
}

if (errors.length) {
	console.error(`Nothing written. ${errors.length} problem(s):\n  ${errors.join('\n  ')}`);
	process.exit(1);
}
writeFileSync(RATINGS_PATH, JSON.stringify({
	note: 'Would-return answers (D18), written by tools/rate/import.ts and merged into cities/*.json by tools/ingest-guides.mjs. "never-went" is not a rating.',
	cities
}, null, 2) + '\n');
console.log(`Added ${added} answer(s) to data/ratings.json. Re-running the ingest.`);
execFileSync(process.execPath, [INGEST], { stdio: 'inherit' });
