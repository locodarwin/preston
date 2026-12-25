// Which lines somebody else has changed since a step of undo was made. A step goes back
// exactly as Yjs takes it unless they changed the very lines it touched.
import * as Y from 'yjs';
import type { Step } from './undoMoves';

type Line = Y.AbstractType<unknown>;

/** How a line, list or other box was last changed: a count of the changes, for each way. */
interface Marks {
	gone: number;
	/** Something went from it. */
	took: number;
	wrote: number;
}
/**
 * What others have done since a step was made: nothing that is any matter to it; changed
 * the lines it touched; or only what is around them, in the note, list or table they are
 * in, so that they are as they were, and may be beside something else now.
 */
export type Since = 'nothing' | 'around' | 'changed';
/** Whose changes those are: somebody else's, or one's own as steps of one list are taken. */
type By = 'others' | 'undo' | 'redo';
const isLine = (type: Line) => type instanceof Y.XmlText;

/** Not the notes the editor keeps of what moved where, nor whether a task is done: no letter is in those. */
const isInText = (item: Y.Item) => item.parentSub === null && item.parent instanceof Y.AbstractType;

export class Lines {
	#marks = {
		others: new WeakMap<Line, Marks>(),
		undo: new WeakMap<Line, Marks>(),
		redo: new WeakMap<Line, Marks>()
	};
	#count = 0;
	#frag: Y.XmlFragment;
	constructor(frag: Y.XmlFragment) {
		this.#frag = frag;
	}
	/** How many changes there have been, for a step to remember when it is made. */
	get count(): number {
		return this.#count;
	}
	#mark(line: unknown, how: keyof Marks, by: By = 'others') {
		const marks = this.#marks[by].get(line as Line) ?? { gone: 0, took: 0, wrote: 0 };
		marks[how] = this.#count;
		this.#marks[by].set(line as Line, marks);
	}
	/** Takes note of what somebody else did. */
	heard(tr: Y.Transaction) {
		this.#count++;
		// What came and went in one change is nothing.
		const isNew = ({ id }: Y.Item | Y.GC) => id.clock >= (tr.beforeState.get(id.client) ?? 0);
		Y.iterateDeletedStructs(tr, tr.deleteSet, (item) => {
			// Where bold begins and ends moves no letter, and Yjs clears those away itself.
			if (!(item instanceof Y.Item) || !isInText(item) || isNew(item)) return;
			if (item.content instanceof Y.ContentFormat) return;
			this.#mark(item.parent, 'took');
			if (item.content instanceof Y.ContentType) this.#mark(item.content.type, 'gone');
		});
		for (const [client, end] of tr.afterState) {
			const start = tr.beforeState.get(client) ?? 0;
			if (start >= end) continue;
			const structs = tr.doc.store.clients.get(client)!;
			for (let i = Y.findIndexSS(structs, start); i < structs.length; i++) {
				const item = structs[i];
				if (item instanceof Y.Item && isInText(item) && !item.deleted)
					this.#mark(item.parent, 'wrote');
			}
		}
	}
	/**
	 * A step of one's own that does not go back just as it was, or not to where it was:
	 * those under it in its list were made before it, and count on that. Those in the other
	 * come after it has been taken the other way again, and find all as it was.
	 */
	stays(tr: Y.Transaction, step: Step, isAround: boolean, way: 'undo' | 'redo') {
		this.#count++;
		for (const line of this.of(tr, step).lines)
			if (!isLine(line) && (isAround || line === this.#frag)) this.#mark(line, 'wrote', way);
			else if (!isAround) this.#mark(line, 'gone', way);
	}
	/**
	 * The lines a step touched, and what became of those that went and were brought back.
	 * Not all are known when something of it is no longer kept, so that nothing says where it was.
	 */
	of(tr: Y.Transaction, step: Step): { lines: Set<Line>; isKnown: boolean } {
		const out = new Set<Line>();
		let isKnown = true;
		const add = (line: Line | null) => {
			while (line && !out.has(line)) {
				out.add(line);
				const redone: Y.ID | null = line._item?.redone ?? null;
				const copy: unknown = redone && Y.getItem(tr.doc.store, redone);
				line =
					copy instanceof Y.Item && copy.content instanceof Y.ContentType
						? copy.content.type
						: null;
			}
		};
		const see = (item: Y.Item | Y.GC) => {
			if (!(item instanceof Y.Item)) return void (isKnown = false);
			if (!isInText(item)) return;
			add(item.parent as Line | null);
			if (item.content instanceof Y.ContentType) add(item.content.type);
		};
		Y.iterateDeletedStructs(tr, step.insertions, see);
		Y.iterateDeletedStructs(tr, step.deletions, see);
		return { lines: out, isKnown };
	}
	/** What others have done since there had been so many changes. */
	since(tr: Y.Transaction, step: Step, then: number | undefined, way: 'undo' | 'redo'): Since {
		if (this.#count === then) return 'nothing';
		const { lines, isKnown } = this.of(tr, step);
		if (then === undefined || !isKnown) return 'changed';
		let out: Since = 'nothing';
		for (const line of lines)
			for (const by of ['others', way] as const) {
				const { took = 0, wrote = 0, gone = 0 } = this.#marks[by].get(line) ?? {};
				const isChanged = Math.max(took, wrote) > then;
				if (gone > then || (isChanged && isLine(line))) return 'changed';
				if (isChanged) out = 'around';
			}
		return out;
	}
}
