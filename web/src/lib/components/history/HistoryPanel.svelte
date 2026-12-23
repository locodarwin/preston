<script lang="ts">
	// Beside the text: the open scene's earlier versions with the drafts that
	// have it among them, and the drafts of the book. What is chosen here
	// shows in place of the text (HistoryView.svelte).
	import CloudUpload from '@lucide/svelte/icons/cloud-upload';
	import Lock from '@lucide/svelte/icons/lock';
	import Plus from '@lucide/svelte/icons/plus';
	import X from '@lucide/svelte/icons/x';
	import { tick, untrack } from 'svelte';
	import { countWords, wordsLabel } from '../../book/words';
	import { menu } from '../../contextMenu.svelte';
	import { retryDraft, type Draft } from '../../drafts';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import MoreButton from '../MoreButton.svelte';
	import { childrenOf, compare } from './compare';
	import { draftMenu } from './draftMenu';
	import { failureOf, type BookHistory, type Version } from './history.svelte';
	import { blocksOfText } from './read';
	import RestoreFoot from './RestoreFoot.svelte';
	import { day, moment } from './when';

	interface Props {
		history: BookHistory;
		onclose: () => void;
		/** Asks before a book is restored, or a draft that was never sent is thrown away. */
		onrestore: (draft: Draft) => void;
		ondiscard: (draft: Draft) => void;
	}
	let { history, onclose, onrestore, ondiscard }: Props = $props();
	const uid = $props.id();
	let root = $state<HTMLElement>();

	/** Older versions wait to be asked for: a long history is hundreds of them. */
	const PAGE = 60;
	let shown = $state(PAGE);
	$effect(() => {
		void history.sectionId;
		shown = PAGE;
	});

	const { ws, projectId } = untrack(() => history);
	const name = $derived(history.sectionName);
	const kind = $derived(history.kindName);

	interface Item {
		id: string;
		at: string;
		title: string;
		sub: string;
		draft?: Draft;
		version?: Version;
	}
	const who = (v: Version) => (v.actorId ? v.actorName || 'Someone' : 'Before its history began');
	/** The newest version, when the scene still reads as it does. */
	const newestIsNow = $derived.by(() => {
		const newest = history.versions?.[0];
		const { now } = history;
		if (!newest || !now) return false;
		return compare(blocksOfText(newest.body, now.type.schema), childrenOf(now)).rows.every(
			(r) => r.kind === 'same'
		);
	});
	const older = $derived.by((): Item[] => {
		const versions = (history.versions ?? []).slice(newestIsNow ? 1 : 0);
		const all: Item[] = versions.map((v) => ({
			id: v.id,
			at: v.at,
			title: moment(v.at),
			sub: '',
			version: v
		}));
		for (const d of history.drafts) {
			const s = history.sceneIn(d.id);
			if (s === null) continue;
			all.push({
				id: d.id,
				at: d.madeAt,
				title: d.name,
				sub: [day(d.madeAt), s && wordsLabel(s.words)].filter(Boolean).join(' · '),
				draft: d
			});
		}
		return all.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
	});
	/** Counting a version reads it, so only those that show are counted. */
	const items = $derived(
		older
			.slice(0, shown)
			.map((i) =>
				i.version
					? { ...i, sub: `${who(i.version)} · ${wordsLabel(countWords(i.version.body))}` }
					: i
			)
	);
	const nowSub = $derived.by(() => {
		const last = history.versions?.[0];
		return [last && who(last), history.now && wordsLabel(history.nowWords())]
			.filter(Boolean)
			.join(' · ');
	});

	const chosen = $derived(history.view?.kind === 'version' || history.view?.kind === 'scene');
	const isShown = (i: Item) =>
		i.version
			? history.view?.kind === 'version' && history.view.version.id === i.id
			: history.view?.kind === 'scene' && history.view.draft === i.id;
	function choose(i: Item | null) {
		last = i?.id ?? '';
		history.view = !i
			? null
			: i.version
				? { kind: 'version', version: i.version }
				: { kind: 'scene', draft: i.id };
	}

	// The drafts of the book

	const drafts = $derived(history.drafts);
	$effect(() => {
		if (history.tab !== 'drafts') return;
		const list = drafts;
		untrack(() => void history.countSince(list));
	});
	function pick(d: Draft) {
		last = d.id;
		history.draft = d.id;
		history.view = { kind: 'changes', before: d.id, after: null };
	}
	const menuOf = (d: Draft) => () =>
		draftMenu(history, d, { restore: () => onrestore(d), discard: () => ondiscard(d) });
	const signed = (n: number, sign: string) => `${sign}${n.toLocaleString('en-US')}`;

	async function again(d: Draft) {
		try {
			await retryDraft(ws, d.id);
		} catch (err) {
			toasts.error(failureOf(err, "The draft can't be sent while you're offline.").message);
		}
	}

	// Keys: one stop for the list, whose rows the arrows walk.

	/** The row that was chosen last, to come back to. */
	let last = '';
	export async function focus() {
		await tick();
		const at =
			root?.querySelector<HTMLElement>(`[data-row="${CSS.escape(last)}"]`) ??
			root?.querySelector<HTMLElement>('[data-row][aria-current="true"]') ??
			root?.querySelector<HTMLElement>('[data-row]') ??
			root?.querySelector<HTMLElement>('button');
		at?.focus();
	}
	// What was read is put away: back to the list, unless the focus is somewhere else.
	$effect(() => {
		if (history.view) return;
		void tick().then(() => {
			if (!history.view && last && document.activeElement === document.body) void focus();
		});
	});
	function keys(e: KeyboardEvent) {
		if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			if (history.view) history.view = null;
			else onclose();
			return;
		}
		const target = e.target as HTMLElement;
		if (target.getAttribute('role') === 'tab' && /^Arrow(Left|Right)$/.test(e.key)) {
			e.preventDefault();
			show(history.tab === 'scene' ? 'drafts' : 'scene');
			void tick().then(() =>
				root?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
			);
			return;
		}
		if (!target.matches('[data-row]')) return;
		const rows = [...(root?.querySelectorAll<HTMLElement>('[data-row]') ?? [])];
		const at = rows.indexOf(target);
		const to =
			e.key === 'ArrowDown'
				? at + 1
				: e.key === 'ArrowUp'
					? at - 1
					: e.key === 'Home'
						? 0
						: e.key === 'End'
							? rows.length - 1
							: -1;
		if (to < 0 && e.key !== 'ArrowUp') return;
		e.preventDefault();
		rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus();
	}
	function show(tab: 'scene' | 'drafts') {
		if (tab === history.tab) return;
		last = '';
		history.tab = tab;
		history.view = null;
		history.draft = null;
	}
</script>

{#snippet lock()}
	<span class="chip"><Lock size={12} aria-hidden="true" />Draft</span>
{/snippet}

<!-- Escape and the arrows, from anything in it. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside class="panel" aria-label="History" bind:this={root} onkeydown={keys}>
	<header>
		<h2>History</h2>
		<button type="button" class="icon" aria-label="Close history" title="Close" onclick={onclose}
			><X size={18} /></button
		>
	</header>
	<div class="tabs" role="tablist" aria-label="What to show">
		{#each [['scene', `This ${kind}`], ['drafts', 'Drafts']] as const as [id, words] (id)}
			<button
				type="button"
				role="tab"
				id="{uid}-{id}"
				aria-selected={history.tab === id}
				aria-controls="{uid}-list"
				tabindex={history.tab === id ? 0 : -1}
				onclick={() => show(id)}>{words}</button
			>
		{/each}
	</div>

	<div class="scroll" id="{uid}-list" role="tabpanel" aria-labelledby="{uid}-{history.tab}">
		{#if history.tab === 'scene'}
			<ul aria-label="Versions of {name}">
				<li>
					<button
						type="button"
						class="row"
						data-row
						tabindex={chosen ? -1 : 0}
						aria-current={chosen ? undefined : 'true'}
						onclick={() => choose(null)}
					>
						<span class="title">Now</span>
						<span class="sub">{nowSub}</span>
					</button>
				</li>
				{#each items as i (i.id)}
					<li>
						<button
							type="button"
							class="row"
							data-row={i.id}
							tabindex={isShown(i) ? 0 : -1}
							aria-current={isShown(i) ? 'true' : undefined}
							onclick={() => choose(i)}
						>
							<span class="title">{i.title}</span>
							{#if i.draft}{@render lock()}{/if}
							<span class="sub">{i.sub}</span>
						</button>
					</li>
				{/each}
			</ul>
			{#if older.length > shown}
				<p class="more">
					<Button size="sm" variant="ghost" onclick={() => (shown += PAGE)}>Show older</Button>
				</p>
			{/if}
			{#if history.failed}
				<div class="hint" role="alert">
					<p>{history.failed.message}</p>
					{#if history.failed.offline}
						<p>They show again when you're back online.</p>
					{/if}
					<Button size="sm" onclick={() => history.retry()}>Try again</Button>
				</div>
			{:else if !history.versions}
				<p class="hint" role="status">Loading…</p>
			{:else if !older.length}
				<p class="hint">Earlier versions of this {kind} show here as you write.</p>
			{/if}
		{:else}
			{#if history.mayMake && history.mayWrite}
				<p class="make">
					<Button onclick={() => ui.saveDraft(projectId)}><Plus size={16} />Save draft</Button>
				</p>
			{/if}
			{#if drafts.length}
				<ul aria-label="Drafts">
					{#each drafts as d, i (d.id)}
						{@const since = history.since.get(d.id)}
						<li class="draft" use:menu={menuOf(d)}>
							<button
								type="button"
								class="row"
								data-row={d.id}
								tabindex={(history.draft ? history.draft === d.id : i === 0) ? 0 : -1}
								aria-current={history.draft === d.id ? 'true' : undefined}
								onclick={() => pick(d)}
							>
								<span class="title">{d.name}</span>
								{@render lock()}
								<span class="sub">{day(d.madeAt)} · {wordsLabel(d.words)}</span>
								{#if since}
									<span class="sub">
										{#if since.added || since.removed}
											<span class="visually-hidden"
												>{since.added.toLocaleString('en-US')} added and {since.removed.toLocaleString(
													'en-US'
												)} cut since {drafts[i + 1]?.name}</span
											><span aria-hidden="true"
												>{#if since.added}<span class="plus">{signed(since.added, '+')}</span>{/if}
												{#if since.removed}<span class="minus">{signed(since.removed, '−')}</span
													>{/if}
												since {drafts[i + 1]?.name}</span
											>
										{:else}No words changed since {drafts[i + 1]?.name}{/if}
									</span>
								{/if}
								{#if d.note}<span class="sub note">{d.note}</span>{/if}
							</button>
							<MoreButton class="dots" label="More for {d.name}" menu={menuOf(d)} />
							{#if d.state === 'waiting'}
								<p class="state">
									<CloudUpload size={14} aria-hidden="true" />Saved on this device. {d.oldServer
										? 'It is sent once the server has been updated.'
										: "It is sent when you're online."}
								</p>
							{:else if d.state === 'refused'}
								<div class="state problem" role="alert">
									<p>{d.problem}</p>
									<Button size="sm" onclick={() => void again(d)}>Try again</Button>
									<Button size="sm" variant="danger" onclick={() => ondiscard(d)}>Discard</Button>
								</div>
							{/if}
						</li>
					{/each}
				</ul>
			{:else}
				<p class="hint">
					A draft keeps the whole book as it is, under a name. You can read it, compare it with the
					book later on, and go back to it.
				</p>
			{/if}
		{/if}
	</div>

	<RestoreFoot {history} {onrestore} />
</aside>

<style>
	.panel {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
	}
	header {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: space-between;
		padding: var(--space-3) var(--space-3) var(--space-2) var(--space-4);
	}
	h2 {
		font-size: var(--text-md);
	}
	.icon {
		display: grid;
		place-items: center;
		width: max(var(--tap-min), 32px);
		height: max(var(--tap-min), 32px);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.icon:hover {
		background: var(--button-ghost-hover);
	}
	.tabs {
		display: flex;
		flex: none;
		gap: var(--space-1);
		padding: 0 var(--space-3) var(--space-2);
	}
	.tabs button {
		min-height: max(var(--tap-min), 28px);
		padding: 0 var(--space-3);
		border: none;
		border-radius: var(--radius-full);
		background: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 550;
		cursor: pointer;
	}
	.tabs button:hover {
		background: var(--button-ghost-hover);
	}
	.tabs button[aria-selected='true'] {
		background: var(--accent-soft);
		color: var(--accent-text);
	}
	.scroll {
		flex: 1;
		min-height: 0;
		padding: 0 var(--space-3) var(--space-3);
		overflow-y: auto;
	}
	ul {
		display: grid;
		gap: 2px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 2px var(--space-2);
		width: 100%;
		min-height: max(var(--tap-min), 40px);
		padding: var(--space-2) var(--space-3);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-primary);
		text-align: left;
		cursor: pointer;
	}
	.row:hover {
		background: var(--surface-2);
	}
	.row[aria-current='true'] {
		background: var(--accent-soft);
	}
	.title {
		font-size: var(--text-sm);
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.sub {
		grid-column: 1 / -1;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
	}
	.sub:empty {
		display: none;
	}
	.plus {
		color: var(--accent-text);
		font-weight: 600;
	}
	.minus {
		/* As text.css has it for words removed: --danger is too light on a chosen row. */
		color: color-mix(in oklab, var(--palette-red) 50%, var(--text-primary));
		font-weight: 600;
	}
	.note {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow-wrap: anywhere;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px var(--space-2);
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 550;
	}
	.row[aria-current='true'] .chip,
	.row:hover .chip {
		background: var(--surface-0);
	}
	/* Its menu stands beside the row, which it is not a part of. */
	.draft {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: start;
	}
	.draft :global(.dots) {
		display: grid;
		place-items: center;
		width: max(var(--tap-min), 28px);
		height: max(var(--tap-min), 36px);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.draft :global(.dots:hover) {
		background: var(--button-ghost-hover);
	}
	.state {
		display: flex;
		flex-wrap: wrap;
		grid-column: 1 / -1;
		align-items: center;
		gap: var(--space-1) var(--space-2);
		margin: 0;
		padding: 0 var(--space-3) var(--space-2);
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	p.state {
		flex-wrap: nowrap;
		align-items: flex-start;
	}
	.state :global(svg) {
		flex: none;
	}
	.problem p {
		flex-basis: 100%;
		margin: 0;
		color: var(--danger);
	}
	.hint {
		padding: var(--space-2) var(--space-3);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.hint p {
		margin: 0 0 var(--space-2);
	}
	.make,
	.more {
		margin: 0;
		padding: 0 0 var(--space-2);
	}
	.make :global(.button) {
		width: 100%;
		justify-content: center;
	}
	@media (max-width: 720px) {
		.title {
			font-size: var(--text-md);
		}
		.sub {
			font-size: var(--text-sm);
		}
	}
</style>
