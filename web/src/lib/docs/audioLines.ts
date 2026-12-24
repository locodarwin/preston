// Sounds in a note: a voice note, or an audio file dropped in. Each is one of the note's files
// and a link to it, alone in its paragraph:
//
//   [Voice note, Dec 24, 2:14 PM](/api/v1/notebooks/<id>/attachments/<id>/file "Audio")
//
// So the document has only a link, which goes wherever the note goes and is a link to an app
// that doesn't know this. In its place is a player (AudioPlayer.svelte). The link itself
// shows while the cursor is in it, to change its words.
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { mount, unmount } from 'svelte';
import { keptAt } from '../attachmentUrl';
import AudioPlayer from '../components/doc/AudioPlayer.svelte';
import { kindOf } from '../files';
import { engine } from '../sync/engine.svelte';
import { saveTyping } from '../sync/openTexts';
import { AUDIO, audioIn } from './audioLine';
import { ownUndoStep } from './imageView';
import { writing } from '../recording/writing.svelte';
import { isSpoken, spokenBlock } from './spoken';
import type { Place } from './place';

const key = new PluginKey<boolean>('audioLines');

/** Whether an address of this Preston's is that of a sound, as far as this device knows. */
function isSound(src: string): boolean {
	const at = keptAt(src);
	const v = at && engine.replica(at.ws)?.get(at.entity, at.id)?.values;
	if (!v) return false;
	return kindOf(String(v.filename ?? ''), String(v.mime ?? '')) === 'audio';
}

function draw(state: EditorState, isEditing: boolean): DecorationSet {
	const marks: Decoration[] = [];
	const { from, to } = state.selection;
	state.doc.descendants((node, pos, parent, index) => {
		if (!node.isTextblock) return true;
		const sound = audioIn(node, isSound);
		if (!sound) return false;
		writing.saw(sound.src, isSpoken(parent?.maybeChild(index + 1) ?? null));
		const end = pos + node.nodeSize;
		// Selected with more around it, it stays as it is: only the cursor in it opens it.
		if (!(isEditing && from > pos && to < end))
			marks.push(Decoration.node(pos, end, { class: 'shown-note-link' }));
		marks.push(
			Decoration.widget(pos, (view, at) => player(view, at, sound), {
				side: -1,
				key: `sound ${sound.src} ${sound.name}`,
				ignoreSelection: true,
				stopEvent: () => true,
				destroy: (el) => gone.get(el)?.()
			})
		);
		return false;
	});
	return DecorationSet.create(state.doc, marks);
}

const gone = new WeakMap<Node, () => void>();

function player(
	view: EditorView,
	at: () => number | undefined,
	{ src, name }: { src: string; name: string }
): HTMLElement {
	const dom = document.createElement('div');
	dom.contentEditable = 'false';
	const shown = mount(AudioPlayer, {
		target: dom,
		props: {
			src,
			name,
			editable: view.editable,
			onwords: (text: string) => putWords(view, src, text),
			onremove: () => {
				const pos = at();
				const node = pos === undefined ? null : view.state.doc.nodeAt(pos);
				if (!node || audioIn(node, isSound)?.src !== src) return;
				view.dispatch(ownUndoStep(view.state, view.state.tr.delete(pos!, pos! + node.nodeSize)));
				view.focus();
			}
		}
	});
	gone.set(dom, () => void unmount(shown));
	return dom;
}

/** Puts sounds in at a place, each in a paragraph of its own with a line after the last. */
export function putSounds(place: Place, sounds: { src: string; name: string }[]): boolean {
	const { editor } = place;
	if (!sounds.length || editor.isDestroyed || !editor.isEditable) return false;
	const { schema, tr, doc } = editor.state;
	const { paragraph } = schema.nodes;
	const { untouched } = place;
	const lines = sounds.map(({ src, name }) =>
		paragraph.create(
			null,
			schema.text(name, [schema.marks.link.create({ href: src, title: AUDIO })])
		)
	);
	const $at = doc.resolve(place.at);
	// In place of an empty line, or after the block it is in; after what that is in where
	// no line can go.
	let depth = $at.depth;
	while (
		depth > 0 &&
		!$at.node(depth - 1).canReplaceWith($at.index(depth - 1), $at.index(depth - 1), paragraph)
	)
		depth--;
	const isBlank = depth > 0 && $at.parent.type === paragraph && !$at.parent.content.size;
	const from = depth ? (isBlank ? $at.before(depth) : $at.after(depth)) : $at.pos;
	const to = isBlank ? $at.after(depth) : from;
	const hasNext = !!doc.resolve(to).nodeAfter?.isTextblock;
	tr.replaceWith(from, to, hasNext ? lines : [...lines, paragraph.create()]);
	if (untouched) {
		const after = from + lines.reduce((n, l) => n + l.nodeSize, 0) + 1;
		tr.setSelection(TextSelection.near(tr.doc.resolve(after))).scrollIntoView();
	}
	editor.view.dispatch(ownUndoStep(editor.state, tr));
	// Its place is in the text from now on, whatever becomes of this page.
	saveTyping();
	return true;
}

/** Puts what was said in a sound under it, wherever that is by now. */
function putWords(view: EditorView, src: string, text: string): boolean {
	if (view.isDestroyed || !view.editable) return false;
	const { doc, schema, tr } = view.state;
	let under = -1;
	doc.descendants((node, pos) => {
		if (under >= 0) return false;
		if (!node.isTextblock) return true;
		if (audioIn(node, isSound)?.src === src) under = pos + node.nodeSize;
		return false;
	});
	if (under < 0) return false;
	const block = schema.nodeFromJSON(spokenBlock(text));
	// Where no section can go, as in a table, after what the sound is in.
	const $at = doc.resolve(under);
	for (let depth = $at.depth; depth >= 0; depth--) {
		const [inside, at] =
			depth === $at.depth ? [$at.index(), under] : [$at.indexAfter(depth), $at.after(depth + 1)];
		if (!$at.node(depth).canReplaceWith(inside, inside, block.type)) continue;
		view.dispatch(ownUndoStep(view.state, tr.insert(at, block)));
		saveTyping();
		return true;
	}
	return false;
}

/** Takes a sound that was thrown away out of a note's text, as if it had never been put in. */
export function takeOut(view: EditorView, src: string) {
	const { doc, tr } = view.state;
	doc.descendants((node, pos) => {
		if (!node.isTextblock) return true;
		if (audioIn(node, isSound)?.src === src)
			tr.delete(tr.mapping.map(pos), tr.mapping.map(pos + node.nodeSize));
		return false;
	});
	if (tr.docChanged) view.dispatch(tr.setMeta('addToHistory', false));
}

export const AudioLines = Extension.create({
	name: 'audioLines',
	addProseMirrorPlugins() {
		return [
			new Plugin<boolean>({
				key,
				state: {
					init: () => false,
					apply: (tr, had) => (tr.getMeta(key) as boolean | undefined) ?? had
				},
				props: {
					decorations: (state) => draw(state, key.getState(state)!),
					handleDOMEvents: {
						focus: (view) => {
							view.dispatch(view.state.tr.setMeta(key, view.editable));
							return false;
						},
						blur: (view) => {
							view.dispatch(view.state.tr.setMeta(key, false));
							return false;
						}
					}
				}
			})
		];
	}
});
