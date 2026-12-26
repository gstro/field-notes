#!/usr/bin/env node
// M3 guide ingest — converts guides/*-guide.json into schema-valid
// setup/roadtrip/src/lib/data/cities/*.json.
//
// See design/m3-guide-ingest.md for the mapping rationale and open items.
// Every mapping decision below is documented there; this file is the
// executable form of that document, not a place to make new ones.
//
// Usage: node tools/ingest-guides.mjs [--dry-run]

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GUIDES_DIR = join(ROOT, 'guides');
const CITY_INDEX_PATH = join(ROOT, 'setup/roadtrip/src/lib/data/cityIndex.json');
const CITIES_DIR = join(ROOT, 'setup/roadtrip/src/lib/data/cities');
const M3_DOC_PATH = join(ROOT, 'design/m3-guide-ingest.md');

const DRY_RUN = process.argv.includes('--dry-run');

// ---------------------------------------------------------------------------
// Static mappings

const SLUG_TO_CITY_ID = {
	albuquerque: 'albuquerque-nm',
	atlanta: 'atlanta-ga',
	birmingham: 'birmingham-al',
	boise: 'boise-id',
	charlotte: 'charlotte-nc',
	dallas: 'dallas-tx',
	jackson: 'jackson-ms',
	'las-vegas': 'las-vegas-nv',
	'oklahoma-city': 'oklahoma-city-ok',
	phoenix: 'phoenix-az',
	richmond: 'richmond-va',
	'salt-lake-city': 'salt-lake-city-ut',
	shreveport: 'shreveport-la',
	'washington-dc': 'washington-dc',
	// Pre-wired ahead of its guide (M4a); unused until guides/new-orleans-guide.json exists.
	'new-orleans': 'new-orleans-la'
};

// Verified 1:1 against registry.ts CATEGORIES — wording differs, mapping doesn't.
const CATEGORY_TO_NUM = {
	bookstores: 1,
	records: 2,
	coffee: 3,
	pastry: 4,
	dishes: 5,
	gifts: 6,
	sights: 7,
	venues: 8,
	souvenirs: 9,
	electronics: 10
};

const CLEAN_CITED_FROM = new Set(['web-search', 'atlasobscura', 'tasteatlas']);

// M38: two statusNotes ids are meta commentary about the guide-GENERATION run
// itself (a shared web-search tool budget exhausted across a parallel batch),
// not a caveat about any place or claim in the guide — the same shoptalk leak
// D23 found in population.note, at the level of one note instead of a whole
// field. Everything else in statusNotes is a genuine per-place caveat (closure,
// relocation, unconfirmed detail, popular misattribution) and is kept verbatim.
// See design/m38-guide-provenance-fields.md.
const STATUS_NOTE_EXCLUSIONS = new Set([
	'charlotte/search-budget-exhausted',
	'richmond/search-tooling-constrained'
]);

// CLAUDE.md, non-negotiable: missing data renders as nothing, never a
// placeholder. estCost/bestTimeOfDay are plain strings (not nullable in
// types.ts), and RecommendationList's {#if r.bestTimeOfDay} guard only
// suppresses a falsy value — 'N/A'/'Varies' would render literally
// ("· best at N/A"). Normalize the guides' placeholder strings to '' so the
// guard actually fires.
const PLACEHOLDER_VALUES = new Set(['N/A', 'Varies', 'TBD', 'Unknown']);
function stripPlaceholder(value) {
	return !value || PLACEHOLDER_VALUES.has(value) ? '' : value;
}

// M38: found while auditing statusNotes/scopeDecision for the same defect —
// two rec.note fields (pre-existing since M3) also carry a parenthetical about
// the guide-GENERATION run's own search-tool budget, not about the place being
// described. Same shoptalk class as D23/STATUS_NOTE_EXCLUSIONS above; redacted
// here rather than routed through city-overrides.json because the patch is to
// one string inside a recommendation, which that mechanism doesn't address at
// the field level. Kept text is verbatim from the guide, only the
// self-referential aside is dropped. See design/m38-guide-provenance-fields.md.
const NOTE_REDACTIONS = {
	'oklahoma-city/prototek-okc':
		'Founded 2013 by James Newman and Matt W. as an 11,000 sq ft workshop covering machining, ' +
		'electronics, woodworking, 3D printing, vinyl cutting and graphic design, with Arduino/hobby ' +
		'electronics and CAD classes. Public web presence stale for roughly a decade while directory ' +
		'listings persist; could not be re-verified this run.',
	'charlotte/local-honey-market':
		'No single flagship apiary brand was confirmed this run; Charlotte’s weekend farmers markets, ' +
		'including the Regional Farmers Market and 7th Street Market vendor rotation, are the reliable ' +
		'place to find jarred local honey.'
};

// Reviewed corrections that must survive regeneration (data/city-overrides.json).
// A guide value a human already rejected must not silently come back on the next
// re-run — without this, that class of finding is lost every time the transform
// runs. Applied AFTER mapping, in transformCity.
let OVERRIDES = {};
try {
	OVERRIDES = JSON.parse(readFileSync(join(ROOT, 'data/city-overrides.json'), 'utf8')).cities ?? {};
} catch {
	console.warn('note: data/city-overrides.json not found — no reviewed corrections applied');
}
const appliedOverrides = [];

// Entries a reviewer restored by hand (D24). Shaped like guide recs minus the
// fields the transform owns: `status` comes from the join and `rating` is null,
// so a restored venue can never smuggle back an asserted outcome.
const ADDITIVE_REQUIRED = ['id', 'name', 'categoryNum', 'source', 'interestTags', 'estCost', 'bestTimeOfDay', 'durationMin', 'note', 'reason'];
const ADDITIVE_FORBIDDEN = ['status', 'rating', 'verifiedOpen'];

function transformAdditive(entry, cityId) {
	const where = `city-overrides.json: ${cityId} additionalRecommendations "${entry.name ?? entry.id ?? '(unnamed)'}"`;
	for (const f of ADDITIVE_REQUIRED) {
		if (!(f in entry)) throw new Error(`${where}: missing required field "${f}".`);
	}
	for (const f of ADDITIVE_FORBIDDEN) {
		if (f in entry) {
			throw new Error(
				`${where}: must not set "${f}". The transform owns it — status comes from the ` +
				`takeout join and rating is null, so a restored entry cannot assert an outcome.`
			);
		}
	}
	const unknown = Object.keys(entry).filter((k) => !ADDITIVE_REQUIRED.includes(k));
	if (unknown.length) throw new Error(`${where}: unrecognized field(s) ${unknown.join(', ')}.`);

	const visited = Boolean(ATTENDANCE[cityId]?.[entry.id]);
	return {
		name: entry.name,
		categoryNum: entry.categoryNum,
		source: entry.source,
		status: visited ? 'attended' : 'unverified',
		interestTags: entry.interestTags,
		estCost: stripPlaceholder(entry.estCost),
		bestTimeOfDay: stripPlaceholder(entry.bestTimeOfDay),
		durationMin: entry.durationMin,
		district: null, // D33: restored venues weren't in the district review pass
		rating: null,
		note: entry.note,
		verifiedOpen: null
	};
}

function applyOverrides(city) {
	const patch = OVERRIDES[city.id];
	if (!patch) return city;
	for (const [field, spec] of Object.entries(patch)) {
		if (field === 'additionalRecommendations') {
			for (const entry of spec) city.recommendations.push(transformAdditive(entry, city.id));
			appliedOverrides.push(`${city.id}.+${spec.length}recs`);
			continue;
		}
		if (!(field in city)) {
			throw new Error(
				`city-overrides.json: "${city.id}.${field}" is not a field in the City schema. ` +
				`Overrides patch existing fields only — they are not a way to extend types.ts.`
			);
		}
		city[field] = spec.value;
		appliedOverrides.push(`${city.id}.${field}`);
	}
	return city;
}

// Would-return answers (D18), written by tools/rate/import.ts and keyed
// {cityId: {venue name: true | false | "never-went"}}. Kept outside the city files
// because this script rewrites those. "never-went" is recorded so the rater won't
// ask again; it is not a rating, so `rating` stays null.
let RATINGS = {};
try {
	RATINGS = JSON.parse(readFileSync(join(ROOT, 'data/ratings.json'), 'utf8')).cities ?? {};
} catch (err) {
	if (err.code !== 'ENOENT') throw err; // a corrupt file must not read as "nothing rated"
}

function applyRatings(city) {
	for (const [name, answer] of Object.entries(RATINGS[city.id] ?? {})) {
		const recs = city.recommendations.filter((r) => r.name === name);
		if (!recs.length) {
			throw new Error(`ratings.json: ${city.id} has no recommendation named "${name}". Was it renamed in the guide?`);
		}
		if (typeof answer === 'boolean') for (const r of recs) r.rating = answer;
	}
	return city;
}

// Confirmed-visit evidence from tools/join-takeout.mjs, keyed {citySlug: {recId}}.
// Optional: absent file just means no upgrades (the M3 behaviour).
let ATTENDANCE = {};
try {
	ATTENDANCE = JSON.parse(readFileSync(join(ROOT, 'data/attendance-matches.json'), 'utf8')).matches ?? {};
} catch {
	console.warn('note: data/attendance-matches.json not found — no visit upgrades applied');
}

// D21 (provisional) + D3 as redefined in M3.5. guide status -> site RecStatus.
// Isolated here as the one thing that gets re-run when more attendance
// evidence lands.
//
// Both unmatched outcomes are UNKNOWN, not negative:
//   retroactive-recommendation = "retro guide picked this; visit status unknown"
//   unverified                 = "guide listed this; outcome not established"
// A match upgrades to the visited value for that trip. Because topPlaces is
// truncated to ~top-10 per city, matches are a FLOOR — a non-match is not
// evidence of absence, and nothing downstream may render these as a rate.
function assignStatus(rec, guide) {
	const visited = Boolean(ATTENDANCE[guide.slug]?.[rec.id]);
	if (guide.tripStatus === 'retroactive-guide') {
		return visited ? 'attended-anyway' : 'retroactive-recommendation';
	}
	return visited ? 'attended' : 'unverified';
}

// ---------------------------------------------------------------------------
// Field-level transforms

function deriveStay(guide, cityIndexEntry) {
	// Guides are consistently 1 night low (they compute departure as last full
	// day, not checkout) — cityIndex.nights is the ground truth (verified
	// against M2's hand-transcribed DC: arrive 05-24 + nights 7 -> depart 05-31,
	// matching the reviewed washington-dc.json exactly).
	const nights = cityIndexEntry.nights;
	const arrive = guide.visitWindow.arrival;
	const [y, m, d] = arrive.split('-').map(Number);
	const departDate = new Date(Date.UTC(y, m - 1, d + nights));
	const depart = departDate.toISOString().slice(0, 10);
	return { arrive, depart, nights };
}

function citationsFromSource(source) {
	const { citedFrom, detail } = source;
	if (CLEAN_CITED_FROM.has(citedFrom)) {
		// D19: split multi-source detail into separate citations rather than
		// collapsing to one shared URL/label.
		return detail
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean)
			.map((label) => ({ source: citedFrom, label, url: null }));
	}
	// Fallback bucket: 'general/local knowledge' (+ confidence-suffix variants),
	// 'general-knowledge', and 'direct fetch, X'. None of these are a real
	// CitedSource enum member. detail here is editorial commentary ("long-running
	// RVA indie institution"), not a source name — do not fold it into the
	// citation. Per D19's corollary: never invent a URL, never invent an
	// attribution; label carries the real provenance string as recorded.
	const label = citedFrom.startsWith('direct fetch,')
		? citedFrom.slice('direct fetch,'.length).trim()
		: citedFrom;
	return [{ source: 'web-search', label, url: null }];
}

// Both en-dash and hyphen ranges appear ('30–45 min', '30-45 min'). Upper
// bound is the defensible default per design/m2-first-city.md's precedent
// (mechanical duration parsing is expect-some-off, documented not fixed).
function parseDurationMin(duration) {
	if (!duration || duration === 'N/A' || duration === 'Varies') return null;
	const hrMatch = duration.match(/(\d+(?:\.\d+)?)(?:\s*[–-]\s*(\d+(?:\.\d+)?))?\s*hr/);
	if (hrMatch) {
		const upper = hrMatch[2] ?? hrMatch[1];
		return Math.round(parseFloat(upper) * 60);
	}
	const minMatch = duration.match(/(\d+)(?:\s*[–-]\s*(\d+))?\s*min/);
	if (minMatch) {
		const upper = minMatch[2] ?? minMatch[1];
		return parseInt(upper, 10);
	}
	return null;
}

// D33: a guide's `district` is carried only through the review manifest. The
// raw guide value is never read here — M5f found 6 of 22 hand-checked DC
// neighbourhoods wrong, so an unreviewed value is exactly what D19 exists to
// keep off the page. Keyed `${guideSlug}/${recId}`; only `confirmed` and
// `corrected` verdicts carry a value, and it waits while `noteConflict` is set. See design/m41-district-review.md.
const DISTRICT_REVIEW = JSON.parse(readFileSync(join(ROOT, 'data/district-review.json'), 'utf8')).reviews;
const DISTRICT_VERDICTS = new Set(['confirmed', 'corrected', 'not-a-district', 'unverified']);

function reviewedDistrict(rec, guide) {
	const key = `${guide.slug}/${rec.id}`;
	const review = DISTRICT_REVIEW[key];
	if (!review) {
		if (rec.district) throw new Error(`district-review.json: no review for ${key} (guide says "${rec.district}")`);
		return null;
	}
	if (!DISTRICT_VERDICTS.has(review.verdict)) throw new Error(`district-review.json: ${key} bad verdict "${review.verdict}"`);
	const carries = review.verdict === 'confirmed' || review.verdict === 'corrected';
	if (carries !== (typeof review.value === 'string' && review.value.length > 0)) {
		throw new Error(`district-review.json: ${key} verdict "${review.verdict}" disagrees with value ${JSON.stringify(review.value)}`);
	}
	if (!review.evidence) throw new Error(`district-review.json: ${key} has no evidence`);
	// While the note still names the wrong place, the two would contradict each other on
	// the page. Clearing `noteConflict` once the note is settled brings the value back.
	return carries && !review.noteConflict ? review.value : null;
}

function transformRecommendation(rec, guide) {
	const categoryNum = CATEGORY_TO_NUM[rec.category];
	if (!categoryNum) {
		throw new Error(`${guide.slug}/${rec.id}: unknown category "${rec.category}"`);
	}
	return {
		name: rec.name,
		categoryNum,
		source: {
			type: guide.tripStatus === 'retroactive-guide' ? 'retro-guide' : 'guide',
			citedFrom: citationsFromSource(rec.source)
		},
		status: assignStatus(rec, guide),
		interestTags: rec.interestTags ?? [],
		estCost: stripPlaceholder(rec.cost),
		bestTimeOfDay: stripPlaceholder(rec.bestTime),
		durationMin: parseDurationMin(rec.duration),
		district: reviewedDistrict(rec, guide),
		rating: null, // D18 — nothing in the guides records a would-return signal
		note: NOTE_REDACTIONS[`${guide.slug}/${rec.id}`] ?? rec.note ?? '',
		verifiedOpen: null // do NOT infer from verificationFlag (source confidence, not open/closed)
	};
}

function transformFilmedHere(films) {
	const out = [];
	for (const film of films ?? []) {
		out.push({
			title: film.title,
			year: film.year ?? null,
			// guides record venue state (extant/unconfirmed/demolished), not visit
			// state — D9, do not conflate.
			locationVisited: null,
			visitNote: (film.locations ?? []).map((l) => l.note).filter(Boolean).join(' '),
			photoId: null // M7
		});
	}
	return out;
}

function transformBornHere(notablePeople) {
	const out = [];
	for (const p of notablePeople ?? []) {
		// Gate on a confirmed birthplace. Some guides explicitly disclaim
		// nativity in statusNotes (e.g. Boise's Martsch/Pushead: "described here
		// by association, not nativity") — putting them in bornHere would assert
		// what the source disclaims.
		if (!p.birthplace) continue;
		out.push({
			name: p.name,
			relevance: p.relevance ?? '',
			note: p.note ?? ''
		});
	}
	return out;
}

// M38 — see design/m38-guide-provenance-fields.md for which unmapped guide
// fields were judged safe to add and why the others weren't.

function transformCorrectionNote(popCulture) {
	const cn = popCulture?.correctionNote;
	if (!cn) return null;
	return { text: cn.text, citedFrom: cn.citedFrom ?? null };
}

function transformHonestGaps(gaps, guideSlug) {
	return (gaps ?? []).map((g) => {
		const categoryNum = CATEGORY_TO_NUM[g.category];
		if (!categoryNum) throw new Error(`${guideSlug}/honestGaps/${g.id}: unknown category "${g.category}"`);
		return { id: g.id, categoryNum, text: g.text, citedFrom: g.citedFrom ?? null };
	});
}

function transformStatusNotes(notes, guideSlug) {
	return (notes ?? [])
		.filter((n) => !STATUS_NOTE_EXCLUSIONS.has(`${guideSlug}/${n.id}`))
		.map((n) => ({ id: n.id, severity: n.severity, text: n.text }));
}

function transformCity(guide, cityIndexEntry) {
	const stay = deriveStay(guide, cityIndexEntry);
	return {
		id: cityIndexEntry.id,
		// cityIndex.name is a map-label abbreviation ("Okla. City", "Washington
		// DC") — deliberately not the city-page name. Guide city/state matches
		// DC's M2 file exactly ("Washington", "DC").
		name: guide.city,
		state: guide.state,
		tripId: cityIndexEntry.tripId,
		stay,
		coords: { lat: guide.coordinates.lat, lng: guide.coordinates.lng },
		elevationFt: guide.elevationFt ?? null,
		population: {
			cityProper: guide.population?.cityProper ?? null,
			metro: guide.population?.metro ?? null,
			// D23 — carried but not rendered; see types.ts. `fragmentationRatio` is
			// null in all 14 guides and has no schema home, so it is not carried.
			note: guide.population?.note ?? null
		},
		vibeWord: '',
		tagline: '',
		wouldILiveHere: { verdict: null, note: '' },
		fingerprint: {
			food: null,
			musicScene: null,
			weirdness: null,
			politicalEnergy: null,
			cost: null,
			interestCoverage: null
		},
		recommendations: guide.recommendations.map((r) => transformRecommendation(r, guide)),
		popCulture: {
			filmedHere: transformFilmedHere(guide.popCulture?.films),
			bornHere: transformBornHere(guide.popCulture?.notablePeople),
			correctionNote: transformCorrectionNote(guide.popCulture)
		},
		favorites: {
			meal: { what: '', where: '', note: '' },
			coffee: { what: '', where: '' },
			site: { what: '', note: '' },
			newFood: '',
			bestStranger: '',
			weirdestThing: ''
		},
		fieldNotes: {
			coffeePriceUsd: null,
			eggsDozenUsd: null,
			parkingEase: null,
			tapWater: null,
			strangerFriendliness: null,
			bartenderAskedWhereFrom: null,
			firstUnpromptedConversation: '',
			accentNote: '',
			roadQuality: null,
			yardSignRatio: ''
		},
		spend: null, // D20 — card-statement CSVs (M0) haven't landed
		photos: { hero: null, gallery: [], serialSubjects: {} },
		sources: guide.sources ?? [],
		scopeDecision: guide.scopeDecision ?? null,
		honestGaps: transformHonestGaps(guide.honestGaps, guide.slug),
		statusNotes: transformStatusNotes(guide.statusNotes, guide.slug)
	};
}

// ---------------------------------------------------------------------------
// Validation

function validateCity(city, guideSlug) {
	const errors = [];
	const req = (cond, msg) => { if (!cond) errors.push(msg); };
	req(typeof city.id === 'string' && city.id, 'missing id');
	req(typeof city.name === 'string' && city.name, 'missing name');
	req(typeof city.state === 'string' && city.state, 'missing state');
	req(['west', 'nola', 'south'].includes(city.tripId), `bad tripId "${city.tripId}"`);
	req(typeof city.stay.nights === 'number', 'stay.nights not a number');
	req(typeof city.coords.lat === 'number' && typeof city.coords.lng === 'number', 'bad coords');
	for (const rec of city.recommendations) {
		req(typeof rec.categoryNum === 'number' && rec.categoryNum >= 1 && rec.categoryNum <= 10,
			`rec "${rec.name}": bad categoryNum ${rec.categoryNum}`);
		req(['attended', 'planned-skipped', 'off-guide-discovery', 'closed-on-arrival', 'unverified',
			'attended-anyway', 'retroactive-recommendation'].includes(rec.status),
			`rec "${rec.name}": bad status "${rec.status}"`);
		req(Array.isArray(rec.source.citedFrom) && rec.source.citedFrom.length > 0,
			`rec "${rec.name}": empty citedFrom`);
		for (const c of rec.source.citedFrom) {
			req(['atlasobscura', 'tasteatlas', 'eater', 'timeout', 'web-search', 'local-tip', 'self'].includes(c.source),
				`rec "${rec.name}": bad citation source "${c.source}"`);
			req(c.url === null, `rec "${rec.name}": citation url should be null, got "${c.url}" (never synthesize)`);
		}
	}
	for (const g of city.honestGaps) {
		req(typeof g.categoryNum === 'number' && g.categoryNum >= 1 && g.categoryNum <= 10,
			`honestGap "${g.id}": bad categoryNum ${g.categoryNum}`);
	}
	for (const n of city.statusNotes) {
		req(['info', 'warning'].includes(n.severity), `statusNote "${n.id}": bad severity "${n.severity}"`);
	}
	if (errors.length) {
		throw new Error(`Validation failed for ${guideSlug}:\n  ${errors.join('\n  ')}`);
	}
}

// Cross-listed venue report (see design/m3-guide-ingest.md). crossListedIn
// holds category ids the same physical venue also belongs to, not venue ids —
// this can't be auto-paired reliably (needs fuzzy name matching), so it's
// emitted as a human-readable list for the review that happens alongside
// attendance reconciliation, per M2's cross-entry consistency rule.
function collectCrossListedReport(guide) {
	const rows = [];
	for (const rec of guide.recommendations) {
		if (rec.crossListedIn?.length) {
			rows.push(`  - **${rec.name}** (${guide.slug}, ${rec.category}) also listed in: ${rec.crossListedIn.join(', ')}`);
		}
	}
	return rows;
}

// ---------------------------------------------------------------------------
// Main

function main() {
	const cityIndex = JSON.parse(readFileSync(CITY_INDEX_PATH, 'utf8'));
	const cityIndexById = Object.fromEntries(cityIndex.map((c) => [c.id, c]));

	const guideFiles = readdirSync(GUIDES_DIR).filter((f) => f.endsWith('-guide.json'));
	const crossListedReport = [];
	const results = [];

	for (const file of guideFiles) {
		const guide = JSON.parse(readFileSync(join(GUIDES_DIR, file), 'utf8'));
		const cityId = SLUG_TO_CITY_ID[guide.slug];
		if (!cityId) throw new Error(`${file}: no cityIndex mapping for slug "${guide.slug}"`);
		const cityIndexEntry = cityIndexById[cityId];
		if (!cityIndexEntry) throw new Error(`${file}: cityIndex has no entry for "${cityId}"`);

		const city = applyRatings(applyOverrides(transformCity(guide, cityIndexEntry)));
		validateCity(city, guide.slug);
		crossListedReport.push(...collectCrossListedReport(guide));
		results.push({ cityId, city, guideSlug: guide.slug });
	}

	// Ground-truth check before writing anything. DC is now transform-built like
	// every other city (M3.6), so this no longer compares against a separate
	// hand-transcription — it stays as a regression guard on the nights rule
	// (cityIndex nights + guide arrival -> depart), pinned to the one stay that
	// was verified by hand against the real itinerary.
	const dcResult = results.find((r) => r.cityId === 'washington-dc');
	const expectedDcStay = { arrive: '2026-05-24', depart: '2026-05-31', nights: 7 };
	if (JSON.stringify(dcResult.city.stay) !== JSON.stringify(expectedDcStay)) {
		throw new Error(
			`Ground-truth check failed: derived DC stay ${JSON.stringify(dcResult.city.stay)} ` +
			`does not match the hand-verified record ${JSON.stringify(expectedDcStay)}`
		);
	}
	console.log('Ground-truth check passed: derived DC stay matches the hand-verified record.');

	if (DRY_RUN) {
		console.log(`Dry run: would write ${results.length} city files.`);
		console.log(`Overrides applied: ${appliedOverrides.length ? appliedOverrides.join(', ') : 'none'}`);
		console.log(`Cross-listed groups found: ${crossListedReport.length}`);
		return;
	}

	for (const { cityId, city } of results) {
		const path = join(CITIES_DIR, `${cityId}.json`);
		writeFileSync(path, JSON.stringify(city, null, 2) + '\n');
		console.log(`wrote ${path}`);
	}
	console.log(`overrides applied: ${appliedOverrides.length ? appliedOverrides.join(', ') : 'none'}`);

	// Per-city rollups for the pages that need counts rather than content.
	// Landing, colophon, /data and the chapter pages between them used to pull
	// every city's full JSON into the client bundle — 787 recommendations with
	// their notes — to compute a handful of totals. Only /city/[slug] needs a
	// whole city. Derived here, never typed, so it cannot drift from the files
	// it summarizes.
	const summary = results
		.map(({ city }) => {
			const recs = city.recommendations;
			const count = (...s) => recs.filter((r) => s.includes(r.status)).length;
			return {
				id: city.id,
				name: city.name,
				state: city.state,
				tripId: city.tripId,
				// cityProper/metro only. `population.note` is D23 authoring prose
				// that no surface renders — shipping it to the browser would send
				// the one field the site deliberately keeps unrendered.
				population: { cityProper: city.population.cityProper, metro: city.population.metro },
				recCount: recs.length,
				confirmedCount: count('attended', 'attended-anyway'),
				unknownCount: count('unverified', 'retroactive-recommendation'),
				ratedCount: recs.filter((r) => r.rating !== null).length
			};
		})
		.sort((a, b) => a.id.localeCompare(b.id));
	const summaryPath = join(CITIES_DIR, '..', 'citySummary.json');
	writeFileSync(summaryPath, JSON.stringify({
		note: 'Derived from cities/*.json by tools/ingest-guides.mjs — do not edit. Counts only, so aggregate pages need not ship the whole corpus.',
		cities: summary
	}, null, 2) + '\n');
	console.log(`wrote ${summaryPath} (${summary.length} cities)`);

	// Emit the cross-listed report as a fenced block the M3 doc can quote.
	const reportPath = join(ROOT, 'tools/.cross-listed-report.md');
	writeFileSync(reportPath, `Cross-listed venue groups (${crossListedReport.length}):\n\n${crossListedReport.join('\n')}\n`);
	console.log(`wrote ${reportPath} (${crossListedReport.length} groups) — fold into design/m3-guide-ingest.md`);
}

main();
