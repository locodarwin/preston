<script lang="ts">
	// Find and replace across the notes: each change to look at first, with those not wanted
	// left out, and then all of them, with one Undo.
	import { announce } from '../announce.svelte';
	import { messageOf } from '../api/client';
	import Button from '../components/Button.svelte';
	import Checkbox from '../components/Checkbox.svelte';
	import EmptyState from '../components/EmptyState.svelte';
	import { Growing } from '../growing.svelte';
	import { noteHref, noteTitle, UNFILED, whereIs } from '../notes';
	import { engine } from '../sync/engine.svelte';
	import { toasts } from '../toasts.svelte';
	import type { Query } from './inText';
	import { lookThrough, replaceInNote, type FoundIn } from './replacing';

	let { ws }: { ws: string } = $props();
	const replica = $derived(engine.replica(ws));

	let query = $state<Query>({ text: '', matchCase: false, wholeWord: false });
	let replacement = $state('');
	let place = $state('all');
	let found = $state.raw<FoundIn[]>([]);
	let looking = $state(false);
	/** What was looked for: the matches shown are of this. */
	let looked = $state.raw<Query | null>(null);
	/** The places left out, by note and number. */
	let left = $state.raw(new Set<string>());
	let doing = $state<{ done: number; all: number } | null>(null);
	let again = $state(0);

	const number = (n: number) => n.toLocaleString();
	const count = (n: number, one: string, many: string) => `${number(n)} ${n === 1 ? one : many}`;
	const open = $derived(found.filter((f) => !f.fixed));
	const fixed = $derived(found.length - open.length);
	const wanted = (f: FoundIn) =>
		new Set([...f.places.keys()].filter((i) => !left.has(`${f.note.id} ${i}`)));
	const picked = $derived(open.map((f) => ({ f, which: wanted(f) })).filter((p) => p.which.size));
	const total = $derived(picked.reduce((n, p) => n + p.which.size, 0));
	const growing = new Growing(() => open.length);

	$effect(() => {
		void again;
		const q = { ...query };
		const at = place === 'all' ? undefined : place || null;
		const stop = new AbortController();
		const soon = setTimeout(async () => {
			looking = !!q.text;
			left = new Set();
			await lookThrough(ws, q, at, (all) => !stop.signal.aborted && (found = all), stop.signal);
			if (stop.signal.aborted) return;
			looking = false;
			looked = q.text ? q : null;
		}, 250);
		looked = null;
		return () => (clearTimeout(soon), stop.abort());
	});

	function pick(keys: string[], on: boolean) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- put in whole
		const now = new Set(left);
		for (const k of keys)
			if (on) now.delete(k);
			else now.add(k);
		left = now;
	}

	async function replace() {
		if (!looked || doing) return;
		const [q, text, all] = [looked, replacement, picked];
		const undos: (() => Promise<boolean>)[] = [];
		let changed = 0;
		let missed = 0;
		let error: unknown;
		doing = { done: 0, all: all.length };
		for (const { f, which } of all) {
			try {
				const undo = await replaceInNote(ws, f, q, text, which);
				if (undo) {
					undos.push(undo);
					changed += which.size;
				}
			} catch (err) {
				missed++;
				error ??= err;
			}
			doing = { done: doing.done + 1, all: all.length };
			// So that the page draws, and what is typed elsewhere is heard.
			await new Promise((next) => setTimeout(next));
		}
		doing = null;
		again++;
		if (undos.length)
			toasts.show(
				`Replaced ${count(changed, 'match', 'matches')} in ${count(undos.length, 'note', 'notes')}`,
				{ onundo: () => void back(undos) }
			);
		if (error)
			toasts.error(
				`${count(missed, 'note was', 'notes were')} left as before. ${messageOf(error)}`
			);
	}
	async function back(undos: (() => Promise<boolean>)[]) {
		let error: unknown;
		for (const undo of undos)
			await undo().catch((err: unknown) => {
				error = err;
			});
		again++;
		if (error) toasts.error(messageOf(error));
		else announce('Every note is as it was');
	}
</script>

<div class="all">
	<div class="ask">
		<!-- svelte-ignore a11y_autofocus -->
		<label
			>Find
			<input type="text" autocomplete="off" autofocus bind:value={query.text} /></label
		>
		<label>Replace with <input type="text" autocomplete="off" bind:value={replacement} /></label>
		<label
			>In
			<select bind:value={place}>
				<option value="all">All notes</option>
				<option value="">{UNFILED}</option>
				{#each replica?.subnotebooks() ?? [] as s (s.id)}<option value={s.id}>{s.name}</option
					>{/each}
			</select></label
		>
	</div>
	<div class="options">
		<Checkbox label="Match capital letters" bind:checked={query.matchCase} />
		<Checkbox label="Whole words only" bind:checked={query.wholeWord} />
	</div>

	<div class="go">
		<Button disabled={!looked || !total || !!doing} onclick={() => void replace()}
			>{total && looked
				? `Replace ${count(total, 'match', 'matches')} in ${count(picked.length, 'note', 'notes')}`
				: 'Replace'}</Button
		>
		<p role="status">
			{#if doing}Replacing: {number(doing.done)} of {count(doing.all, 'note', 'notes')}
			{:else if looking}Looking…
			{:else if fixed && looked}
				{count(fixed, 'note that has it is', 'notes that have it are')} locked or only for you to read,
				and {fixed === 1 ? 'stays' : 'stay'} as before.
			{/if}
		</p>
	</div>

	{#if looked && !found.length}
		<EmptyState title="No matches" hint="No note has this in its text." />
	{/if}
	{#each open.slice(0, growing.limit) as f (f.note.id)}
		{@const keys = f.places.map((_, i) => `${f.note.id} ${i}`)}
		<section aria-label={noteTitle(f.note)}>
			<h2>
				<Checkbox
					hideLabel
					label={`Replace in ${noteTitle(f.note)}`}
					checked={keys.some((k) => !left.has(k))}
					onchange={(on) => pick(keys, on)}
				/>
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it -->
				<a href={noteHref(f.note)}>{noteTitle(f.note)}</a>
				{#if replica}<span class="where">{whereIs(replica, f.note)}</span>{/if}
			</h2>
			<ul>
				{#each f.places as p, i (i)}
					<li>
						<Checkbox
							hideLabel
							label={`${p.before}${p.match}${p.after}`}
							checked={!left.has(keys[i])}
							onchange={(on) => pick([keys[i]], on)}
						/>
						<p class:out={left.has(keys[i])}>
							{p.before}<del>{p.match}</del>{#if replacement}<ins>{replacement}</ins>{/if}{p.after}
						</p>
					</li>
				{/each}
			</ul>
		</section>
	{/each}
	<div use:growing.more></div>
</div>

<style>
	.all {
		display: grid;
		gap: var(--space-4);
		max-width: 60rem;
		padding: var(--space-4) var(--space-5);
	}
	.ask {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
	}
	label {
		display: grid;
		flex: 1 1 200px;
		gap: var(--space-1);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	input,
	select {
		min-height: max(var(--tap-min), 34px);
		min-width: 0;
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--surface-1);
		color: var(--text-primary);
	}
	.options,
	.go {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2) var(--space-4);
	}
	.go p {
		margin: 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	section {
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
	}
	h2 {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border-bottom: var(--border-width) solid var(--border);
		font-size: var(--text-md);
	}
	h2 a {
		align-content: center;
		overflow: hidden;
		color: var(--text-primary);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.where {
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 400;
	}
	ul {
		margin: 0;
		padding: var(--space-1) var(--space-3);
		list-style: none;
	}
	li {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		padding: var(--space-1) 0;
	}
	li p {
		min-width: 0;
		margin: 0;
		overflow-wrap: anywhere;
	}
	.out {
		color: var(--text-muted);
	}
	del {
		border-radius: 2px;
		background: var(--palette-red-soft);
	}
	ins {
		margin-left: 2px;
		border-radius: 2px;
		background: var(--palette-green-soft);
		text-decoration: none;
	}
	.out del,
	.out ins {
		background: none;
	}
	.out del {
		text-decoration: none;
	}
	.out ins {
		display: none;
	}
</style>
