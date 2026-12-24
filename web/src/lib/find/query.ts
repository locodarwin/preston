// What someone typed to search, as what is asked: words, "exact words", and
// tag:, in:, by:, after: and before:, each with - before it for what is not
// wanted. Whatever is none of them is words, so nothing typed is an error. The
// server reads it the same way (server/internal/find/query.go), and
// shared/search-vectors.json holds the two to the same answers.
import { squeeze } from '../noteName';

export type Asked = 'words' | 'tag' | 'in' | 'by' | 'after' | 'before';

export interface Term {
	op: Asked;
	value: string;
	not: boolean;
}

/** The most characters of a search. */
export const MAX_QUERY = 500;

const QUOTES = '"“”„';
const OPERATOR = /^(tag|in|by|after|before):/i;
const isBlank = (c: string) => squeeze(`x${c}x`) === 'x x';

/** The terms of a search, in the order they were typed. */
export function parseQuery(typed: string): Term[] {
	const out: Term[] = [];
	const text = typed;
	let i = 0;
	/** What is quoted from here on, up to the next quote or the end. */
	const quoted = () => {
		const start = ++i;
		while (i < text.length && !QUOTES.includes(text[i])) i++;
		return squeeze(text.slice(start, i++));
	};
	const word = () => {
		const start = i;
		while (i < text.length && !isBlank(text[i])) i++;
		return text.slice(start, i);
	};
	while (i < text.length) {
		if (isBlank(text[i])) {
			i++;
			continue;
		}
		const next = text[i + 1];
		const not = text[i] === '-' && next !== '-' && next !== undefined && !isBlank(next);
		if (not) i++;
		const add = (op: Asked, value: string) => {
			if (value && !(op === 'words' && value === '-')) out.push({ op, value, not });
		};
		if (QUOTES.includes(text[i])) {
			add('words', quoted());
			continue;
		}
		const m = OPERATOR.exec(text.slice(i, i + 8));
		if (!m) {
			add('words', word());
			continue;
		}
		const op = m[1].toLowerCase() as Asked;
		i += m[0].length;
		const value = QUOTES.includes(text[i] ?? ' ') ? quoted() : word();
		if (op === 'tag') add(op, value.replace(/^#+|\/+$/g, ''));
		else if ((op === 'after' || op === 'before') && value && !isDay(value))
			add('words', m[0] + value);
		else add(op, value);
	}
	return out;
}

/** Whether a text is a day there is, as 2026-01-31. */
export function isDay(text: string): boolean {
	const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(text);
	if (!m) return false;
	const [year, month, day] = m.slice(1).map(Number);
	if (year < 1 || month < 1 || month > 12 || day < 1) return false;
	const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
	return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}
