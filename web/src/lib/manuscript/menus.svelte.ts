// What the format bar and the `/` menu know of the editor: a count that goes
// up when something they show may have changed, and not with every key.
import type { Manuscript } from './manuscript';

export class Watch {
	version = $state(0);
	focused = $state(false);
	#was = '';

	constructor(readonly book: Manuscript) {
		book.on('focus', (on) => (this.focused = on));
		let could = '';
		book.on('history', () => {
			const can = `${book.canUndo()} ${book.canRedo()}`;
			if (can !== could) this.version++;
			could = can;
		});
		book.on('change', () => {
			const { selection, storedMarks } = book.state;
			const { empty } = selection;
			const line = selection.$from.parent;
			const slash = empty && line.isTextblock && line.firstChild?.text?.startsWith('/');
			const key = slash
				? `/${selection.from} ${line.textContent}`
				: empty
					? `${line.type.name} ${(storedMarks ?? []).length}`
					: '';
			if (key && key === this.#was) return;
			this.#was = key;
			this.version++;
		});
	}
}
