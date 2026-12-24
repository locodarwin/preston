import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { headless } from './headless';
import { linkAlone, nameLink } from './linkTitle';

const PAGE = 'https://example.org/bread?x=1';
const link = { type: 'text', text: PAGE, marks: [{ type: 'link', attrs: { href: PAGE } }] };

function pasted() {
	const h = headless(new Y.Doc(), []);
	h.editor.commands.setContent({
		type: 'doc',
		content: [{ type: 'paragraph', content: [{ type: 'text', text: 'See ' }, link] }]
	});
	h.editor.commands.focus('end');
	h.editor.commands.setTextSelection(1 + 4 + PAGE.length);
	return h;
}

it('takes an address on its own that leads to another site', () => {
	expect(linkAlone(` ${PAGE}\n`, 'https://notes.example')).toBe(PAGE);
	for (const not of [
		'https://notes.example/notes?id=1',
		`${PAGE} and more`,
		'https://example.org/cat.png',
		'mailto:a@example.org',
		'words'
	])
		expect(linkAlone(not, 'https://notes.example'), not).toBeNull();
});

it('gives the link its title, with what was typed after it left alone', async () => {
	const { editor } = pasted();
	let answer!: (title: string | null) => void;
	const done = nameLink(editor, PAGE, () => new Promise((r) => (answer = r)));
	editor.view.dispatch(
		editor.state.tr.insertText('!', editor.state.selection.from).setStoredMarks([])
	);
	answer('Bread');
	await done;
	expect(editor.state.doc.textContent.startsWith('See Bread')).toBe(true);
	expect(editor.state.doc.textContent).not.toContain('example');
	const node = editor.state.doc.firstChild!.child(1);
	expect(node.marks[0].attrs.href).toBe(PAGE);
});

it('leaves an address without a title, or that was changed meanwhile', async () => {
	const { editor } = pasted();
	await nameLink(editor, PAGE, async () => null);
	expect(editor.state.doc.textContent).toBe(`See ${PAGE}`);
	let answer!: (title: string | null) => void;
	const done = nameLink(editor, PAGE, () => new Promise((r) => (answer = r)));
	const { from } = editor.state.selection;
	editor.view.dispatch(editor.state.tr.delete(from - 3, from - 1));
	const now = editor.state.doc.textContent;
	answer('Bread');
	await done;
	expect(editor.state.doc.textContent).toBe(now);
});
