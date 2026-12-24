<script lang="ts">
	// Find and replace in the note that is open, in a row under its bar. What it finds is marked
	// in the text (docs/found.ts), and is looked for again as the text changes.
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ChevronUp from '@lucide/svelte/icons/chevron-up';
	import X from '@lucide/svelte/icons/x';
	import type { Editor } from '@tiptap/core';
	import { TextSelection } from '@tiptap/pm/state';
	import { tick, untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { announce } from '../../announce.svelte';
	import { findIn, markFound, replaceIn, type Match } from '../../docs/found';
	import { goTo } from '../../docs/wordsAt';
	import type { Query } from '../../find/inText';

	interface Props {
		editor: Editor | undefined;
		/** The text is only read: matches are found, and not replaced. */
		readOnly: boolean;
		/** Goes up when it is asked for again. */
		asked: number;
		onclose: () => void;
	}
	let { editor, readOnly, asked, onclose }: Props = $props();

	let field = $state<HTMLInputElement>();
	let query = $state<Query>({ text: '', matchCase: false, wholeWord: false });
	let replacement = $state('');
	let found = $state.raw<Match[]>([]);
	let current = $state(-1);

	const many = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'match' : 'matches'}`;
	const status = $derived(
		!query.text
			? ''
			: !found.length
				? 'No matches'
				: `${(current + 1).toLocaleString()} of ${many(found.length)}`
	);

	/** Looks through the note. The match at a place, or the first after it, is the one meant. */
	function search(near?: number) {
		if (!editor || editor.isDestroyed) return void (found = []);
		found = findIn(editor.state.doc, query);
		const at = near ?? found[current]?.from ?? editor.state.selection.from;
		const next = found.findIndex((m) => m.from >= at);
		current = found.length ? Math.max(0, next) : -1;
		markFound(editor, { found, current });
	}

	// Each time it is asked for: a few words picked in the text are what to look for.
	$effect(() => {
		void asked;
		untrack(() => {
			const { selection, doc } = editor?.state ?? {};
			if (selection && !selection.empty && selection.$from.sameParent(selection.$to)) {
				const words = doc!.textBetween(selection.from, selection.to);
				if (words.trim() && words.length <= 200) query.text = words;
			}
			void tick().then(() => (field?.focus(), field?.select()));
		});
	});
	$effect(() => {
		void [query.text, query.matchCase, query.wholeWord];
		const ed = editor;
		untrack(() => search(ed?.state.selection.from));
	});
	// It is looked through again a moment after the text has changed, whoever changed it.
	$effect(() => {
		const ed = editor;
		if (!ed) return;
		let later: ReturnType<typeof setTimeout> | undefined;
		const changed = ({ transaction }: { transaction: { docChanged: boolean } }) => {
			if (!transaction.docChanged || replacing) return;
			clearTimeout(later);
			later = setTimeout(() => search(), 200);
		};
		ed.on('transaction', changed);
		return () => {
			clearTimeout(later);
			ed.off('transaction', changed);
			markFound(ed, null);
		};
	});
	let replacing = false;

	/** Goes to a match, and puts the cursor there without going into the text. */
	function show(i: number) {
		const m = found[i];
		if (!m || !editor || editor.isDestroyed) return;
		current = i;
		const { state, view } = editor;
		view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, m.from, m.to)));
		markFound(editor, { found, current });
		goTo(editor, m);
	}
	function step(way: 1 | -1) {
		if (!found.length || !editor) return;
		const { from, to } = editor.state.selection;
		const m = found[current];
		// The first press goes to the one it is at.
		const isThere = m.from === from && m.to === to;
		show(isThere || way < 0 ? (current + way + found.length) % found.length : current);
	}

	function replace(which: Match[]): number {
		if (!editor || editor.isDestroyed || readOnly) return 0;
		replacing = true;
		try {
			return replaceIn(editor, which, replacement);
		} finally {
			replacing = false;
		}
	}
	function replaceOne() {
		search();
		const m = found[current];
		if (!m) return;
		replace([m]);
		search(m.from + replacement.length);
		if (found.length) show(current);
		else announce('No more matches');
	}
	function replaceAll() {
		search();
		const n = replace(found);
		search();
		announce(`Replaced ${many(n)}`);
	}
	function keys(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		e.stopPropagation();
		onclose();
	}
	const enter = (run: (e: KeyboardEvent) => void) => (e: KeyboardEvent) => {
		if (e.key !== 'Enter' || e.isComposing) return;
		e.preventDefault();
		run(e);
	};
</script>

<!-- Escape closes it from anywhere in it. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="find" role="search" aria-label="Find in this note" onkeydown={keys}>
	<div class="row">
		<input
			type="text"
			aria-label="Find"
			placeholder="Find"
			autocomplete="off"
			bind:this={field}
			bind:value={query.text}
			onkeydown={enter((e) => step(e.shiftKey ? -1 : 1))}
		/>
		<button
			type="button"
			aria-label="Previous match"
			title="Previous match"
			onclick={() => step(-1)}><ChevronUp size={16} /></button
		>
		<button type="button" aria-label="Next match" title="Next match" onclick={() => step(1)}
			><ChevronDown size={16} /></button
		>
		<p class="status" role="status">{status}</p>
	</div>
	{#if !readOnly}
		<div class="row">
			<input
				type="text"
				aria-label="Replace with"
				placeholder="Replace with"
				autocomplete="off"
				bind:value={replacement}
				onkeydown={enter(replaceOne)}
			/>
			<button type="button" class="text" disabled={!found.length} onclick={replaceOne}
				>Replace</button
			>
			<button type="button" class="text" disabled={!found.length} onclick={replaceAll}
				>Replace all</button
			>
		</div>
	{/if}
	<div class="row options">
		<button
			type="button"
			aria-pressed={query.matchCase}
			title="Match capital letters"
			aria-label="Match capital letters"
			onclick={() => (query.matchCase = !query.matchCase)}>Aa</button
		>
		<button
			type="button"
			aria-pressed={query.wholeWord}
			title="Whole words only"
			aria-label="Whole words only"
			onclick={() => (query.wholeWord = !query.wholeWord)}><u>ab</u></button
		>
		{#if !readOnly}
			<a href={resolve('/(app)/replace')} title="Find and replace in many notes">Many notes</a>
		{/if}
		<button type="button" class="close" aria-label="Close find" title="Close find" onclick={onclose}
			><X size={16} /></button
		>
	</div>
</div>

<style>
	.find {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1) var(--space-3);
		padding: var(--space-1) var(--space-3);
		border-bottom: var(--border-width) solid var(--border);
		background: var(--surface-0);
		font-size: var(--text-sm);
	}
	.row {
		display: flex;
		flex: 0 1 auto;
		align-items: center;
		gap: var(--space-1);
		min-width: 0;
	}
	.options {
		flex: 1 0 auto;
	}
	.close {
		margin-left: auto;
	}
	input {
		flex: 0 1 160px;
		width: 160px;
		min-width: 0;
		min-height: max(var(--tap-min), 30px);
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--surface-1);
		color: var(--text-primary);
	}
	button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: max(var(--tap-min), 30px);
		min-height: max(var(--tap-min), 30px);
		padding: 0 var(--space-1);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		white-space: nowrap;
		cursor: pointer;
	}
	button:hover:not(:disabled),
	button[aria-pressed='true'] {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	button[aria-pressed='true'] {
		color: var(--accent-text);
	}
	button:disabled {
		color: var(--text-muted);
		cursor: default;
	}
	button.text {
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--border-control);
		color: var(--text-primary);
	}
	a {
		padding: 0 var(--space-2);
		color: var(--accent-text);
		line-height: max(var(--tap-min), 30px);
		white-space: nowrap;
	}
	.status {
		min-width: 7.5em;
		margin: 0;
		color: var(--text-secondary);
		white-space: nowrap;
	}
	@media (max-width: 720px) {
		.row {
			flex: 1 1 100%;
		}
		input {
			flex: 1 1 0;
		}
		.options {
			order: -1;
		}
	}
</style>
