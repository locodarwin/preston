// Several changes to a text that are one step of undo, apart from what was typed around them.
import type { Editor } from '@tiptap/core';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import type { UndoManager } from 'yjs';

export function asOneStep<T>(editor: Editor, run: () => T): T {
	const undo = (yUndoPluginKey.getState(editor.state) as { undoManager?: UndoManager } | undefined)
		?.undoManager;
	if (!undo) return run();
	const wait = undo.captureTimeout;
	undo.stopCapturing();
	undo.captureTimeout = Infinity;
	try {
		return run();
	} finally {
		undo.captureTimeout = wait;
		undo.stopCapturing();
	}
}
