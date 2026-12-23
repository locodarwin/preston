import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotebookTheme } from '../sync/entities';
import { blank } from './document';
import {
	MAX_ANSWERS,
	suggestion,
	withAnswer,
	notebookDoc,
	notebookThemes
} from './notebookThemes.svelte';

const ID = '0b5c4f6e-8a1d-4c2e-9f3a-1d2e3f4a5b6c';

function row(over: Partial<NotebookTheme> = {}): NotebookTheme {
	return {
		id: ID,
		name: 'Harbor',
		body: { ...blank('calm', 'My harbor'), id: '1d2e3f4a-5b6c-4f6e-8a1d-0b5c4f6e9f3a' },
		sourceId: null,
		suggestedAt: null,
		publishedBy: null,
		publishedAt: null,
		sortKey: 'a0',
		...over
	};
}

describe('notebook themes', () => {
	it('read a row as a document under its own id and name', () => {
		const doc = notebookDoc(row());
		expect(doc?.id).toBe(ID);
		expect(doc?.name).toBe('Harbor');
		expect(doc?.base).toBe('calm');
		expect(notebookDoc(row({ body: 'a theme' }))).toBeNull();
		expect(notebookDoc(row({ body: [] }))).toBeNull();
		expect(notebookDoc(row({ body: { preston: 'template' } }))).toBeNull();
	});

	it('read the same body as the same document, until its name changes', () => {
		const r = row();
		expect(notebookDoc(r)).toBe(notebookDoc({ ...r }));
		expect(notebookDoc({ ...r, name: 'Pier' })?.name).toBe('Pier');
	});

	it('tell the picker only when what is offered changes', () => {
		const list = [row()];
		notebookThemes.offer({ ws: 'ws1', wsName: 'Acme Studio', list });
		const first = notebookThemes.offered;
		notebookThemes.offer({ ws: 'ws1', wsName: 'Acme Studio', list: list.map((t) => ({ ...t })) });
		expect(notebookThemes.offered).toBe(first);
		notebookThemes.offer({
			ws: 'ws1',
			wsName: 'Acme Studio',
			list: [{ ...list[0], name: 'Pier' }]
		});
		expect(notebookThemes.offered).not.toBe(first);
		notebookThemes.offer(null);
		expect(notebookThemes.offered).toBeNull();
	});

	it('suggest the one suggested last', () => {
		const a = row({ id: 'a', suggestedAt: '2026-11-01T10:00:00Z' });
		const b = row({ id: 'b', suggestedAt: '2026-11-01T11:00:00Z' });
		const c = row({ id: 'c' });
		expect(suggestion([a, b, c])?.id).toBe('b');
		expect(suggestion([c])).toBeUndefined();
	});

	it('keep each answer once, the newest last, up to the limit', () => {
		expect(withAnswer(['a', 'b'], 'a')).toEqual(['b', 'a']);
		const many = Array.from({ length: MAX_ANSWERS }, (_, i) => `t${i}`);
		const next = withAnswer(many, 'new');
		expect(next).toHaveLength(MAX_ANSWERS);
		expect(next[0]).toBe('t1');
		expect(next.at(-1)).toBe('new');
	});
});

describe('the notebook theme in use', () => {
	const stored = new Map<string, string>();
	beforeEach(() => {
		stored.clear();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => stored.get(k) ?? null,
			setItem: (k: string, v: string) => void stored.set(k, v),
			removeItem: (k: string) => void stored.delete(k)
		});
		notebookThemes.forget();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('is kept on the device, and marked gone when no longer offered', () => {
		const doc = notebookDoc(row())!;
		notebookThemes.keep('ws1', 'Acme Studio', doc, 'u1');
		expect(notebookThemes.get(ID)?.name).toBe('Harbor');
		expect(notebookThemes.get('another')).toBeUndefined();
		const kept = JSON.parse(localStorage.getItem('preston.notebookTheme')!);
		expect(kept).toMatchObject({ ws: 'ws1', wsName: 'Acme Studio', gone: false, user: 'u1' });
		notebookThemes.lose();
		expect(notebookThemes.kept?.gone).toBe(true);
		// Still drawn while gone, until another is chosen.
		expect(notebookThemes.get(ID)).toBeDefined();
		// Offered again (an unpublish undone): no longer gone.
		notebookThemes.keep('ws1', 'Acme Studio', doc, 'u1');
		expect(notebookThemes.kept?.gone).toBe(false);
	});

	it('goes when someone else signs in here', () => {
		notebookThemes.keep('ws1', 'Acme Studio', notebookDoc(row())!, 'u1');
		notebookThemes.connect('u1');
		expect(notebookThemes.kept).not.toBeNull();
		notebookThemes.connect('u2');
		expect(notebookThemes.kept).toBeNull();
		expect(localStorage.getItem('preston.notebookTheme')).toBeNull();
	});
});
