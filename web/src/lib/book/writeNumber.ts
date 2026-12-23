// A chapter's or a part's number as its heading writes it.

/** How chapter and part numbers are written. */
export const NUMBER_STYLES = ['words', 'digits', 'roman', 'none'] as const;
export type NumberStyle = (typeof NUMBER_STYLES)[number];

const ONES =
	'One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(
		' '
	);
const TENS = 'Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety'.split(' ');

function inWords(n: number): string {
	if (n < 20) return ONES[n - 1];
	if (n < 100) return TENS[Math.floor(n / 10) - 2] + (n % 10 ? `-${ONES[(n % 10) - 1]}` : '');
	const rest = n % 100;
	return `${ONES[Math.floor(n / 100) - 1]} Hundred${rest ? ` ${inWords(rest)}` : ''}`;
}

function inRoman(n: number): string {
	const steps: [number, string][] = [
		[1000, 'M'],
		[900, 'CM'],
		[500, 'D'],
		[400, 'CD'],
		[100, 'C'],
		[90, 'XC'],
		[50, 'L'],
		[40, 'XL'],
		[10, 'X'],
		[9, 'IX'],
		[5, 'V'],
		[4, 'IV'],
		[1, 'I']
	];
	let out = '';
	for (const [value, sign] of steps)
		while (n >= value) {
			out += sign;
			n -= value;
		}
	return out;
}

/** A number as headings write it. Words are English's; another language gets digits. */
export function writeNumber(n: number, style: NumberStyle, language = 'en'): string {
	if (style === 'none' || n < 1) return '';
	if (style === 'roman' && n < 4000) return inRoman(n);
	if (style === 'words' && n < 1000 && /^en\b/i.test(language)) return inWords(n);
	return String(n);
}
