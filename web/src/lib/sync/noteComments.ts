// Comments pinned to text in a note: what the panel
// beside the note may do. Apart from data.ts, so first loads do not carry it.
import { rightNow } from './deviceClock';
import { uuid } from '../uuid';
import { engine } from './engine.svelte';

/** A new thread on some words, with its first comment, undone as one. */
export function startThread(
	ws: string,
	noteId: string,
	me: string,
	pin: { anchor: string; quote: string },
	body: string
) {
	const thread = uuid();
	return engine
		.group(async () => {
			await engine.mutate(ws, 'note_thread', thread, {
				note_id: noteId,
				created_by: me,
				quote: pin.quote,
				anchor: pin.anchor
			});
			await engine.mutate(ws, 'note_comment', uuid(), {
				note_id: noteId,
				thread_id: thread,
				author_id: me,
				body: body.trim()
			});
		})
		.then(() => thread);
}

export function replyToThread(
	ws: string,
	noteId: string,
	thread: string,
	me: string,
	body: string
) {
	return engine.mutate(ws, 'note_comment', uuid(), {
		note_id: noteId,
		thread_id: thread,
		author_id: me,
		body: body.trim()
	});
}

export function editNoteComment(ws: string, id: string, body: string) {
	return engine.mutate(ws, 'note_comment', id, { body: body.trim(), edited_at: rightNow() });
}

export function deleteNoteComment(ws: string, id: string) {
	return engine.mutate(ws, 'note_comment', id, { deleted_at: rightNow() });
}

export function resolveThread(ws: string, thread: string) {
	return engine.mutate(ws, 'note_thread', thread, { resolved_at: rightNow() });
}

export function reopenThread(ws: string, thread: string) {
	return engine.mutate(ws, 'note_thread', thread, { resolved_at: null });
}
