// How links show and behave in the editor: a
// click follows a link, and a link to a note in the app is
// followed by a short note when it no longer leads anywhere, such as
// "In the trash". Only the view: the document holds the links as they are.
import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

export interface LinkViewOptions {
	/** What to say after a link, or null for nothing. */
	noteFor: (href: string) => string | null;
	/** Goes where a link points; `text` is what the link says. */
	follow: (href: string, text: string) => void;
	/** Hears that the pointer rests on a link, and with null that it has left it. */
	rest: ((link: HTMLElement | null) => void) | null;
}

/** How long the pointer is on a link before that is resting on it. */
const RESTS = 450;

/** A transaction with this meta set draws the notes again (what they say changed). */
export const linkNotes = new PluginKey('linkNotes');

/** The link a plain click in the text is on. */
function linkClicked(view: EditorView, event: MouseEvent): Element | null {
	if (event.button !== 0 || event.shiftKey) return null;
	const a = (event.target as HTMLElement | null)?.closest('a[href]');
	return a && view.dom.contains(a) ? a : null;
}

/** The end of each run of text under one link in a text block, with its address. */
export function linkRuns(block: PMNode, start: number): { href: string; end: number }[] {
	const out: { href: string; end: number }[] = [];
	let href: string | null = null;
	let end = 0;
	block.forEach((child, offset) => {
		const a: unknown = child.marks.find((m) => m.type.name === 'link')?.attrs.href;
		// A hand-made update can make an address anything; one that is not words has no note.
		const h = typeof a === 'string' ? a : null;
		if (h !== href && href) out.push({ href, end });
		href = h;
		end = start + offset + child.nodeSize;
	});
	if (href) out.push({ href, end });
	return out;
}

export const LinkView = Extension.create<LinkViewOptions>({
	name: 'linkView',
	addOptions() {
		return { noteFor: () => null, follow: () => {}, rest: null };
	},
	addProseMirrorPlugins() {
		const { noteFor, follow, rest } = this.options;
		let resting: ReturnType<typeof setTimeout> | undefined;
		/** The link a press on a phone landed on, to follow when it is let go. */
		let pressed: Element | null = null;
		const open = (a: Element) => follow(a.getAttribute('href')!, a.textContent?.trim() ?? '');
		return [
			new Plugin({
				key: linkNotes,
				props: {
					decorations(state) {
						const marks: Decoration[] = [];
						state.doc.descendants((node, pos) => {
							if (!node.isTextblock) return true;
							for (const run of linkRuns(node, pos + 1)) {
								const note = noteFor(run.href);
								if (!note) continue;
								marks.push(
									Decoration.widget(
										run.end,
										() => {
											const el = document.createElement('span');
											el.className = 'link-note';
											el.textContent = note;
											return el;
										},
										{ side: 1, key: `${run.href} ${note}`, ignoreSelection: true }
									)
								);
							}
							return false;
						});
						return DecorationSet.create(state.doc, marks);
					},
					handleClick(view, _pos, event) {
						const a = linkClicked(view, event);
						if (!a) return false;
						event.preventDefault();
						open(a);
						return true;
					},
					handleDOMEvents: {
						// On a phone, focus in a note's text gives it the whole screen, which
						// moves the link out from under the finger before it is lifted. So a
						// tap on a link leaves the focus where it was, and is followed below.
						mousedown(view, event) {
							pressed = null;
							if (view.hasFocus() || !matchMedia('(max-width: 720px)').matches) return false;
							pressed = linkClicked(view, event);
							if (pressed) event.preventDefault();
							return !!pressed;
						},
						// handleClick runs as the button comes up. The click after it would
						// follow the link once more: the browser does in text that can't be
						// edited, and the desktop app does everywhere (keepLinksInWindow).
						click(view, event) {
							const a = linkClicked(view, event);
							if (a) event.preventDefault();
							if (a && a === pressed) open(a);
							pressed = null;
							return false;
						},
						pointerover(view, event) {
							clearTimeout(resting);
							const a = (event.target as HTMLElement | null)?.closest<HTMLElement>('a[href]');
							// Not while a button is down, which is picking words, and never a finger.
							if (!rest || event.pointerType !== 'mouse' || event.buttons || !a) return false;
							resting = setTimeout(() => a.isConnected && rest(a), RESTS);
							return false;
						},
						pointerout(_view, event) {
							clearTimeout(resting);
							if (rest && (event.target as HTMLElement | null)?.closest('a[href]')) rest(null);
							return false;
						},
						pointerdown() {
							clearTimeout(resting);
							rest?.(null);
							return false;
						}
					}
				}
			})
		];
	}
});
