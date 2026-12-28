// What is pasted from elsewhere, as the note it was: rendered Markdown from another app's page
// (pastedHtml.ts), and Markdown that comes as plain words (pastedMarkdown.ts). Anything else
// goes in as the editor has it.
import { Extension } from '@tiptap/core';
import { Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { fit } from './markdownCopy';
import { onlyWords, readable } from './pastedHtml';
import { markdownIn } from './pastedMarkdown';

/** The Markdown on the clipboard when that is all there is, or all that is to be had of it. */
function markdownOf(data: DataTransfer): string | null {
	const text = data.getData('text/plain');
	if (!text.trim() || data.files.length) return null;
	const html = data.getData('text/html');
	// Copied in a code editor, from a file it knows to be Markdown.
	const isFile = /"mode":"markdown"/.test(data.getData('vscode-editor-data'));
	return !html || isFile || onlyWords(html) ? markdownIn(text) : null;
}

export const Pasting = Extension.create({
	name: 'pasting',
	// Before the packages' own, which make a numbered list or a block of code of plain words.
	priority: 1200,
	addProseMirrorPlugins() {
		const { editor } = this;
		return [
			new Plugin({
				key: new PluginKey('pasting'),
				props: {
					transformPastedHTML: (html) => readable(html),
					handlePaste(view, event) {
						const { state } = view;
						// Ctrl+Shift+V is for the words as they are.
						const { input } = view as unknown as { input?: { shiftKey?: boolean } };
						const data = event.clipboardData;
						if (!data || input?.shiftKey || state.selection.$from.parent.type.spec.code)
							return false;
						const markdown = markdownOf(data);
						if (markdown === null || !editor.markdown) return false;
						const { content } = fit(editor.markdown.parse(markdown), state.schema);
						if (!content.size) return false;
						const tr = state.tr.replaceSelection(Slice.maxOpen(content, false));
						view.dispatch(tr.scrollIntoView().setMeta('paste', true));
						return true;
					}
				}
			})
		];
	}
});
