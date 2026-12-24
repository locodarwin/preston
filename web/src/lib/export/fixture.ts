/** The smallest picture there is, for tests. */
export const pngOf = () =>
	Uint8Array.from(
		atob(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
		),
		(c) => c.charCodeAt(0)
	);
