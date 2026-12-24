<script lang="ts">
	// A note's history: a version for each editing session, by who and when, with
	// what it changed, or how it differs from the note now, in the note's own
	// type; Restore, for all of it or for one paragraph; a name for one that matters; and among
	// them, who locked and unlocked the note or changed its tags, and when. History lives on the server, so it
	// needs a connection. Loaded only when opened.
	import Lock from '@lucide/svelte/icons/lock';
	import LockOpen from '@lucide/svelte/icons/lock-open';
	import Tag from '@lucide/svelte/icons/tag';
	import type { Node as PNode } from '@tiptap/pm/model';
	import { untrack } from 'svelte';
	import { api, call, messageOf, type Schemas } from '../../api/client';
	import { isLocked } from '../../noteLock';
	import { mayEdit } from '../../subnotebookRole';
	import { engine } from '../../sync/engine.svelte';
	import { HISTORY_WAIT, sendTyping } from '../../sync/sendTyping';
	import { listTags } from '../../tagWords';
	import { toasts } from '../../toasts.svelte';
	import Announcer from '../Announcer.svelte';
	import Button from '../Button.svelte';
	import { compare, type Row } from './compare';
	import NameForm from './NameForm.svelte';
	import { blocksOfText } from './read';
	import TextCompare from './TextCompare.svelte';
	import { moment } from './when';

	interface Props {
		ws: string;
		noteId: string;
		title: string;
		/** Whether the dialog is open; closing it sets this false. */
		open: boolean;
		/** Versions to show instead of the server's: the style guide's. */
		sample?: Schemas['NoteVersion'][];
	}

	let { ws, noteId, title, open = $bindable(), sample }: Props = $props();
	let dialog = $state<HTMLDialogElement>();
	let versions = $state.raw<Schemas['NoteVersion'][] | null>(null);
	let error = $state('');
	let chosen = $state(0);
	/** What the version is set beside: the one before it, or the note now. */
	let against = $state<'before' | 'now'>('before');
	/** Which version is being named, or the note as it is now. */
	let naming = $state<string | null>(null);
	const NOW = 'now';

	$effect(() => {
		if (open && dialog && !dialog.open) dialog.showModal();
		else if (!open && dialog?.open) dialog.close();
	});

	const fetched = () =>
		call(
			api.GET('/notebooks/{notebookId}/notes/{noteId}/versions', {
				params: { path: { notebookId: ws, noteId } }
			})
		);
	$effect(() => {
		if (!open) return;
		void noteId;
		versions = null;
		error = '';
		chosen = 0;
		against = 'before';
		naming = null;
		if (sample) {
			versions = sample;
			return;
		}
		let gone = false;
		// What was typed a moment ago is part of it.
		untrack(() => sendTyping(HISTORY_WAIT))
			.then(fetched)
			.then((v) => !gone && (versions = v))
			.catch((err) => !gone && (error = messageOf(err)));
		return () => (gone = true);
	});

	// A server that was away may have been updated, and have written the versions again as it
	// writes a text now. One of the older ones put back would change what nobody has.
	let reached = engine.reached;
	$effect(() => {
		if (engine.reached === reached) return;
		reached = engine.reached;
		if (!open || sample) return;
		const of = noteId;
		void untrack(fetched).then(
			(v) => {
				if (open && of === noteId && versions) take(v, shown?.id);
			},
			() => {} // those it has stay
		);
	});

	/** Shows other versions than it did, with one of them chosen. */
	function take(v: Schemas['NoteVersion'][], id: string | undefined) {
		versions = v;
		chosen = Math.max(
			0,
			bodies.findIndex((one) => one.id === id)
		);
	}

	const who = (v: Schemas['NoteVersion']) =>
		v.actorId ? v.actorName || 'Someone' : 'Before its history began';

	/** What happened that is no version of the text: a lock, an unlock, or tags put on and taken off. */
	function happened(v: Schemas['NoteVersion']): string {
		if (v.event !== 'tagged') return v.event === 'locked' ? 'Locked' : 'Unlocked';
		const [on, off] = [v.added ?? [], v.removed ?? []];
		const did = [
			on.length ? `added ${listTags(on)}` : '',
			off.length ? `took off ${listTags(off)}` : ''
		]
			.filter(Boolean)
			.join(' and ');
		return did.charAt(0).toUpperCase() + did.slice(1);
	}

	// The versions of the body; what else happened is listed among them but holds none.
	const bodies = $derived(versions?.filter((v) => !v.event) ?? []);
	const shown = $derived(bodies[chosen]);
	const note = $derived(engine.replica(ws)?.note(noteId));
	const current = $derived(note?.body ?? '');
	const mayName = $derived(!!note && mayEdit(ws, note.subnotebookId));
	const mayRestore = $derived(mayName && !isLocked(note!));
	/** What is on the left of the comparison, and on the right. */
	const pair = $derived.by(() => {
		if (!shown) return null;
		const then = blocksOfText(against === 'now' ? shown.body : (bodies[chosen + 1]?.body ?? ''));
		const now = blocksOfText(against === 'now' ? current : shown.body);
		return { then, now, comparison: compare(then, now) };
	});
	const isNow = $derived(!!shown && shown.body === current);
	const nothing = $derived(!!pair && pair.comparison.rows.every((r) => r.kind === 'same'));

	/** Puts a version's text back, or some of it, with a way to take just that back. */
	async function put(only?: (rows: Row[], now: PNode[]) => Row[], said?: string): Promise<boolean> {
		const v = shown;
		if (!v) return false;
		try {
			const { putText } = await import('./putBack');
			const undo = await putText(ws, noteId, v.body, only);
			if (!undo) return false;
			const what = v.name ? `“${v.name}”` : `the version from ${moment(v.at)}`;
			toasts.show(said ?? `Restored ${what}`, {
				onundo: () => void undo()
			});
			return true;
		} catch (err) {
			toasts.error(messageOf(err));
			return false;
		}
	}
	async function name(to: string) {
		const of = noteId;
		const { nameVersion } = await import('./name');
		const named = await nameVersion(ws, of, naming === NOW ? null : naming, to);
		if (!open || of !== noteId) return;
		// Its row in the list is there at once. A note named as it is now may have a new one.
		naming = null;
		const all = versions ?? [];
		const at = all.findIndex((v) => v.id === named.id);
		take(at < 0 ? await fetched().catch(() => [named, ...all]) : all.with(at, named), named.id);
		toasts.show(to ? `Named “${to}”` : 'Removed the name');
	}
	async function restore() {
		if (await put()) open = false;
	}
	/** Puts one paragraph back, found again in the note as it is this moment. */
	function restoreRow(row: Row): Promise<boolean> {
		const was = pair?.now ?? [];
		const text = (blocks: PNode[], r: Row) =>
			blocks
				.slice(...r.now)
				.map((b) => b.textContent)
				.join('\n');
		const wanted = text(was, row);
		return put(
			(rows, now) =>
				rows
					.filter(
						(r) =>
							r.kind === row.kind &&
							r.then[0] === row.then[0] &&
							r.then[1] === row.then[1] &&
							text(now, r) === wanted
					)
					// The same words may have been added twice: the one nearest to where it was.
					.sort((a, b) => Math.abs(a.now[0] - row.now[0]) - Math.abs(b.now[0] - row.now[0]))
					.slice(0, 1),
			row.kind === 'added' ? 'Removed the paragraph' : 'Restored the paragraph'
		);
	}
</script>

<dialog
	bind:this={dialog}
	class="history"
	aria-labelledby="note-history-title"
	onclose={() => (open = false)}
>
	<div class="top">
		<h2 id="note-history-title">History of {title}</h2>
		{#if mayName && bodies.length && naming !== NOW}
			<Button size="sm" onclick={() => (naming = NOW)}>Name it as it is now…</Button>
		{/if}
	</div>
	{#if naming === NOW}
		<NameForm onname={name} oncancel={() => (naming = null)} />
	{/if}
	{#if error}
		<p class="hint" role="alert">{error}</p>
	{:else if !versions}
		<p class="hint">Loading…</p>
	{:else if !versions.length}
		<p class="hint">Nothing has been written in this note yet.</p>
	{:else}
		<div class="split">
			<ul class="versions" aria-label="Versions">
				{#each versions as v (v.id)}
					{#if v.event}
						<li class="event">
							<span class="who"
								><span class="mark" aria-hidden="true"
									>{#if v.event === 'locked'}<Lock size={13} />{:else if v.event === 'tagged'}<Tag
											size={13}
										/>{:else}<LockOpen size={13} />{/if}</span
								><span class="did">{happened(v)}{v.event === 'tagged' ? ',' : ''} by {who(v)}</span
								></span
							>
							<span class="when">{moment(v.at)}</span>
						</li>
					{:else}
						<li>
							<button
								type="button"
								aria-current={v === shown ? 'true' : undefined}
								onclick={() => {
									chosen = bodies.indexOf(v);
									if (naming !== NOW) naming = null;
								}}
							>
								{#if v.name}<span class="name">{v.name}</span>{/if}
								<span class="who">{who(v)}</span>
								<span class="when">{moment(v.at)}</span>
							</button>
						</li>
					{/if}
				{/each}
			</ul>
			{#if shown}
				<section class="version" aria-label={shown.name || `The version from ${moment(shown.at)}`}>
					<div class="against" role="group" aria-label="What to show">
						<button
							type="button"
							aria-pressed={against === 'before'}
							onclick={() => (against = 'before')}>What changed then</button
						>
						<button type="button" aria-pressed={against === 'now'} onclick={() => (against = 'now')}
							>Compared with now</button
						>
					</div>
					<p class="hint">
						{#if against === 'now'}
							{#if nothing}This is how the note reads now.{:else}Underlined words were added since.
								Words struck through are only in this version.{/if}
						{:else if chosen === bodies.length - 1}The first version.{:else}Added words are
							underlined, removed ones struck through.{/if}
					</p>
					{#if pair}
						<div class="text">
							<TextCompare
								then={pair.then}
								now={pair.now}
								comparison={pair.comparison}
								onrestore={against === 'now' && mayRestore ? restoreRow : undefined}
							/>
						</div>
					{/if}
					{#if naming === shown.id}
						{#key shown.id}
							<NameForm name={shown.name} onname={name} oncancel={() => (naming = null)} />
						{/key}
					{:else if mayName}
						<div class="do">
							{#if mayRestore && !isNow}
								<Button onclick={() => void restore()}>Restore this version</Button>
							{/if}
							<Button onclick={() => (naming = shown.id)}
								>{shown.name ? 'Rename…' : 'Name this version…'}</Button
							>
						</div>
					{/if}
				</section>
			{/if}
		</div>
	{/if}
	<form method="dialog" class="close"><Button type="submit">Close</Button></form>
	{#if open}<Announcer inDialog />{/if}
</dialog>

<style>
	.history {
		width: min(980px, calc(100vw - 32px));
		max-height: 85vh;
		padding: calc(var(--space-5) - 1px);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--dialog-bg);
		color: var(--text-primary);
		box-shadow: var(--shadow-lg);
	}
	.history[open] {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.history::backdrop {
		/* With the value as written, for browsers whose ::backdrop does not inherit custom properties. */
		background: var(--scrim, oklch(0 0 0 / 0.25));
	}
	.top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2) var(--space-3);
	}
	h2 {
		font-size: var(--text-xl);
		overflow-wrap: anywhere;
	}
	.hint {
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
	.split {
		display: grid;
		grid-template-columns: minmax(180px, 240px) minmax(0, 1fr);
		gap: var(--space-4);
		min-height: 0;
		overflow: hidden;
	}
	.versions {
		display: grid;
		align-content: start;
		gap: 2px;
		margin: 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
	}
	.versions button {
		display: grid;
		width: 100%;
		min-height: max(var(--tap-min), 40px);
		padding: var(--space-1) var(--space-2);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-primary);
		text-align: left;
		cursor: pointer;
	}
	.versions button:hover {
		background: var(--surface-2);
	}
	.versions button[aria-current='true'] {
		background: var(--accent-soft);
	}
	.who {
		font-size: var(--text-sm);
		font-weight: 600;
	}
	/* What someone called it comes first, over who wrote it and when. */
	.name {
		grid-column: 1 / -1;
		font-size: var(--text-sm);
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.name + .who {
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 400;
	}
	.did {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	/* A lock or unlock, or tags: listed in its place, with nothing to choose. */
	.event {
		display: grid;
		padding: var(--space-1) var(--space-2);
		color: var(--text-secondary);
	}
	.event .who {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		font-weight: 500;
	}
	.mark {
		display: inline-flex;
	}
	.when {
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	.version {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		min-height: 0;
	}
	/* What changed, or how it differs from the note now. */
	.against {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		margin: 0;
		padding: 0;
		border: none;
	}
	.against button {
		min-height: max(var(--tap-min), 28px);
		padding: 0 var(--space-3);
		border: none;
		border-radius: var(--radius-full);
		background: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.against button[aria-pressed='true'] {
		background: var(--accent-soft);
		color: var(--text-primary);
		font-weight: 550;
	}
	.text {
		flex: 1;
		min-height: 120px;
		padding: var(--space-3) var(--space-4);
		overflow: auto;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-0);
	}
	.do {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	@media (max-width: 640px) {
		.split {
			grid-template-columns: 1fr;
		}
	}
	/* A sheet as tall as the screen allows on a phone: the versions in a
	   short list that scrolls, the change under it. */
	@media (max-width: 720px) {
		.history {
			width: 100%;
			max-width: 100%;
			height: 92dvh;
			max-height: 92dvh;
			margin: auto 0 0;
			padding: var(--space-4) max(var(--space-4), env(safe-area-inset-right))
				calc(var(--space-3) + env(safe-area-inset-bottom))
				max(var(--space-4), env(safe-area-inset-left));
			border: none;
			border-radius: var(--radius-lg) var(--radius-lg) 0 0;
		}
		h2 {
			font-size: var(--text-lg);
		}
		.split {
			flex: 1;
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: auto minmax(0, 1fr);
			gap: var(--space-3);
		}
		.versions {
			max-height: 30dvh;
			border-bottom: var(--border-width) solid var(--border);
		}
		.versions button {
			grid-template-columns: minmax(0, 1fr) auto;
			align-items: center;
			column-gap: var(--space-2);
			min-height: var(--touch-target);
		}
		.who,
		.name {
			font-size: var(--text-md);
		}
		.close :global(button) {
			justify-content: center;
			width: 100%;
			min-height: var(--touch-target);
		}
	}
</style>
