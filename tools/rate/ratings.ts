import { existsSync, readFileSync } from 'node:fs';

export type Answer = boolean | 'never-went';

export const RATINGS_PATH = new URL('../../data/ratings.json', import.meta.url);

/** {cityId: {venue name: answer}}; empty until the first import. */
export function readRatings(): Record<string, Record<string, Answer>> {
	return existsSync(RATINGS_PATH) ? JSON.parse(readFileSync(RATINGS_PATH, 'utf8')).cities : {};
}
