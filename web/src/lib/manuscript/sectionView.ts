// How a section is drawn: its headings (or the mark between two scenes) above
// its text. The headings come from the outline, not the document, so a new
// title or number changes them alone and never goes through the editor.
import type { Node as PNode } from '@tiptap/pm/model';
import type { NodeView, ViewMutationRecord } from '@tiptap/pm/view';
import type { Heading, Row } from './outline';
import { isBlank } from './schema';
import { openBook } from '../sync/openBooks.svelte';

export interface SectionHost {
	/** Whether titles can be changed here. */
	canRename(): boolean;
	rename(id: string, title: string): void;
	/** Back to the text, after a title. */
	enter(sectionId: string): void;
	/** A guess at a section's height before it is drawn, in pixels. */
	guess(section: PNode, row: Row | undefined): number;
	made(view: SectionView): void;
	gone(view: SectionView): void;
}

const NAMES = { part: 'part', chapter: 'chapter', scene: 'scene', matter: 'page' } as const;

export class SectionView implements NodeView {
	readonly dom: HTMLElement;
	readonly contentDOM: HTMLElement;
	readonly id: string;
	#head: HTMLElement;
	#drawn = '';
	/** What came to be drawn while a title was being typed. */
	#late: { row: Row | undefined } | null = null;
	/** The title being typed is no longer saved as the page goes. */
	#forget: (() => void) | null = null;

	constructor(
		node: PNode,
		readonly host: SectionHost,
		row: Row | undefined
	) {
		this.id = node.attrs.id;
		this.dom = document.createElement('section');
		this.dom.className = 'ms-section';
		this.dom.dataset.id = this.id;
		this.#head = document.createElement('div');
		this.#head.className = 'ms-head';
		this.#head.contentEditable = 'false';
		// Pressing on a heading would put the cursor in the text, and scroll to it.
		this.#head.addEventListener('mousedown', (e) => {
			if (!(e.target as HTMLElement).closest('input')) e.preventDefault();
		});
		this.contentDOM = document.createElement('div');
		this.contentDOM.className = 'ms-text';
		this.dom.append(this.#head, this.contentDOM);
		this.dom.style.setProperty('--ms-guess', `${Math.round(host.guess(node, row))}px`);
		this.contentDOM.classList.toggle('blank', isBlank(node));
		this.draw(row);
		host.made(this);
	}

	destroy() {
		this.#forget?.();
		this.host.gone(this);
	}

	/** Draws the headings, if they are not the ones already there. */
	draw(row: Row | undefined) {
		const key = JSON.stringify([row?.headings ?? [], row?.separator, row?.excluded]);
		if (key === this.#drawn) return;
		// Not under someone's hands: the title being typed is drawn when it is done.
		if (this.#head.querySelector('input')) {
			this.#late = { row };
			return;
		}
		this.#drawn = key;
		this.dom.classList.toggle('excluded', !!row?.excluded);
		const parts: HTMLElement[] = [];
		if (row?.separator) {
			const mark = document.createElement('div');
			mark.className = 'ms-separator';
			mark.setAttribute('role', 'separator');
			mark.setAttribute('aria-label', 'Scene break');
			parts.push(mark);
		}
		for (const h of row?.headings ?? []) parts.push(this.#heading(h));
		if (row?.excluded) {
			const note = document.createElement('div');
			note.className = 'ms-excluded';
			note.textContent = 'Not in the book';
			parts.push(note);
		}
		this.#head.replaceChildren(...parts);
	}

	#heading(h: Heading): HTMLElement {
		// One heading to a screen reader: "Chapter Three", then the title.
		const box = document.createElement(h.level === 1 ? 'h1' : h.level === 2 ? 'h2' : 'h3');
		box.className = `ms-heading ms-${h.kind}`;
		box.dataset.heading = h.id;
		if (h.label) {
			const label = document.createElement('span');
			label.className = 'ms-label';
			label.textContent = h.label;
			box.append(label, ' ');
		}
		const title = document.createElement('span');
		title.className = 'ms-title';
		title.textContent = h.title || (h.label ? '' : `Untitled ${NAMES[h.kind]}`);
		title.classList.toggle('untitled', !h.title);
		if (!h.title && h.label) title.dataset.hint = 'Add a title';
		if (h.title || !h.label || this.host.canRename()) box.append(title);
		title.addEventListener('click', () => {
			if (this.host.canRename()) this.#edit(h, title);
		});
		return box;
	}

	/** A field in the title's place, until Enter, Escape or a click elsewhere. */
	#edit(h: Heading, title: HTMLElement) {
		const input = document.createElement('input');
		input.className = 'ms-title-input';
		input.value = h.title;
		input.setAttribute('aria-label', `Title of this ${NAMES[h.kind]}`);
		input.maxLength = 500;
		let done = false;
		let saved = h.title;
		const save = (text: string) => {
			if (text === saved) return;
			saved = text;
			this.host.rename(h.id, text);
		};
		// A page that goes takes the field with it, and nothing says that it was left.
		this.#forget = openBook({ save: () => save(input.value.trim()), leaving: true });
		const finish = (keep: boolean, enter: boolean) => {
			if (done) return;
			done = true;
			this.#forget?.();
			this.#forget = null;
			const text = input.value.trim();
			input.replaceWith(title);
			const late = this.#late;
			this.#late = null;
			if (late) this.draw(late.row);
			save(keep ? text : h.title);
			if (enter) this.host.enter(this.id);
		};
		input.addEventListener('keydown', (e) => {
			if (e.isComposing) return;
			if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'Tab') {
				e.preventDefault();
				finish(true, true);
			} else if (e.key === 'Escape') {
				e.preventDefault();
				finish(false, true);
			}
			e.stopPropagation();
		});
		input.addEventListener('blur', () => finish(true, false));
		title.replaceWith(input);
		input.focus();
		input.select();
	}

	update(node: PNode): boolean {
		if (node.type.name !== 'section' || node.attrs.id !== this.id) return false;
		this.contentDOM.classList.toggle('blank', isBlank(node));
		return true;
	}

	stopEvent(e: Event): boolean {
		return this.#head.contains(e.target as globalThis.Node);
	}

	ignoreMutation(m: ViewMutationRecord): boolean {
		if (m.type === 'selection') return this.#head.contains(m.target);
		return (
			!this.contentDOM.contains(m.target) ||
			(m.target === this.contentDOM && m.type === 'attributes')
		);
	}
}
