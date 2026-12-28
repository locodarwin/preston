<script lang="ts">
	// The text a template's notes start with, written as a note is. Loaded
	// when it is shown, with the editor.
	import type { Editor } from '@tiptap/core';
	import { untrack } from 'svelte';
	import { engine } from '../../sync/engine.svelte';
	import { openText, Steady } from '../../sync/openTexts';
	import '../../styles/doctext.css';
	import { part } from '../../part';

	interface Props {
		label: string;
		markdown: string;
		onchange: (markdown: string) => void;
	}
	let { label, markdown, onchange }: Props = $props();
	let element = $state<HTMLDivElement>();
	let editor = $state.raw<Editor>();
	/** What was last saved from here, so its own echo changes nothing. */
	let said = '';
	const saving = new Steady(save);
	let putTogether: typeof import('../../docs/markdownCopy').putTogether | undefined;

	function save() {
		if (!editor || editor.isDestroyed) return;
		const now = editor.isEmpty ? '' : editor.getMarkdown();
		if (now === said) return;
		said = now;
		onchange(said);
	}

	$effect(() => openText(saving));

	$effect(() => {
		const el = element;
		if (!el) return;
		let made: Editor | undefined;
		let gone = false;
		void part(() =>
			Promise.all([
				import('@tiptap/core'),
				import('../../docs/ownMarkdown'),
				import('@tiptap/extensions'),
				import('../../docs/extensions'),
				import('../../docs/markdownCopy'),
				import('../../docs/readCursor'),
				import('../../docs/pasting')
			])
		).then(
			([
				{ Editor },
				{ editorMarkdown },
				{ Placeholder, UndoRedo },
				{ docExtensions },
				copies,
				{ FreshCursor },
				{ Pasting }
			]) => {
				if (gone) return;
				putTogether = copies.putTogether;
				said = untrack(() => markdown);
				made = editor = new Editor({
					element: el,
					extensions: [
						...docExtensions(),
						editorMarkdown(),
						UndoRedo,
						Placeholder.configure({ placeholder: 'Headings and words every note starts with' }),
						FreshCursor,
						Pasting
					],
					content: said,
					contentType: 'markdown',
					editorProps: {
						attributes: {
							'aria-label': untrack(() => label),
							role: 'textbox',
							'aria-multiline': 'true',
							class: 'doc-body'
						}
					},
					onUpdate: () => saving.typed(),
					onBlur: () => {
						saving.save();
						engine.typed();
					}
				});
			}
		);
		return () => {
			gone = true;
			saving.save();
			made?.destroy();
			editor = undefined;
		};
	});
	// A change from another device. While someone is typing here it is put
	// together with what they have, or their next save would take it out.
	$effect(() => {
		const now = markdown;
		const ed = editor;
		if (!ed?.markdown || ed.isDestroyed || now === said) return;
		if (!ed.isFocused && !saving.waits) {
			said = now;
			ed.commands.setContent(now, { contentType: 'markdown', emitUpdate: false });
			return;
		}
		if (!putTogether) return;
		const { schema, doc } = ed.state;
		const both = schema.nodeFromJSON(
			putTogether(schema, ed.markdown.parse(said), ed.getJSON(), ed.markdown.parse(now))
		);
		said = now;
		// Only what differs is put in, so the cursor stays where it is.
		const from = doc.content.findDiffStart(both.content);
		const to = doc.content.findDiffEnd(both.content);
		if (from === null || !to) return;
		const over = Math.max(0, from - Math.min(to.a, to.b));
		ed.view.dispatch(ed.state.tr.replace(from, to.a + over, both.slice(from, to.b + over)));
	});
</script>

<div class="text doc" bind:this={element}></div>

<style>
	.text {
		min-height: 160px;
		padding: var(--space-3) var(--space-4);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--input-bg);
	}
	.text:focus-within {
		border-color: var(--accent);
	}
	.text :global(.doc-body) {
		min-height: 130px;
		outline: none;
	}
</style>
