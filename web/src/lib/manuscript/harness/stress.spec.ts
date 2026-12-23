// Many random histories of two people, for as long as asked. Run by hand:
//   STRESS=60 FROM=0 npx vitest run --silent=false src/lib/manuscript/harness/stress.spec.ts
// STRESS is seconds for each kind, FROM the first seed; give each of several
// processes a FROM of its own. A seed that fails goes among the fixed ones in
// manuscript.spec.ts. The same over the app's own engine: sync/bookLoop.spec.ts.
import { describe, expect, it } from 'vitest';
import { alone } from './alone';
import { deleting, keeping, loop, together, undoing } from './wander';

const seconds = Number(process.env.STRESS ?? 0);
const from = Number(process.env.FROM ?? 0);
const kinds = { keeping, together, undoing, deleting };

describe.runIf(seconds > 0)('two people, for a while', () => {
	it.each(Object.keys(kinds) as (keyof typeof kinds)[])(
		'%s',
		async (name) =>
			expect(await loop(name, (seed) => kinds[name](seed), { seconds, from })).toHaveLength(0),
		seconds * 1000 + 30_000
	);
});

it.runIf(seconds > 0)(
	'one person, undone and done again',
	async () => {
		const until = performance.now() + seconds * 1000;
		for (let seed = from; performance.now() < until; seed++)
			expect(await alone(seed), `history ${seed}`).toBeNull();
	},
	seconds * 1000 + 30_000
);
