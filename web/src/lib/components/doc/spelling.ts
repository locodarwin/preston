// Spell check in a note's editor: the marks, the menu of a misspelled word and
// the keys that go to the next one. Loaded with the editor. One checker serves
// every note, kept a while after the last one closes, since the next is often
// opened at once and the dictionary takes a moment to load.
import '../../spelling/spelling.css';
import { Extension, type Editor } from '@tiptap/core';
import { untrack } from 'svelte';
import type { UndoManager } from 'yjs';
import { announce } from '../../announce.svelte';
import { contextMenu, type MenuItem, type MenuSpec } from '../../contextMenu.svelte';
import { keymap } from '../../keys/keymap.svelte';
import { preferences } from '../../preferences.svelte';
import { mayEdit } from '../../subnotebookRole';
import { canOrganize } from '../../roles';
import { session } from '../../session.svelte';
import {
	goToMisspelling,
	ignoreHere,
	misspellingAt,
	replaceMisspelling,
	setSpellingEnabled,
	Spelling,
	spellingPlugin,
	suggestionsFor,
	type Misspelling
} from '../../spelling';
import { listsFor, type ListOf } from '../../spelling/lists';
import { engine } from '../../sync/engine.svelte';
import { setWord } from '../../sync/words';
import { toasts } from '../../toasts.svelte';

/** The language of a note whose subnotebook names none, and of one in Unfiled. */
export const LANGUAGE = 'en-US';

const IDLE = 60_000;
let service: Spelling | undefined;
let users = 0;
let idle: ReturnType<typeof setTimeout> | undefined;

/** The checker, until the function given back is called. */
function borrow(): { spelling: Spelling; release: () => void } {
	clearTimeout(idle);
	users++;
	const spelling = (service ??= new Spelling());
	return {
		spelling,
		release: () => {
			if (--users > 0) return;
			idle = setTimeout(() => {
				service?.close();
				service = undefined;
			}, IDLE);
		}
	};
}

export class NoteSpelling {
	#ws: string;
	#noteId: string;
	#undo: UndoManager;
	#held = borrow();

	/** The search for the next misspelling, while it lasts. */
	#going: Promise<Misspelling | null> | undefined;

	constructor(ws: string, noteId: string, undo: UndoManager) {
		this.#ws = ws;
		this.#noteId = noteId;
		this.#undo = undo;
	}

	/** Checks in the language of the note's subnotebook, by the lists that count there. Called again as they change. */
	follow() {
		const replica = engine.replica(this.#ws);
		const note = replica?.note(this.#noteId);
		if (!replica || !note) return;
		const subnotebook = note.subnotebookId ? replica.anySubnotebook(note.subnotebookId) : undefined;
		this.#held.spelling.setLists(
			listsFor(replica.words(), engine.user ?? session.user?.id ?? '', note.subnotebookId)
		);
		// The dictionary isn't loaded for someone who has the spell check off.
		if (preferences.current.spellCheck)
			void this.#held.spelling.setLanguage(subnotebook?.language || LANGUAGE);
	}

	/** Marks misspellings in the editor, or takes the marks away. */
	turn(editor: Editor, on: boolean) {
		setSpellingEnabled(editor.view, on);
	}

	/** What the editor is made with. */
	extension(): Extension {
		const service = this.#held.spelling;
		const undo = this.#undo;
		return Extension.create({
			name: 'spelling',
			addProseMirrorPlugins: () => [
				// A word put right is a step of its own to undo.
				spellingPlugin({
					service,
					enabled: untrack(() => preferences.current.spellCheck),
					announce,
					beforeReplace: () => undo.stopCapturing()
				})
			]
		});
	}

	close() {
		this.#held.release();
	}

	/** The keys that work in the text: to a misspelling, and to the menu of one. True when it took the key. */
	keydown(editor: Editor, e: KeyboardEvent): boolean {
		// Not every browser makes a right-click of these.
		const menuKey = e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);
		if (menuKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
			if (!this.#going) return this.#menuAt(editor, editor.state.selection.head);
			// Pressed right after the key that goes to a misspelling: the menu is of that one.
			void this.#going.then((wrong) => {
				if (wrong && !editor.isDestroyed) this.#menuAt(editor, editor.state.selection.head);
			});
			return true;
		}
		const id = keymap.match('elsewhere', e, { field: true });
		if (id !== 'write.misspelling-next' && id !== 'write.misspelling-prev') return false;
		const going = goToMisspelling(
			editor.view,
			id === 'write.misspelling-next' ? 'next' : 'previous'
		).finally(() => {
			if (this.#going === going) this.#going = undefined;
		});
		this.#going = going;
		return true;
	}

	/** A right-click in the text. With Shift, or from a held finger, the browser's own menu: cut, copy and paste. */
	contextmenu(editor: Editor, e: MouseEvent): boolean {
		if (e.shiftKey || (e as PointerEvent).pointerType === 'touch') return false;
		const pos = editor.view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos;
		return pos !== undefined && this.#menuAt(editor, pos, { x: e.clientX, y: e.clientY });
	}

	#menuAt(editor: Editor, pos: number, point?: { x: number; y: number }): boolean {
		const wrong = misspellingAt(editor.state, pos);
		if (!wrong) return false;
		const at = editor.view.coordsAtPos(wrong.from);
		void contextMenu.show(
			() => this.#menu(editor, wrong),
			editor.view.dom,
			point ?? { x: at.left, y: at.bottom },
			false
		);
		return true;
	}

	async #menu(editor: Editor, wrong: Misspelling): Promise<MenuSpec> {
		const words = await suggestionsFor(editor.view, wrong);
		const { word } = wrong;
		const subnotebookId = engine.replica(this.#ws)?.note(this.#noteId)?.subnotebookId ?? null;
		const notebook = session.notebooks.find((l) => l.id === this.#ws);
		const add = (list: ListOf) => async () => {
			await setWord(this.#ws, list, subnotebookId, word, true);
			toasts.show(`"${word}" added`, {
				onundo: () => void setWord(this.#ws, list, subnotebookId, word, false)
			});
		};
		const items: MenuItem[] = words.slice(0, 6).map((w) => ({
			id: `word-${w}`,
			label: w,
			run: () => {
				if (editor.isDestroyed || !replaceMisspelling(editor.view, wrong, w)) return;
				this.#undo.stopCapturing();
				editor.view.focus();
			}
		}));
		if (!words.length)
			items.push({ id: 'none', label: 'No suggestions', unavailable: 'No suggestions' });
		items.push(
			'separator',
			{
				id: 'ignore',
				label: 'Ignore here',
				run: () => !editor.isDestroyed && ignoreHere(editor.view, wrong)
			},
			{ id: 'add-mine', label: 'Add to my words', run: add('mine') }
		);
		if (subnotebookId && mayEdit(this.#ws, subnotebookId))
			items.push({
				id: 'add-subnotebook',
				label: "Add to this subnotebook's words",
				run: add('subnotebook')
			});
		if (notebook && !notebook.isPersonal && canOrganize(notebook.role))
			items.push({
				id: 'add-notebook',
				label: "Add to the notebook's words",
				run: add('notebook')
			});
		return { name: word, kind: 'spelling', items };
	}
}
