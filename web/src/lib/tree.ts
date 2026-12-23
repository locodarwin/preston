// Trees kept as flat lists, each row naming the one it is in. Pure, so the
// rules are tested without a replica.

interface InTree {
	id: string;
	parentId: string | null;
}

/** What is inside a row of a tree at every depth, each after the one it is in. */
export function under<T extends InTree>(all: T[], id: string): T[] {
	const kids = byParent(all);
	const out: T[] = [];
	const seen = new Set([id]);
	const walk = (parent: string) => {
		for (const x of kids.get(parent) ?? []) {
			if (seen.has(x.id)) continue;
			seen.add(x.id);
			out.push(x);
			walk(x.id);
		}
	};
	walk(id);
	return out;
}

/**
 * The rows by the one they are in, in the order given, null for the top. A row
 * in one that is not in the list is at the top: a page may arrive before the
 * page it is under, or without it.
 */
export function byParent<T extends InTree>(all: T[]): Map<string | null, T[]> {
	const here = new Set(all.map((x) => x.id));
	const out = new Map<string | null, T[]>();
	for (const x of all) {
		const parent = x.parentId !== null && here.has(x.parentId) ? x.parentId : null;
		const list = out.get(parent);
		if (list) list.push(x);
		else out.set(parent, [x]);
	}
	return out;
}

/** Of the rows picked, those that are not inside another of them. */
export function outermost<T extends InTree>(all: T[], ids: Iterable<string>): T[] {
	const byId = new Map(all.map((x) => [x.id, x]));
	const picked = new Set(ids);
	return [...picked].flatMap((id) => {
		const row = byId.get(id);
		if (!row) return [];
		const seen = new Set([id]);
		for (let up = row.parentId; up !== null && !seen.has(up); up = byId.get(up)?.parentId ?? null) {
			if (picked.has(up)) return [];
			seen.add(up);
		}
		return [row];
	});
}

/**
 * What comes back from the trash with a row of a tree: the deleted ones above
 * it, then it, then what was deleted with it, each after the one it is in.
 */
export function comeBack<T extends InTree & { deletedAt: string | null }>(all: T[], row: T): T[] {
	const above: T[] = [];
	for (
		let up = all.find((x) => x.id === row.parentId);
		up?.deletedAt && !above.includes(up);
		up = all.find((x) => x.id === up!.parentId)
	)
		above.unshift(up);
	return [...above, row, ...under(all, row.id).filter((x) => x.deletedAt === row.deletedAt)];
}
