import { describe, expect, it } from 'vitest';
import { countWords } from './words';
import { BREAK, compare, restoring, type Row } from './compare';
import { blocksOfText } from './read';

const blocks = (text: string) => blocksOfText(text);
const words = (r: Row) =>
	(r.changes ?? [])
		.map((c) =>
			c.kind === 'same' ? c.text : c.kind === 'added' ? `{+${c.text}+}` : `[-${c.text}-]`
		)
		.join('')
		.replaceAll(BREAK, '¶');
const show = (then: string, now: string) =>
	compare(blocks(then), blocks(now)).rows.map((r) => (r.changes ? words(r) : r.kind));

const PROSE = [
	'The ledger had been wet once and dried badly. Ines opened it carefully, the way her father had taught her, at the place marked by the ribbon.',
	'Every one but the Merrow.',
	'“You’re late,” said Tomas from the doorway. He had his coat on already. “The bell went an hour ago.”',
	'He looked. He was a careful man and he looked for a long time.'
];

describe('compare', () => {
	it('shows a phrase put in place of another whole, and one put in alone', () => {
		const now = [...PROSE];
		now[2] = PROSE[2].replace(
			'already.',
			'already, the good one, which meant he wanted something.'
		);
		now[3] = 'He looked. He was a tired man and he looked for a long time.';
		expect(show(PROSE.join('\n\n'), now.join('\n\n'))).toEqual([
			'same',
			'same',
			'“You’re late,” said Tomas from the doorway. He had his coat on already{+, the good one, which meant he wanted something+}. “The bell went an hour ago.”',
			'He looked. He was a [-careful-]{+tired+} man and he looked for a long time.'
		]);
	});

	it('sees the letter in a code for one, and nothing in how a text is written', () => {
		expect(
			show('It is **s**&#97;lt &amp; *“ice,*&#8221; x', 'It is **s**alt & *“ice,*” x')
		).toEqual(['same']);
		expect(show('It is **s**&#97;lt', 'It is **s**and')).toEqual(['It is [-salt-]{+sand+}']);
	});

	it('counts the words that went and came, which come to the difference in length', () => {
		const now = [PROSE[0].replace('carefully, the way her father had taught her, ', ''), PROSE[3]];
		const c = compare(blocks(PROSE.join('\n\n')), blocks(now.join('\n\n')));
		const total = (t: string[]) => countWords(t.join(' '));
		expect(c.added - c.removed).toBe(total(now) - total(PROSE));
		expect(c.added).toBe(0);
		expect(c.removed).toBeGreaterThan(20);
	});

	it('knows a paragraph that was split, or joined, from one that was rewritten', () => {
		const [a, b] = ['She turned the map so he could see.', 'Look at the sixth of Thaw, she said.'];
		const split = compare(blocks(`${a} ${b}`), blocks(`${a}\n\n${b}`));
		expect(split.rows).toHaveLength(1);
		expect([split.removed, split.added]).toEqual([0, 0]);
		expect(split.rows[0].now).toEqual([0, 2]);
		expect(words(split.rows[0])).toContain('¶');
		const joined = compare(blocks(`${a}\n\n${b}`), blocks(`${a} ${b}`));
		expect(joined.rows).toHaveLength(1);
		expect([joined.removed, joined.added]).toEqual([0, 0]);
	});

	it('takes a paragraph with nothing in common for another one', () => {
		expect(show('Rain fell on the harbor all night.', 'Tomas laughed.')).toEqual([
			'removed',
			'added'
		]);
	});

	it('says so when only the look of the words changed', () => {
		expect(show('The *Merrow* came in.', 'The Merrow came in.')).toEqual(['The Merrow came in.']);
		const c = compare(blocks('The *Merrow* came in.'), blocks('The Merrow came in.'));
		expect(c.rows[0].kind).toBe('format');
		expect([c.removed, c.added]).toEqual([0, 0]);
	});

	it('takes no notice of what Markdown does not keep', () => {
		const schema = blocks('x')[0].type.schema;
		const line = (t: string) => schema.nodes.paragraph.create(null, t ? schema.text(t) : null);
		const c = compare(blocks('One line.\n\nAnother.'), [
			line('One line. '),
			line('Another.'),
			line('')
		]);
		expect(c.rows.map((r) => r.kind)).toEqual(['same', 'same']);
	});

	it('goes into a list and a quote', () => {
		const c = compare(
			blocks('- bread\n- two eggs\n- salt'),
			blocks('- bread\n- three eggs\n- salt')
		);
		expect(c.rows).toHaveLength(1);
		expect(c.rows[0].inner!.map((r) => r.kind)).toEqual(['same', 'changed', 'same']);
		expect([c.removed, c.added]).toEqual([1, 1]);
	});

	it('finds one line that changed among a thousand, and gives up on nothing when all did', () => {
		const long = Array.from({ length: 1000 }, (_, i) => `Line ${i} of the tide table, at noon.`);
		const one = [...long];
		one[500] = 'Line 500 of the tide table, at dusk.';
		const c = compare(blocks(long.join('\n\n')), blocks(one.join('\n\n')));
		expect(c.rows.filter((r) => r.kind !== 'same')).toHaveLength(1);
		expect([c.removed, c.added]).toEqual([1, 1]);
		const all = compare(
			blocks(long.join('\n\n')),
			blocks(long.map((l) => `${l} Again.`).join('\n\n'))
		);
		expect([all.removed, all.added]).toEqual([0, 1000]);
	});

	it('reads a text of letters with no spaces between words', () => {
		const c = compare(blocks('雨が降っている。彼は来た。'), blocks('雪が降っている。彼は来た。'));
		expect(words(c.rows[0])).toBe('[-雨-]{+雪+}が降っている。彼は来た。');
	});
});

describe('restoring', () => {
	it('puts back what differs and names nothing else', () => {
		const then = blocks(PROSE.join('\n\n'));
		const now = blocks(
			['New first line.', PROSE[0], PROSE[1], `${PROSE[3]} Then he left.`].join('\n\n')
		);
		const { rows } = compare(then, now);
		const edits = restoring(rows, then);
		expect(edits.map((e) => [e.from, e.to, e.blocks.length])).toEqual([
			[0, 1, 0],
			[3, 4, 2]
		]);
		const back = [...now];
		for (const e of [...edits].reverse()) back.splice(e.from, e.to - e.from, ...e.blocks);
		expect(compare(then, back).rows.every((r) => r.kind === 'same')).toBe(true);
	});
});
