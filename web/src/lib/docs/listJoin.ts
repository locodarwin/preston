// Backspace at the start of the line after a list, and Delete at the end of the line
// before one: the two lines become one, as they do anywhere else. The list keys that come
// with the editor take the last item there is in the list, which may be a nested one with
// more text after it, and lift an item out of a list that begins after the line.
import { Extension, type Editor } from '@tiptap/core';
import { joinTextblockBackward, joinTextblockForward } from '@tiptap/pm/commands';
import { Fragment, type Node, type ResolvedPos } from '@tiptap/pm/model';
import { TextSelection, type Transaction } from '@tiptap/pm/state';

const LISTS = ['bulletList', 'orderedList', 'taskList'];
const isList = (node: Node | null): node is Node => !!node && LISTS.includes(node.type.name);

/** Whether a line is the first of a list that comes right after another. */
function startsListAfterList($from: ResolvedPos): boolean {
	if ($from.depth < 3 || !isList($from.node(-2))) return false;
	if ($from.index(-1) || $from.index(-2)) return false;
	return isList($from.doc.resolve($from.before(-2)).nodeBefore);
}

function backspace(editor: Editor): boolean {
	const { $from, empty } = editor.state.selection;
	if (!empty || !$from.parent.isTextblock || $from.parentOffset > 0) return false;
	const lift = startsListAfterList($from);
	if (!lift && !isList(editor.state.doc.resolve($from.before()).nodeBefore)) return false;
	// In one change, or none. A phone's keyboard changes the page itself and says nothing of a
	// key, and the editor makes one of it: whatever it is sent first, even with nothing in it,
	// has it take the cursor from the changed page.
	return editor.commands.command(({ state, tr, dispatch, commands }) => {
		const done =
			// What a few letters have just been made into goes first, as ever.
			commands.undoInputRule() ||
			// The list keys would go on from here: they lift the item out, and then take its line
			// for one after a checklist, and join it to that as well.
			(lift
				? commands.liftListItem($from.node(-1).type)
				: joinTextblockBackward(state, dispatch) || moveIn(tr));
		if (!done) tr.setMeta('preventDispatch', true);
		return done;
	});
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
		if (joinTextblockForward(state, dispatch)) return true;
		// The two can't be one. Nothing has been done then, to the list either.
		tr.setMeta('preventDispatch', true);
		return false;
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
