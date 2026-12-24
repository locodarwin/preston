<script lang="ts">
	// Links that lead nowhere, pictures and files that are missing, and empty notes: go to
	// each and see to it there, or put the empty notes in the trash with one button.
	import Button from '../components/Button.svelte';
	import EmptyState from '../components/EmptyState.svelte';
	import { Growing } from '../growing.svelte';
	import { noteHref, noteTitle, whereIs } from '../notes';
	import { engine } from '../sync/engine.svelte';
	import type { Note } from '../sync/entities';
	import { relative } from '../time';
	import { toasts } from '../toasts.svelte';
	import { askServer } from './asking.svelte';
	import { dropEmpty, emptyNotes, lostIn, type Lost } from './tidy';
	import { untidy } from './untidy';

	let { ws }: { ws: string } = $props();

	const replica = $derived(engine.replica(ws));
	const server = askServer(() => ws, untidy);
	const said = $derived(server.said);
	const away = $derived(server.away);
	let dropping = $state(false);

	const lost = $derived(said || away ? lostIn(ws, said) : []);
	const links = $derived(lost.filter((l) => l.kind === 'note'));
	const files = $derived(lost.filter((l) => l.kind !== 'note'));
	const empty = $derived(emptyNotes(ws, said));
	const growing = {
		links: new Growing(() => links.length),
		files: new Growing(() => files.length),
		empty: new Growing(() => empty.length)
	};

	function saysOf(l: Lost): string {
		const named = l.words ? `“${l.words}”` : '';
		const gone = l.inTrash ? 'is in the trash' : 'is gone for good';
		if (l.kind === 'note')
			return named ? `${named} leads to a note that ${gone}` : `A link to a note that ${gone}`;
		if (l.kind === 'file') return named ? `The file ${named} ${gone}` : `A file that ${gone}`;
		// One from another device may still be on its way.
		return `The picture ${named} isn't here`.replace('  ', ' ');
	}
	const notes = (n: number) =>
		n === 1 ? '1 empty note' : `${n.toLocaleString('en-US')} empty notes`;

	async function drop() {
		dropping = true;
		try {
			const { count, undo } = await dropEmpty(ws, empty);
			if (count) toasts.show(`Moved ${notes(count)} to the trash`, { onundo: () => void undo() });
			else toasts.show('Those notes have something in them now, so they stay');
		} catch {
			toasts.error("The server didn't answer, so nothing was moved.");
		} finally {
			dropping = false;
		}
	}
</script>

{#snippet row(note: Note, says: string)}
	<li>
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it -->
		<a class="row" href={noteHref(note)}>
			<span class="name">{noteTitle(note)}</span>
			<span class="about">{replica ? `In ${whereIs(replica, note)}. ` : ''}{says}</span>
		</a>
	</li>
{/snippet}

{#if !said && !away}
	<p class="loading" role="status">Looking…</p>
{:else}
	{#if away}
		<p class="loading" role="status">
			The server can't be reached, so this shows only what is in the trash on this device. What is
			gone for good, and empty notes, need a connection.
		</p>
	{/if}
	{#if !lost.length && !empty.length}
		{#if !away}<EmptyState
				title="All tidy"
				hint="No lost links, missing files or empty notes."
			/>{/if}
	{:else}
		{#if links.length}
			<section aria-labelledby="tidy-links">
				<h2 id="tidy-links">Links that lead nowhere <span class="count">{links.length}</span></h2>
				<p class="hint">Open the note to take out the link, or bring back what it led to.</p>
				<ul aria-labelledby="tidy-links">
					{#each links.slice(0, growing.links.limit) as l (l.key)}{@render row(
							l.note,
							saysOf(l)
						)}{/each}
				</ul>
				<div use:growing.links.more></div>
			</section>
		{/if}
		{#if files.length}
			<section aria-labelledby="tidy-files">
				<h2 id="tidy-files">
					Missing pictures and files <span class="count">{files.length}</span>
				</h2>
				<p class="hint">
					A picture added on another device may still be on its way: open Preston there first.
				</p>
				<ul aria-labelledby="tidy-files">
					{#each files.slice(0, growing.files.limit) as l (l.key)}{@render row(
							l.note,
							saysOf(l)
						)}{/each}
				</ul>
				<div use:growing.files.more></div>
			</section>
		{/if}
		{#if empty.length}
			<section aria-labelledby="tidy-empty">
				<h2 id="tidy-empty">Empty notes <span class="count">{empty.length}</span></h2>
				<p class="hint">
					They never had a title, a word, a tag or anything else in them. The trash doesn't list
					such a note, as there is nothing to bring back; Undo does bring it back.
				</p>
				<div class="acts">
					<Button size="sm" disabled={dropping} onclick={drop}
						>Move {notes(empty.length)} to the trash</Button
					>
				</div>
				<ul aria-labelledby="tidy-empty">
					{#each empty.slice(0, growing.empty.limit) as n (n.id)}{@render row(
							n,
							`Made ${relative(n.createdAt)}`
						)}{/each}
				</ul>
				<div use:growing.empty.more></div>
			</section>
		{/if}
	{/if}
{/if}

<style>
	section {
		max-width: 60rem;
		padding: var(--space-4) var(--space-5);
	}
	.loading {
		padding: var(--space-3) var(--space-5);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	h2 {
		margin: 0;
		font-size: var(--text-md);
	}
	.count,
	.hint,
	.about {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.count {
		font-weight: normal;
	}
	.hint {
		margin: var(--space-1) 0 var(--space-3);
	}
	.acts {
		margin-bottom: var(--space-3);
	}
	ul {
		margin: 0;
		padding: 0;
		border-top: var(--border-width) solid var(--border);
		list-style: none;
	}
	li {
		border-bottom: var(--border-width) solid var(--border);
	}
	.row {
		display: flex;
		flex-direction: column;
		justify-content: center;
		min-height: var(--row-height);
		padding: var(--space-2) 0;
	}
	.row:hover .name {
		text-decoration: underline;
	}
	.name {
		overflow: hidden;
		color: var(--text-primary);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.about {
		overflow-wrap: anywhere;
	}
	@media (max-width: 720px) {
		section,
		.loading {
			padding-inline: var(--space-4);
		}
		.row {
			min-height: 56px;
		}
	}
</style>
