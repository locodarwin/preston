<script lang="ts">
	// A draft to read, set as the manuscript is: its headings, and each
	// section's text once it is near the screen, since a book is long.
	import './text.css';
	import { untrack } from 'svelte';
	import { DEFAULTS } from '../../manuscript/appearance';
	import { sectionName } from '../../book/names';
	import { layOut, place, type Row } from '../../manuscript/outline';
	import type { BookText } from '../../drafts';
	import Button from '../Button.svelte';
	import { drawBlocks } from './draw';
	import { failureOf, OFFLINE_DRAFT, type BookHistory, type Failure } from './history.svelte';
	import { blocksOfText } from './read';

	interface Props {
		history: BookHistory;
		draft: string;
		language: string;
	}
	let { history, draft, language }: Props = $props();

	let book = $state.raw<BookText | null>(null);
	let failed = $state.raw<Failure | null>(null);
	let tries = $state(0);
	let root = $state<HTMLElement>();

	$effect(() => {
		const id = draft;
		void tries;
		let gone = false;
		book = null;
		failed = null;
		history.textOf(id).then(
			(b) => {
				if (!gone) book = b;
			},
			(err) => {
				if (!gone) failed = failureOf(err, OFFLINE_DRAFT);
			}
		);
		return () => (gone = true);
	});
	const rows = $derived.by((): Row[] => {
		const b = book;
		if (!b) return [];
		return layOut(
			place(b.sections),
			{ numbers: DEFAULTS.numbers, sceneTitles: DEFAULTS.sceneTitles, language },
			(id) => !!b.textOf(id).trim()
		);
	});
	/** The level of its highest heading: a book need not have parts. */
	const top = $derived(Math.min(...rows.flatMap((r) => r.headings.map((h) => h.level))));
	const words = $derived(
		new Map([...(book?.sections ?? []), ...(book?.trashed ?? [])].map((s) => [s.id, s.words]))
	);
	/** What was in the trash, for the words of it: all that says something. */
	const trashed = $derived(
		(book?.trashed ?? []).filter((s) => s.synopsis.trim() || book?.textOf(s.id).trim())
	);

	/** Draws a section's text when it is about to be seen, and leaves it there. */
	function near(id: string) {
		return (el: HTMLElement) => {
			const b = book;
			if (!b) return;
			// About how tall it will be, so that the scrollbar is honest.
			el.style.minHeight = `${Math.round(((words.get(id) ?? 0) / 11) * 32)}px`;
			const watch = new IntersectionObserver(
				(seen) => {
					if (!seen.some((s) => s.isIntersecting)) return;
					watch.disconnect();
					el.style.minHeight = '';
					el.replaceChildren(...drawBlocks(blocksOfText(b.textOf(id))));
				},
				{ root: root?.parentElement, rootMargin: '1200px 0px' }
			);
			watch.observe(el);
			return () => watch.disconnect();
		};
	}

	// The scene that was open is the one it opens at, and one chosen in the contents is gone to.
	$effect(() => {
		const id = history.sectionId;
		const el = root;
		if (!rows.length || !el || !id) return;
		untrack(() => {
			const row =
				rows.find((r) => r.id === id) ?? rows.find((r) => r.headings.some((h) => h.id === id));
			if (!row || row === rows[0]) return;
			el.querySelector(`[data-in-draft="${CSS.escape(row.id)}"]`)?.scrollIntoView();
		});
	});
</script>

{#if failed}
	<div class="hint" role="alert">
		<p>{failed.message}</p>
		<Button size="sm" onclick={() => tries++}>Try again</Button>
	</div>
{:else if !book}
	<p class="hint" role="status">Loading…</p>
{:else}
	<article class="hist-text" bind:this={root} lang={language}>
		{#each rows as r (r.id)}
			<section data-in-draft={r.id} class:excluded={r.excluded}>
				{#if r.separator}<div class="between" role="separator" aria-label="Scene break">
						* * *
					</div>{/if}
				{#each r.headings as h (h.id)}
					<svelte:element this={`h${3 + h.level - top}`} class="heading {h.kind}">
						{#if h.label}<span class="label">{h.label}</span>{/if}
						{#if h.title || !h.label}<span class="title">{h.title || 'Untitled'}</span>{/if}
					</svelte:element>
				{/each}
				{#if r.excluded}<p class="left-out">Not in the book</p>{/if}
				<div class="hist-body" {@attach near(r.id)}></div>
			</section>
		{/each}
		{#if trashed.length}
			<section class="trashed" aria-labelledby="draft-trashed">
				<h3 class="heading" id="draft-trashed"><span class="title">In the trash</span></h3>
				<p class="left-out">Restoring this draft puts these back in the trash.</p>
				{#each trashed as s (s.id)}
					<h4 class="heading"><span class="title small">{sectionName(s)}</span></h4>
					{#if s.synopsis.trim()}<p class="synopsis">{s.synopsis}</p>{/if}
					<div class="hist-body" {@attach near(s.id)}></div>
				{/each}
			</section>
		{/if}
	</article>
{/if}

<style>
	.heading {
		margin: 0;
		padding: calc(2.6 * var(--ms-size)) 0 calc(1.4 * var(--ms-size));
		text-align: center;
		text-indent: 0;
	}
	section:first-child .heading {
		padding-top: 0;
	}
	.label {
		display: block;
		color: var(--text-secondary);
		font-family: var(--font-ui);
		font-size: var(--text-sm);
		font-weight: 400;
	}
	.title {
		display: block;
		font-size: 1.45em;
		line-height: 1.25;
	}
	.trashed {
		margin-top: calc(3 * var(--ms-size));
		border-top: var(--border-width) solid var(--border);
	}
	section.trashed .heading {
		padding-top: calc(1.6 * var(--ms-size));
	}
	.title.small {
		font-size: 1.15em;
	}
	.synopsis {
		color: var(--text-secondary);
		font-family: var(--font-ui);
		font-size: var(--text-sm);
		text-indent: 0;
	}
	.heading.part .title {
		font-size: 1.8em;
	}
	.between {
		margin: 1.2em 0;
		color: var(--text-secondary);
		line-height: 1.4;
		text-align: center;
	}
	.left-out {
		color: var(--text-secondary);
		font-family: var(--font-ui);
		font-size: var(--text-xs);
		text-align: center;
		text-indent: 0;
	}
	.hint {
		max-width: var(--ms-width);
		margin: 0 auto;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.hint p {
		margin: 0 0 var(--space-3);
	}
</style>
