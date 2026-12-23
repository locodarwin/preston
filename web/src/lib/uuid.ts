// UUIDs, random and in order of time. crypto.randomUUID exists only on HTTPS and
// localhost, and Preston must also work over plain HTTP on a home network;
// crypto.getRandomValues works everywhere.

/** A random (version 4) UUID. */
export function uuid(): string {
	if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
	return written(crypto.getRandomValues(new Uint8Array(16)), 4);
}

/** A UUID that begins with when it was made (version 7), for whoever sees only the ID. */
export function timedUuid(at = Date.now()): string {
	const b = crypto.getRandomValues(new Uint8Array(16));
	for (let i = 5, rest = at; i >= 0; i--, rest = Math.floor(rest / 256)) b[i] = rest % 256;
	return written(b, 7);
}

/** When a UUID was made, in milliseconds, or null for one that does not say. */
export function madeAt(id: string): number | null {
	const m = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.exec(id);
	return m && parseInt(m[1] + m[2], 16);
}

function written(b: Uint8Array, version: number): string {
	b[6] = (b[6] & 0x0f) | (version << 4);
	b[8] = (b[8] & 0x3f) | 0x80;
	const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
