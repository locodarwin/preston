/** A number of bytes as people read it. */
export function sizeWords(n: number): string {
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
	if (n < 1024 * 1024 * 1024) {
		const mb = n / 1024 / 1024;
		return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
	}
	return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
