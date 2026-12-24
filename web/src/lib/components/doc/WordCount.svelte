<script lang="ts">
	// How many words and letters the note that is open has, and those picked in it.
	import type { Editor } from '@tiptap/core';
	import { countWords, type Count } from '../../countWords';

	let { editor }: { editor: Editor | undefined } = $props();

	let whole = $state.raw<Count>({ words: 0, letters: 0 });
	let picked = $state.raw<Count | null>(null);

	const said = ({ words, letters }: Count) =>
		`${words.toLocaleString()} ${words === 1 ? 'word' : 'words'}, ${letters.toLocaleString()} ${letters === 1 ? 'letter' : 'letters'}`;

	$effect(() => {
		const ed = editor;
		if (!ed) return;
		let doc: unknown;
		let later: ReturnType<typeof setTimeout> | undefined;
		const count = () => {
			later = undefined;
			if (ed.isDestroyed) return;
			const { state } = ed;
			const text = (from: number, to: number) => state.doc.textBetween(from, to, '\n', ' ');
			if (doc !== state.doc) whole = countWords(text(0, state.doc.content.size));
			doc = state.doc;
			const { empty, from, to } = state.selection;
			picked = empty ? null : countWords(text(from, to));
		};
		// Typing changes the note many times a second; a moment's wait is enough.
		const soon = () => (later ??= setTimeout(count, 200));
		count();
		ed.on('transaction', soon);
		return () => {
			clearTimeout(later);
			ed.off('transaction', soon);
		};
	});
</script>

{#if editor}
	<p class="count">
		{#if picked}<span>{said(picked)} selected</span> of
		{/if}{said(whole)}
	</p>
{/if}

<style>
	.count {
		position: sticky;
		bottom: 0;
		z-index: 4;
		flex: none;
		margin: 0;
		padding: var(--space-1) var(--space-5);
		border-top: var(--border-width) solid var(--border);
		background: var(--surface-0);
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	span {
		color: var(--text-primary);
	}
</style>
