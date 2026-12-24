<script lang="ts">
	// Search: every note of the notebook, from this device's own copy, as one types.
	// Commands are the palette's, a key or, on a phone, a button away.
	import CalendarDays from '@lucide/svelte/icons/calendar-days';
	import FileText from '@lucide/svelte/icons/file-text';
	import MessageSquareText from '@lucide/svelte/icons/message-square-text';
	import Notebook from '@lucide/svelte/icons/notebook';
	import SearchIcon from '@lucide/svelte/icons/search';
	import Tag from '@lucide/svelte/icons/tag';
	import Users from '@lucide/svelte/icons/users';
	import X from '@lucide/svelte/icons/x';
	import { tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { announce } from '../../announce.svelte';
	import { about } from '../../ask/about.svelte';
	import { asking } from '../../find/asking.svelte';
	import { atMatch } from '../../find/atMatch.svelte';
	import { peopleIn, placesIn, readAhead, type Hit } from '../../find/finder';
	import { Following } from '../../find/following.svelte';
	import type { Filter } from '../../find/match';
	import { MAX_QUERY } from '../../find/query';
	import { Growing } from '../../growing.svelte';
	import { noteHref, UNFILED } from '../../notes';
	import { part } from '../../part';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import { inTree } from '../../tagWords';
	import { ui } from '../../ui.svelte';
	import Announcer from '../Announcer.svelte';
	import Kbd from '../Kbd.svelte';
	import Choose from './Choose.svelte';
	import ChooseDate from './ChooseDate.svelte';
	import FoundNote from './FoundNote.svelte';
	import { sayFilter } from './sayFilter';

	// The style guide gives it a sample notebook; the app, the one in view.
	let { ws: sample }: { ws?: string } = $props();
	const uid = $props.id();
	const ws = $derived(sample ?? session.notebook?.id ?? '');
	const replica = $derived(engine.replica(ws));
	const open = $derived(ui.overlay === 'search');

	let dialog = $state<HTMLDialogElement>();
	let input = $state<HTMLInputElement>();

	const found = new Following(
		() => (open ? { ws, words: asking.words, filters: asking.filters } : null),
		() => {
			if (openFirst) go(shown[0]);
			openFirst = false;
		}
	);
	const shown = $derived(found.hits);
	/** Whether they are all there is to what is asked now. */
	const done = $derived(found.done);
	/** Enter was pressed before they were. */
	let openFirst = false;
	let chosen = $state<string | null>(null);
	const active = $derived(
		Math.max(
			0,
			shown.findIndex((h) => h.id === chosen)
		)
	);
	/** How many are drawn at first: more than fit. */
	const FIRST = 20;
	const growing = new Growing(() => shown.length);
	const optionId = (h: Hit) => `${uid}-${h.id}`;

	let ahead: AbortController | undefined;
	$effect(() => {
		if (!open) return;
		const notebook = ws;
		untrack(() => {
			if (asking.ws !== notebook) asking.clear();
			asking.ws = notebook;
			if (ui.asked !== null) {
				asking.clear();
				asking.words = ui.asked.slice(0, MAX_QUERY);
			}
			dialog?.showModal();
			input?.focus();
			input?.select();
			ahead = new AbortController();
			void readAhead(notebook, ahead.signal);
			if (!sample) void about.look();
		});
		return () => {
			ahead?.abort();
			openFirst = false;
			choosing = null;
			dialog?.close();
		};
	});
	$effect(() => {
		if (!open) return;
		void asking.words;
		void asking.filters;
		untrack(() => {
			chosen = null;
			openFirst = false;
			growing.limit = FIRST;
		});
	});
	// The count is said once what is asked, or the count, is another.
	let counted = '';
	const asks = $derived(asking.words.trim() !== '' || asking.filters.length > 0);
	$effect(() => {
		if (!open || !asks) return void (counted = '');
		if (!done) return;
		const now = `${asking.words}\n${JSON.stringify(asking.filters)}\n${shown.length}`;
		if (now === counted) return;
		counted = now;
		announce(shown.length ? howMany(shown.length) : 'No notes found', 500);
	});
	/** Whether notes here are found by what they mean too: the server does that, for a whole
	 *  notebook or a subnotebook. */
	const byMeaning = $derived(
		!sample &&
			about.now.meaning &&
			about.isOn(ws) &&
			asking.words.trim() !== '' &&
			asking.filters.every((f) => f.kind === 'in' && f.id !== null)
	);
	const howMany = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'note' : 'notes'}`;

	function go(hit: Hit | undefined) {
		if (!hit) return;
		const { words } = found;
		ui.close();
		// After the page has gone to its top, as it does for any address.
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it
		void goto(noteHref(hit)).then(() => atMatch.set(hit.id, words));
	}

	function keys(e: KeyboardEvent) {
		const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
		if (step) {
			e.preventDefault();
			const to = shown[Math.max(0, Math.min(shown.length - 1, active + step))];
			if (!to) return;
			chosen = to.id;
			if (growing.limit <= active + 1) growing.limit = active + 30;
			void tick().then(() =>
				document.getElementById(optionId(to))?.scrollIntoView({ block: 'nearest' })
			);
		} else if (e.key === 'Enter') {
			// An input method's Enter confirms what is being composed.
			if (e.isComposing) return;
			e.preventDefault();
			// Not what an earlier word found.
			if (done) go(shown[active]);
			else openFirst = true;
		}
	}

	// The filters: a chip each, pressed for what there is to choose.
	type Kind = Filter['kind'];
	let choosing = $state<{ kind: Kind; by: Element } | null>(null);
	const of = <K extends Kind>(kind: K) =>
		asking.filters.find((f): f is Extract<Filter, { kind: K }> => f.kind === kind);
	const put = (kind: Kind, filter: Filter | undefined) =>
		(asking.filters = [
			...asking.filters.filter((f) => f.kind !== kind),
			...(filter ? [filter] : [])
		]);
	const CHIPS = [
		{ kind: 'in', name: 'Subnotebook', any: 'Any subnotebook', icon: Notebook },
		{ kind: 'tag', name: 'Tag', any: 'Any tag', icon: Tag },
		{ kind: 'date', name: 'Date', any: 'Any time', icon: CalendarDays },
		{ kind: 'by', name: 'Person', any: 'Anyone', icon: Users }
	] as const;
	const ANY = '';
	const NO_PLACE = 'unfiled';
	const choices = $derived.by(() => {
		if (!choosing || !replica || choosing.kind === 'date') return [];
		const { kind } = choosing;
		const any = { id: ANY, name: CHIPS.find((c) => c.kind === kind)!.any };
		if (kind === 'in') return [any, { id: NO_PLACE, name: UNFILED }, ...placesIn(replica)];
		if (kind === 'by') return [any, ...peopleIn(ws, replica)];
		return [
			any,
			...inTree(replica.tags().values())
				.filter((t) => t.notes)
				.map((t) => ({ id: t.tag, name: `#${t.tag}` }))
		];
	});
	const now = $derived.by(() => {
		const f = choosing && of(choosing.kind);
		if (!f) return ANY;
		if (f.kind === 'in') return f.id ?? NO_PLACE;
		return f.kind === 'tag' ? f.tag : f.kind === 'by' ? f.id : ANY;
	});
	function pick(id: string) {
		const kind = choosing!.kind;
		if (id === ANY) put(kind, undefined);
		else if (kind === 'in') put(kind, { kind, id: id === NO_PLACE ? null : id });
		else if (kind === 'tag') put(kind, { kind, tag: id });
		else if (kind === 'by') put(kind, { kind, id });
	}
</script>

<!-- Escape frees the overlay at once (cancel). The close event comes later, and by
     then a key may have opened the dialog again: on an open one it changes nothing. -->
<dialog
	bind:this={dialog}
	class="search"
	aria-label="Search"
	onclose={(e) => !e.currentTarget.open && open && ui.close()}
	oncancel={(e) => e.target === e.currentTarget && open && ui.close()}
	onclick={(e) => e.target === e.currentTarget && ui.close()}
>
	<div class="all">
		<div class="bar">
			<span class="field">
				<span class="glass" aria-hidden="true"><SearchIcon size={18} /></span>
				<input
					type="text"
					inputmode="search"
					aria-label="Search the notes"
					placeholder="Search the notes"
					maxlength={MAX_QUERY}
					autocomplete="off"
					enterkeyhint="go"
					role="combobox"
					aria-expanded="true"
					aria-controls="{uid}-results"
					aria-autocomplete="list"
					aria-activedescendant={shown[active] ? optionId(shown[active]) : undefined}
					bind:this={input}
					bind:value={asking.words}
					onkeydown={keys}
				/>
			</span>
			{#if asks}
				<button
					class="clear"
					type="button"
					onclick={() => {
						asking.clear();
						input?.focus();
					}}>Clear</button
				>
			{/if}
			<button class="close" type="button" aria-label="Close search" onclick={() => ui.close()}
				><X size={18} /></button
			>
		</div>
		<div class="chips" role="group" aria-label="Filters">
			{#each CHIPS as c (c.kind)}
				{@const f = of(c.kind)}
				<button
					type="button"
					class:on={f}
					aria-haspopup="dialog"
					onclick={(e) => (choosing = { kind: c.kind, by: e.currentTarget })}
				>
					<c.icon size={14} />
					{#if f}<span class="visually-hidden">{c.name}: </span><span class="what"
							>{sayFilter(f, ws)}</span
						>{:else if c.kind === 'in'}<span>Any<span class="rest">&nbsp;subnotebook</span></span
						>{:else}{c.name}{/if}
				</button>
			{/each}
		</div>
		{#if done && !shown.length}
			<p class="none">{asks ? 'No notes found.' : 'There are no notes yet.'}</p>
		{/if}
		<div class="found">
			<ul id="{uid}-results" role="listbox" aria-label="Notes">
				{#each shown.slice(0, growing.limit) as hit, i (hit.id)}
					<!-- The field has the keys. -->
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<li
						id={optionId(hit)}
						role="option"
						aria-selected={i === active}
						class:typed={asks}
						onclick={() => go(hit)}
						onpointermove={() => (chosen = hit.id)}
					>
						<FileText size={16} />
						<FoundNote replica={replica!} row={hit.row} words={found.words} changed={hit.changed} />
					</li>
				{/each}
				<li class="end" role="presentation" use:growing.more></li>
			</ul>
			{#if byMeaning}
				{#await part(() => import('../ask/CloseInMeaning.svelte')) then { default: CloseInMeaning }}
					{@const place = of('in')}
					<CloseInMeaning
						{ws}
						replica={replica!}
						words={asking.words.trim()}
						subnotebook={place?.id ?? null}
						without={done ? shown : null}
					/>
				{/await}
			{/if}
			{#if !sample && about.now.answers}
				<button class="ask" type="button" onclick={() => ui.ask(asking.words.trim())}
					><MessageSquareText size={16} />Ask your notes</button
				>
			{/if}
		</div>
		<footer>
			<span class="count"
				>{done || shown.length ? `${howMany(shown.length)}, from this device` : ''}</span
			>
			{#if asks}
				<button
					class="save"
					type="button"
					onclick={() => ui.saveSearch({ query: asking.words.trim(), filters: asking.filters })}
					>Save this search</button
				>
			{/if}
			<span class="keys" aria-hidden="true">
				<Kbd keys={['Enter']} /> open
				<Kbd command="palette" /> for commands
			</span>
			<button class="commands" type="button" onclick={() => ui.open('palette')}>Commands</button>
		</footer>
	</div>
	<!-- The page's live regions are inert behind a modal dialog. -->
	{#if open}<Announcer inDialog />{/if}
</dialog>

{#if choosing?.kind === 'date'}
	<ChooseDate
		filter={of('date')}
		by={choosing.by}
		onpick={(f) => put('date', f)}
		onclose={() => (choosing = null)}
	/>
{:else if choosing}
	{@const chip = CHIPS.find((c) => c.kind === choosing!.kind)!}
	<Choose
		label={chip.name}
		icon={chip.icon}
		{choices}
		chosen={now}
		by={choosing.by}
		onpick={pick}
		onclose={() => (choosing = null)}
	/>
{/if}

<style>
	.search {
		width: min(600px, calc(100vw - 32px));
		margin: 12vh auto auto;
		padding: 0;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--dialog-bg);
		color: var(--text-primary);
		box-shadow: var(--shadow-lg);
		overflow: hidden;
	}
	.search::backdrop {
		background: var(--scrim, oklch(0 0 0 / 0.25));
	}
	.bar {
		display: flex;
		align-items: center;
		border-bottom: var(--border-width) solid var(--border);
	}
	input {
		flex: 1;
		min-width: 0;
		width: 100%;
		height: 52px;
		padding: 0 var(--space-4);
		border: none;
		background: none;
		font-size: var(--text-lg);
	}
	input:focus-visible {
		box-shadow: none;
	}
	.field {
		display: contents;
	}
	.glass {
		display: none;
	}
	.bar button,
	.commands,
	.save {
		display: inline-grid;
		flex: none;
		place-items: center;
		min-height: max(var(--tap-min), 28px);
		margin-right: var(--space-2);
		padding: 0 var(--space-2);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.bar button:hover,
	.commands:hover,
	.save:hover {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	/* Escape closes it on a desktop, and a key opens the commands. */
	.bar .close,
	.commands {
		display: none;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border-bottom: var(--border-width) solid var(--border);
	}
	.chips button {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 28px);
		max-width: 100%;
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-full);
		background: none;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 550;
		cursor: pointer;
	}
	.chips button:hover {
		color: var(--text-primary);
	}
	.chips .on {
		border-color: var(--accent);
		background: var(--accent-soft);
		color: var(--text-primary);
	}
	.chips :global(svg) {
		flex: none;
	}
	.what {
		max-width: 180px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.found {
		max-height: min(420px, 52vh);
		overflow-y: auto;
	}
	ul {
		margin: 0;
		padding: var(--space-2);
		list-style: none;
	}
	li[role='option'] {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		color: var(--text-secondary);
		cursor: pointer;
	}
	li > :global(svg) {
		flex: none;
	}
	/* A bar as well as the tint marks the chosen one. */
	li[aria-selected='true'] {
		box-shadow: inset 3px 0 0 var(--accent);
		background: var(--accent-soft);
		color: var(--text-primary);
	}
	.ask {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: calc(100% - 2 * var(--space-2));
		min-height: max(var(--tap-min), 36px);
		margin: 0 var(--space-2) var(--space-2);
		padding: var(--space-2) var(--space-3);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--accent-text);
		font: inherit;
		font-size: var(--text-sm);
		text-align: left;
		cursor: pointer;
	}
	.ask:hover {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	.end {
		height: 0;
	}
	.none {
		margin: 0;
		padding: var(--space-4) var(--space-5) var(--space-2);
		color: var(--text-secondary);
	}
	footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		min-height: 36px;
		padding: var(--space-1) var(--space-4);
		border-top: var(--border-width) solid var(--border);
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	.save {
		margin: 0;
		color: var(--accent-text);
	}
	.keys {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
	}
	/* A phone: the whole screen, as the Search tab, with the notes running down to
	   the keyboard. */
	@media (max-width: 720px) {
		.search[open] {
			width: 100%;
			max-width: 100%;
			height: 100dvh;
			max-height: 100dvh;
			margin: 0;
			padding: env(safe-area-inset-top) 0 env(safe-area-inset-bottom);
			border: none;
			border-radius: 0;
		}
		.all {
			display: flex;
			flex-direction: column;
			height: 100%;
		}
		.bar {
			gap: var(--space-1);
			padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
		}
		.bar button {
			min-width: var(--touch-target);
			min-height: var(--touch-target);
			margin: 0;
			font-size: var(--text-md);
		}
		.bar .close {
			display: grid;
		}
		.field {
			position: relative;
			display: flex;
			flex: 1;
			min-width: 0;
		}
		.glass {
			position: absolute;
			top: 50%;
			left: var(--space-3);
			display: grid;
			color: var(--text-secondary);
			transform: translateY(-50%);
			pointer-events: none;
		}
		input {
			height: var(--touch-target);
			padding: 0 var(--space-3) 0 calc(var(--space-3) + 18px + var(--space-2));
			border-radius: var(--radius-lg);
			background: var(--surface-2);
		}
		input:focus-visible {
			box-shadow: inset 0 0 0 2px var(--accent);
		}
		/* One row, which runs off the side when what was picked is long. */
		.chips {
			flex: none;
			flex-wrap: nowrap;
			overflow-x: auto;
			scrollbar-width: none;
		}
		.chips button {
			flex: none;
			min-height: var(--touch-target);
		}
		/* Said, but not shown, so that all four fit. */
		.rest {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
		.found {
			flex: 1;
			max-height: none;
		}
		ul {
			padding: 0;
		}
		li[role='option'] {
			display: grid;
			grid-template-columns: auto minmax(0, 1fr);
			align-items: start;
			gap: 2px var(--space-4);
			min-height: 56px;
			padding: var(--space-2) var(--space-4);
			border-bottom: var(--border-width) solid var(--row-divider);
			border-radius: 0;
		}
		li > :global(svg) {
			margin-top: 3px;
		}
		/* What Enter would open is marked only once something is asked. */
		li[aria-selected='true']:not(.typed) {
			box-shadow: none;
			background: none;
		}
		.none {
			padding: var(--space-4);
		}
		.keys {
			display: none;
		}
		.save {
			min-height: var(--touch-target);
			font-size: var(--text-md);
		}
		.commands {
			display: inline-grid;
			min-height: var(--touch-target);
			margin: 0;
			color: var(--accent-text);
			font-size: var(--text-md);
		}
	}
</style>
