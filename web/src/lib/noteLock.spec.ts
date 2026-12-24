import { describe, expect, it } from 'vitest';
import { isLocked, lockedUnder, lockReason } from './noteLock';
import type { Note } from './sync/entities';

const note = (id: string, parentId: string | null, extra: Partial<Note> = {}): Note => ({
	id,
	subnotebookId: 'p1',
	unfiledBy: null,
	createdBy: 'u1',
	createdAt: '2026-12-01T00:00:00Z',
	parentId,
	templateId: null,
	day: null,
	aliases: [],
	tags: [],
	pictureId: null,
	icon: '',
	pinnedAt: null,
	archivedAt: null,
	title: id,
	body: '',
	sortKey: 'a0',
	deletedAt: null,
	lockedBy: null,
	lockedAt: null,
	...extra
});

const locked = { lockedBy: 'u1', lockedAt: '2026-12-05T10:00:00Z' };

describe('locked notes', () => {
	const notes = [
		note('main', null),
		note('plan', 'main'),
		note('beds', 'plan'),
		note('raised', 'beds', { ...locked, title: 'Raised beds' }),
		note('other', 'main', locked),
		note('gone', 'other', { ...locked, deletedAt: '2026-12-01T00:00:00Z' })
	];

	it('says whether a note is locked', () => {
		expect(isLocked(notes[3])).toBe(true);
		expect(isLocked(notes[1])).toBe(false);
		expect(isLocked(undefined)).toBe(false);
	});

	it('finds a locked note anywhere under one, but not in the trash', () => {
		expect(lockedUnder(notes, 'plan')?.id).toBe('raised');
		expect(lockedUnder(notes, 'beds')?.id).toBe('raised');
		expect(lockedUnder(notes, 'raised')).toBeNull();
		expect(
			lockedUnder([note('a', null), note('b', 'a', { deletedAt: 'x', ...locked })], 'a')
		).toBeNull();
	});

	it('gives the reason a note cannot be renamed, moved or deleted', () => {
		expect(lockReason(notes, 'other', 'rename')).toBe(
			'This note is locked. Unlock it to rename it.'
		);
		expect(lockReason(notes, 'plan', 'rename')).toBeNull();
		// One without a title goes by its first line.
		expect(
			lockReason(
				[note('a', null), note('b', 'a', { ...locked, title: '', body: 'Buy *seeds*' })],
				'a',
				'move'
			)
		).toBe('The note "Buy seeds" under this one is locked. Unlock it to move this one.');
		expect(lockReason(notes, 'plan', 'delete')).toBe(
			'The note "Raised beds" under this one is locked. Unlock it to delete this one.'
		);
		expect(lockReason(notes, 'beds', 'move')).toBe(
			'The note "Raised beds" under this one is locked. Unlock it to move this one.'
		);
		expect(lockReason(notes, 'raised', 'move')).toBe('This note is locked. Unlock it to move it.');
	});

	it('goes no further than the notes there are, whatever their shape', () => {
		const loop = [note('a', 'b'), note('b', 'a')];
		expect(lockedUnder(loop, 'a')).toBeNull();
	});
});
