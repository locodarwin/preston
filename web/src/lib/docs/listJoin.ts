// Backspace at the start of the line after a list, and Delete at the end of the line
// before one: the two lines become one, as they do anywhere else. The list keys that come
// with the editor take the last item there is in the list, which may be a nested one with
// more text after it, and lift an item out of a list that begins after the line.
import { Extension, type Editor } from '@tiptap/core';
import { joinTextblockBackward, joinTextblockForward } from '@tiptap/pm/commands';
import { Fragment, type Node } from '@tiptap/pm/model';
import { TextSelection, type Transaction } from '@tiptap/pm/state';

const LISTS = ['bulletList', 'orderedList', 'taskList'];
const isList = (node: Node | null): node is Node => !!node && LISTS.includes(node.type.name);

function backspace(editor: Editor): boolean {
	const { $from, empty } = editor.state.selection;
	if (!empty || !$from.parent.isTextblock || $from.parentOffset > 0) return false;
	if (!isList(editor.state.doc.resolve($from.before()).nodeBefore)) return false;
	// What a few letters have just been made into goes first, as ever.
	if (editor.commands.undoInputRule()) return true;
	return editor.commands.command(
		({ state, tr, dispatch }) => joinTextblockBackward(state, dispatch) || moveIn(tr)
	);
}

/** Puts the line after a list below what the list ends with: a divider or a drawing has no line to join. */
function moveIn(tr: Transaction): boolean {
	const { $from } = tr.selection;
	const line = $from.parent;
	let end = $from.before();
	let at: number | undefined;
	for (let node = tr.doc.resolve(end).nodeBefore; node; node = node.lastChild) {
		if (node.isTextblock || node.isLeaf || node.type.spec.isolating) break;
		end--;
		if (node.contentMatchAt(node.childCount).matchType(line.type)) at = end;
	}
	if (at === undefined) return false;
	tr.delete($from.before(), $from.after()).insert(at, line);
	tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView();
	return true;
}

function del(editor: Editor): boolean {
	const { $from, empty } = editor.state.selection;
	const line = $from.parent;
	if (!empty || !line.isTextblock || $from.parentOffset < line.content.size) return false;
	const list = editor.state.doc.resolve($from.after()).nodeAfter;
	if (!isList(list)) return false;
	return editor.commands.command(({ state, tr, dispatch }) => {
		const above = $from.node(-1);
		const at = $from.index(-1);
		// An empty line goes, and the list stays as it is.
		if (!line.content.size && above.canReplace(at, at + 1)) {
			tr.delete($from.before(), $from.after());
			tr.setSelection(TextSelection.near(tr.doc.resolve($from.before()))).scrollIntoView();
			return true;
		}
		// An item can't be without a line of its own, so what it holds below that moves up.
		const start = $from.after();
		const [first, second] = [list.firstChild, list.firstChild?.maybeChild(1)];
		if (first && second && second.type !== first.firstChild!.type)
			tr.replaceWith(start, start + list.nodeSize, withoutFirst(list));
		// Only once it is asked for its transaction does the state show what was just done.
		void state.tr;
		return joinTextblockForward(state, dispatch);
	});
}

/** A list with its first item taken out of it: the lines and lists that held, and then the list. */
function withoutFirst(list: Node): Fragment {
	const out = [...list.firstChild!.children];
	const rest = list.children.slice(1);
	const last = out.at(-1)!;
	if (!rest.length) return Fragment.from(out);
	if (last.type === list.type)
		out[out.length - 1] = last.copy(last.content.append(Fragment.from(rest)));
	else out.push(list.copy(Fragment.from(rest)));
	return Fragment.from(out);
}

export const ListJoin = Extension.create({
	name: 'listJoin',
	// Before the list keys of the starter kit.
	priority: 110,
	addKeyboardShortcuts() {
		const back = () => backspace(this.editor);
		const forward = () => del(this.editor);
		return {
			Backspace: back,
			'Mod-Backspace': back,
			'Shift-Backspace': back,
			Delete: forward,
			'Mod-Delete': forward
		};
	}
});
