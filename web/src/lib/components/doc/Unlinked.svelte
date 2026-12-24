<script lang="ts">
	// Under what links to a note: where other notes name it without a link, each to be
	// linked with a click, or all of them.
	import FileText from '@lucide/svelte/icons/file-text';
	import { tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { messageOf } from '../../api/client';
	import { atMatch } from '../../find/atMatch.svelte';
	import { unlinkedIn, type Unlinked } from '../../find/unlinkedIn';
	import { isLocked } from '../../noteLock';
	import { noteHref, noteTitle } from '../../notes';
	import { mayEdit } from '../../subnotebookRole';
	import { engine } from '../../sync/engine.svelte';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';

	let { ws, id }: { ws: string; id: string } = $props();
	const uid = $props.id();
	/** How many are shown before all of them are asked for. */
	const FEW = 8;

	const replica = $derived(engine.replica(ws));
	let found = $state.raw<Unlinked[]>([]);
	let isAll = $state(false);
	let busy = $state(false);
	let section = $state<HTMLElement>();
	// Without what went out of sight since, at once.
	const places = $derived(
		found.flatMap((p) => {
			const note = replica?.isLive(p.id) ? replica.note(p.id) : null;
			return note ? [{ ...p, note, may: !isLocked(note) && mayEdit(ws, note.subnotebookId) }] : [];
		})
	);
	const shown = $derived(isAll ? places : places.slice(0, FEW));
	const linkable = $derived(places.filter((p) => p.may));

	let stop: AbortController | undefined;
	let again: ReturnType<typeof setTimeout> | undefined;
	async function look() {
		clearTimeout(again);
		again = undefined;
		stop?.abort();
		const mine = (stop = new AbortController());
		const all = await unlinkedIn(ws, id, mine.signal);
		if (all && !mine.signal.aborted) found = all;
	}
	// It follows the notes, but not each letter that someone types in one.
	let isFirst = true;
	$effect(() => {
		void replica?.changes;
		untrack(() => {
			if (isFirst) void look();
			else again ??= setTimeout(look, 800);
			isFirst = false;
		});
	});
	$effect(() => () => {
		clearTimeout(again);
		stop?.abort();
	});

	function open(e: MouseEvent, p: (typeof places)[number]) {
		// A new tab or window is the browser's to open.
		if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it
		void goto(noteHref(p.note)).then(() => atMatch.set(p.id, [p.words]));
	}

	/** Links these, and says so, with a way back. */
	async function link(these: typeof places, at: number) {
		if (busy) return;
		busy = true;
		const undos: (() => Promise<boolean>)[] = [];
		let done = 0;
		let error: unknown;
		try {
			const { linkNames } = await import('../../find/linkNames');
			for (const p of new Map(these.map((p) => [p.id, p])).values()) {
				const which = these.filter((q) => q.id === p.id).map((q) => q.nth);
				try {
					const undo = await linkNames(ws, p.id, id, which, p.count);
					if (undo) undos.push(undo);
					done += which.length;
				} catch (err) {
					error = err;
				}
			}
		} catch (err) {
			error = err;
		}
		if (undos.length)
			toasts.show(
				these.length === 1
					? `Linked in "${noteTitle(these[0].note)}"`
					: `Linked ${done.toLocaleString('en-US')} of ${these.length.toLocaleString('en-US')} places`,
				{ onundo: () => void Promise.all(undos.map((undo) => undo())) }
			);
		if (error) toasts.error(messageOf(error));
		await look();
		busy = false;
		await tick();
		// The one that had the focus is gone.
		if (document.activeElement && document.activeElement !== document.body) return;
		const left = section?.querySelectorAll<HTMLElement>('li .button');
		(left?.[Math.min(at, left.length - 1)] ?? section)?.focus();
	}
</script>

{#if places.length}
	<section bind:this={section} tabindex="-1" aria-labelledby="{uid}-title">
		<div class="head">
			<h2 id="{uid}-title">Named without a link</h2>
			{#if linkable.length > 1}
				<Button size="sm" aria-disabled={busy} onclick={() => link(linkable, 0)}
					>Link all {linkable.length.toLocaleString('en-US')}</Button
				>
			{/if}
		</div>
		<ul>
			{#each shown as p, i (p.key)}
				<li>
					<FileText size={14} aria-hidden="true" />
					<div class="what">
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it -->
						<a href={noteHref(p.note)} onclick={(e) => open(e, p)}>{noteTitle(p.note)}</a>
						<p>
							{#each p.parts as part, j (j)}{#if part.hit}<mark>{part.text}</mark
									>{:else}{part.text}{/if}{/each}
						</p>
					</div>
					{#if p.may}
						<Button
							size="sm"
							aria-disabled={busy}
							aria-label={`Link it in "${noteTitle(p.note)}"${p.count > 1 ? `, ${p.nth + 1} of ${p.count}` : ''}`}
							onclick={() => link([p], i)}>Link</Button
						>
					{:else if isLocked(p.note)}
						<span class="locked">Locked</span>
					{/if}
				</li>
			{/each}
		</ul>
		{#if places.length > shown.length}
			<div>
				<Button size="sm" variant="ghost" onclick={() => (isAll = true)}
					>Show all {places.length.toLocaleString('en-US')}</Button
				>
			</div>
		{/if}
	</section>
{/if}

<style>
	section {
		display: grid;
		gap: var(--space-2);
		margin-top: var(--space-4);
	}
	section:focus {
		outline: none;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
	}
	h2 {
		font-size: var(--text-sm);
		font-weight: 600;
		color: var(--text-secondary);
	}
	ul {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		color: var(--text-secondary);
	}
	li > :global(svg) {
		flex: none;
		margin-top: 4px;
	}
	.what {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	a {
		color: var(--accent-text);
		text-decoration: underline;
	}
	p {
		margin: 0;
		font-size: var(--text-sm);
	}
	mark {
		border-radius: 2px;
		background: var(--highlight-yellow);
		color: var(--highlight-text);
	}
	.locked {
		font-size: var(--text-sm);
	}
	@media (max-width: 720px) {
		section {
			margin-top: var(--space-6);
		}
		ul {
			gap: 0;
			border-top: var(--border-width) solid var(--border);
		}
		li {
			align-items: center;
			gap: var(--space-3);
			padding: var(--space-2) 0;
			border-bottom: var(--border-width) solid var(--border);
		}
		a {
			display: flex;
			align-items: center;
			min-height: var(--touch-target);
			color: var(--text-primary);
			font-size: var(--text-lg);
			text-decoration: none;
		}
		section :global(.button) {
			flex: none;
			height: var(--touch-target);
			font-size: var(--text-md);
		}
	}
</style>
