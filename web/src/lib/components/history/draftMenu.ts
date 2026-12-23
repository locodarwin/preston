// What can be done with a draft, from its More button and a right-click.
import type { MenuItem, MenuSpec } from '../../contextMenu.svelte';
import { bringBackDraft, deleteDraft, draftById, mayDeleteDrafts, type Draft } from '../../drafts';
import { engine } from '../../sync/engine.svelte';
import { toasts } from '../../toasts.svelte';
import { ui } from '../../ui.svelte';
import { failureOf, type BookHistory } from './history.svelte';

export function draftMenu(
	history: BookHistory,
	draft: Draft,
	ask: { restore: () => void; discard: () => void }
): MenuSpec {
	const { ws, projectId } = history;
	const pick = (view: BookHistory['view']) => {
		history.draft = draft.id;
		history.view = view;
	};
	const items: MenuItem[] = [
		{ id: 'read', label: 'Read', run: () => pick({ kind: 'read', draft: draft.id }) },
		{
			id: 'compare',
			label: 'Compare with now',
			run: () => pick({ kind: 'changes', before: draft.id, after: null })
		}
	];
	const before = history.drafts[history.drafts.findIndex((d) => d.id === draft.id) + 1];
	if (before)
		items.push({
			id: 'compare-before',
			label: `Compare with ${before.name}`,
			run: () => pick({ kind: 'changes', before: before.id, after: draft.id })
		});
	if (history.mayMake && draft.state !== 'refused')
		items.push('separator', {
			id: 'edit',
			label: 'Rename or edit note…',
			run: () => ui.editDraft(draft.id)
		});
	if (history.mayMake && history.mayWrite)
		items.push({
			id: 'restore',
			label: 'Restore the book…',
			unavailable: history.whyNot(draft) || undefined,
			run: ask.restore
		});
	if (draft.state !== 'saved')
		items.push('separator', {
			id: 'discard',
			label: 'Discard…',
			danger: true,
			run: ask.discard
		});
	else if (mayDeleteDrafts(ws, projectId))
		items.push('separator', {
			id: 'delete',
			label: 'Move to the trash',
			danger: true,
			run: () => trash(history, draft)
		});
	return { name: draft.name, kind: 'draft actions', items };
}

async function trash(history: BookHistory, draft: Draft) {
	const { ws } = history;
	const { id, name } = draft;
	const gone = engine.track(() => deleteDraft(ws, id));
	try {
		await gone.done;
	} catch (err) {
		return toasts.error(failureOf(err, "The draft can't be deleted while you're offline.").message);
	}
	const { view } = history;
	if (history.draft === id) history.draft = null;
	if (view && sidesOf(view).includes(id)) history.view = null;
	history.did(`Moved "${name}" to the trash`, async () => {
		try {
			// The app's own undo has it, and is not to undo it a second time.
			await gone.undo();
			if (draftById(ws, id)?.deletedAt) await bringBackDraft(ws, id);
		} catch (err) {
			toasts.error(failureOf(err, "The draft can't be restored while you're offline.").message);
		}
	});
}

/** The drafts something on the page is made from. */
function sidesOf(view: NonNullable<BookHistory['view']>): (string | null)[] {
	switch (view.kind) {
		case 'version':
			return [];
		case 'changes':
			return [view.before, view.after];
		default:
			return [view.draft];
	}
}
