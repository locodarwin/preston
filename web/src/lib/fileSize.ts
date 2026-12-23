/** A size in bytes as people say it. */
export function fileSize(n: number): string {
	if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(1)} GB`;
	if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
	if (n >= 1 << 10) return `${Math.round(n / (1 << 10))} KB`;
	return `${n} bytes`;
}
