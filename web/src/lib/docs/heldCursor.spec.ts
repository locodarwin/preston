import { Schema } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';
import { placeNow } from './heldCursor';

const schema = new Schema({
	nodes: { doc: { content: 'p+' }, p: { content: 'text*' }, text: {} }
});
const doc = (...lines: string[]) =>
	schema.node(
		'doc',
		null,
		lines.map((l) => schema.node('p', null, l ? [schema.text(l)] : []))
	);

/** The first with its cursor at |, and where that is in the second. */
function moved(from: string[], to: string[]) {
	const at = from.join('  ').indexOf('|') + 1;
	const now = placeNow(doc(...from.map((l) => l.replace('|', ''))), doc(...to), at);
	const text = to.join('  ');
	return `${text.slice(0, now - 1)}|${text.slice(now - 1)}`;
}

describe('a cursor in a text that was built again', () => {
	it('stays where it was when nothing changed, or only what is after it', () => {
		expect(moved(['High| tide'], ['High tide'])).toBe('High| tide');
		expect(moved(['High| tide at six'], ['High tide'])).toBe('High| tide');
	});
	it('goes to where the words before it were taken out', () => {
		expect(moved(['High and dry| tide'], ['High tide'])).toBe('High| tide');
		expect(moved(['High and| dry tide'], ['High tide'])).toBe('High |tide');
	});
	it('stays by its words when something above was taken out or came in', () => {
		expect(moved(['One two', 'High| tide'], ['One', 'High tide'])).toBe('One  High| tide');
		expect(moved(['One', 'High| tide'], ['One two', 'High tide'])).toBe('One two  High| tide');
		expect(moved(['One', 'Two', 'High| tide'], ['One', 'High tide'])).toBe('One  High| tide');
	});
	it('is not put off by letters that are alike', () => {
		expect(moved(['aaa|b'], ['ab'])).toBe('a|b');
		expect(moved(['ab|'], ['aaab'])).toBe('aaab|');
	});
});
