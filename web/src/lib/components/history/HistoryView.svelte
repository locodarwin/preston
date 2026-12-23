<script lang="ts">
	// What is chosen in the history, in place of the text: an earlier version
	// of the scene beside the scene now, a draft to read, or what changed
	// between a draft and another, or the book now.
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ChevronUp from '@lucide/svelte/icons/chevron-up';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import X from '@lucide/svelte/icons/x';
	import type { Node as PNode } from '@tiptap/pm/model';
	import { tick, untrack } from 'svelte';
	import { sectionName } from '../../book/names';
	import { numbersOf } from '../../book/numbers';
	import type { Draft, DraftSection } from '../../drafts';
	import { cssVars, DEFAULTS } from '../../manuscript/appearance';
	import { engine } from '../../sync/engine.svelte';
	import Button from '../Button.svelte';
	import BookChanges from './BookChanges.svelte';
	import { compare, type Comparison, type Row } from './compare';
	import DraftReader from './DraftReader.svelte';
	import {
		failureOf,
		OFFLINE_DRAFT,
		type BookComparison,
		type BookHistory,
		type Failure,
		type Side
	} from './history.svelte';
	import { toasts } from '../../toasts.svelte';
	import { blocksOfText, bookSchema, LOSES_WORDS, readsWhole } from './read';
	import RestoreFoot from './RestoreFoot.svelte';
	import TextCompare from './TextCompare.svelte';
	import { moment } from './when';

	interface Props {
		history: BookHistory;
		phone?: boolean;
		onrestore: (draft: Draft) => void;
	}
	let { history, phone = false, onrestore }: Props = $props();

	const vars = Object.entries(cssVars(DEFAULTS))
		.map(([k, v]) => `${k}: ${v}`)
		.join('; ');

	const view = $derived(history.view);
	const language = $derived(
		engine.replica(history.ws)?.anyProject(history.projectId)?.language ?? 'en-US'
	);
	const schema = $derived(history.book?.state.schema ?? bookSchema());

	// What is read for it

	let failed = $state.raw<Failure | null>(null);
	let tries = $state(0);
	/** The open scene in the draft it is compared with, as Markdown. */
	let fromDraft = $state.raw<{ draft: string; section: string; text: string } | null>(null);
	let book = $state.raw<BookComparison | null>(null);
	/** Counts what is asked for: what comes for anything before the last is let go. */
	let asked = 0;

	const sceneOf = $derived(view?.kind === 'scene' ? view.draft : null);
	const beforeOf = $derived(view?.kind === 'changes' ? view.before : null);
	const afterOf = $derived<Side>(view?.kind === 'changes' ? view.after : null);

	$effect(() => {
		const [draft, section] = [sceneOf, history.sectionId];
		void tries;
		if (!draft || !section) return;
		failed = null;
		let gone = false;
		history.textOf(draft).then(
			(b) => {
				if (!gone) fromDraft = { draft, section, text: b.textOf(section) };
			},
			(err) => {
				if (!gone) failed = failureOf(err, OFFLINE_DRAFT);
			}
		);
		return () => (gone = true);
	});
	$effect(() => {
		const [before, after] = [beforeOf, afterOf];
		void tries;
		if (!before) return;
		// The same two again, after a restore: the old answer stays until the new one comes.
		if (untrack(() => book?.before.draftId !== before || book.after.draftId !== after)) book = null;
		failed = null;
		const mine = ++asked;
		const waiting = () => mine === asked;
		comparing = true;
		const again = !!untrack(() => book);
		const show = (c: BookComparison) => {
			if (waiting() && (c.total || !again)) book = c;
		};
		behind = false;
		untrack(() => history.compareBooks({ before, after }, show, waiting))
			.catch((err) => {
				if (waiting()) failed = failureOf(err, OFFLINE_DRAFT);
			})
			.finally(() => {
				if (!waiting()) return;
				comparing = false;
				if (behind) catchUp();
			});
		return () => {
			if (waiting()) asked++;
			comparing = false;
		};
	});
	// The book goes on changing: what is compared with now is compared again a
	// moment after it did. More changes don't put that off, and what changed while
	// a long comparison went on has another after it.
	const AGAIN = 3000;
	let comparing = false;
	let behind = false;
	let soon: ReturnType<typeof setTimeout> | undefined;
	function catchUp() {
		behind = true;
		soon ??= setTimeout(() => {
			soon = undefined;
			if (!comparing) tries++;
		}, AGAIN);
	}
	$effect(() => {
		if (!beforeOf || afterOf !== null) return;
		// As it is when this begins, and by what it is made of, whatever its length.
		let seen = untrack(madeOf);
		$effect(() => {
			const now = madeOf();
			if (now.length === seen.length && now.every((x, i) => x === seen[i])) return;
			seen = now;
			untrack(catchUp);
		});
		return () => {
			clearTimeout(soon);
			soon = undefined;
			behind = false;
		};
	});
	/** The rows the book is made of, each another one when it changes, and the marks of its texts. */
	function madeOf(): unknown[] {
		const replica = engine.replica(history.ws);
		const { projectId } = history;
		if (!replica) return [];
		const rows = replica
			.sections(projectId)
			.flatMap((s) => [replica.get('section', s.id), replica.sectionMark(s.id)]);
		// Its title page is compared too.
		return [replica.get('project', projectId), ...rows];
	}

	// The text of one scene beside another

	interface Pair {
		then: PNode[];
		now: PNode[];
		comparison: Comparison;
	}
	const markdown = $derived(
		view?.kind === 'version'
			? view.version.body
			: view?.kind === 'scene' &&
				  fromDraft?.draft === view.draft &&
				  fromDraft.section === history.sectionId
				? fromDraft.text
				: null
	);
	const then = $derived(markdown === null ? null : blocksOfText(markdown, schema));
	const open = $derived.by((): Pair | null => {
		if (!then || !history.now) return null;
		const now = history.nowBlocks();
		return { then, now, comparison: compare(then, now) };
	});
	// Only what is on the screen can be restored: until then the button is off.
	$effect(() => {
		const from = history;
		from.compared = open && (view?.kind === 'version' || view?.kind === 'scene') ? view : null;
		return () => (from.compared = null);
	});

	/** The section of a book comparison that is looked at by itself. */
	const change = $derived.by(() => {
		const id = view?.kind === 'changes' ? view.section : undefined;
		if (!id || !book) return null;
		return (
			book.changes.sections.find((c) => c.after?.id === id) ??
			book.changes.sections.find((c) => c.before?.id === id) ??
			null
		);
	});
	const one = $derived.by((): Pair | null => {
		if (!change || !book) return null;
		const was = change.before ? blocksOfText(book.before.textOf(change.before.id), schema) : [];
		const is = change.after ? blocksOfText(book.after.textOf(change.after.id), schema) : [];
		return { then: was, now: is, comparison: compare(was, is) };
	});
	const pair = $derived(view?.kind === 'changes' ? one : open);

	const nameIn = (s: DraftSection, all: DraftSection[]) =>
		sectionName(s, numbersOf(all).get(s.id), language);
	const changeName = $derived(
		change && book
			? change.after
				? nameIn(change.after, book.after.sections)
				: nameIn(change.before!, book.before.sections)
			: ''
	);
	const words = $derived(
		pair
			? { removed: pair.comparison.removed, added: pair.comparison.added }
			: view?.kind === 'changes' && !view.section
				? (book?.total ?? null)
				: null
	);
	const counting = $derived(view?.kind === 'changes' && !view.section && !!book && !book.total);
	const many = (n: number, what: string) =>
		`${n.toLocaleString('en-US')} ${n === 1 ? 'word' : 'words'} ${what}`;

	// Going back, and to other drafts

	const picked = $derived(history.drafts.find((d) => d.id === history.draft));
	const others = $derived(history.drafts.filter((d) => d.id !== history.draft));
	/** What the picked draft is compared with. */
	const other = $derived<Side>(
		view?.kind === 'changes' ? (view.before === history.draft ? view.after : view.before) : null
	);
	function compareWith(id: string) {
		if (!picked) return;
		const with_ = others.find((d) => d.id === id);
		if (!with_) history.view = { kind: 'changes', before: picked.id, after: null };
		else {
			const [a, b] =
				Date.parse(with_.madeAt) < Date.parse(picked.madeAt) ? [with_, picked] : [picked, with_];
			history.view = { kind: 'changes', before: a.id, after: b.id };
		}
	}
	const back = () => {
		if (view?.kind === 'changes' && view.section)
			history.view = { kind: 'changes', before: view.before, after: view.after };
		else history.view = null;
	};
	function keys(e: KeyboardEvent) {
		if (e.key !== 'Escape' || e.defaultPrevented) return;
		e.preventDefault();
		e.stopPropagation();
		back();
	}

	// Putting back

	/** Only the text as it is now is ever changed, and only by who may. */
	const mayRestore = $derived(
		history.mayWrite && !!history.book && (view?.kind !== 'changes' || view.after === null)
	);
	/** Finds the row again in the text as it is this moment. */
	const sameRow = (row: Row, was: PNode[]) => (rows: Row[], now: PNode[]) => {
		const text = (blocks: PNode[]) =>
			blocks
				.slice(...row.now)
				.map((b) => b.textContent)
				.join('\n');
		const wanted = text(was);
		const found = rows.filter(
			(r) =>
				r.kind === row.kind &&
				r.then[0] === row.then[0] &&
				r.then[1] === row.then[1] &&
				now
					.slice(...r.now)
					.map((b) => b.textContent)
					.join('\n') === wanted
		);
		// The same words may have been added twice: the one nearest to where it was.
		found.sort((a, b) => Math.abs(a.now[0] - row.now[0]) - Math.abs(b.now[0] - row.now[0]));
		return found.slice(0, 1);
	};
	async function restoreRow(row: Row): Promise<boolean> {
		const id = change?.after?.id ?? history.sectionId;
		if (!pair || !id) return false;
		const from = change?.before && book ? book.before.textOf(change.before.id) : markdown;
		if (from !== null && !readsWhole(from, pair.then)) {
			toasts.error(LOSES_WORDS);
			return false;
		}
		const said = row.kind === 'added' ? 'Removed the paragraph' : 'Restored the paragraph';
		const ofBook = view?.kind === 'changes';
		const done = await history.restoreRows(id, pair.then, sameRow(row, pair.now), said);
		if (done && ofBook) tries++;
		return done;
	}
	const wholeLabel = $derived.by(() => {
		if (!change?.before || !mayRestore || !picked) return null;
		// An editor changes words, and has no hand in which scenes there are.
		if (!change.after) return history.mayMake ? 'Restore' : null;
		return change.textChanged ? 'Restore' : null;
	});
	async function restoreWhole() {
		if (!change?.before || !picked) return;
		if (await history.restoreFromDraft(picked, change.before, changeName)) tries++;
	}

	// A phone gives it the whole screen, with the list out of reach behind it.
	let backButton = $state<HTMLButtonElement>();
	const kindOf = $derived(view?.kind === 'changes' ? !!view.section : view?.kind);
	$effect(() => {
		void kindOf;
		if (phone) untrack(() => void tick().then(() => backButton?.focus()));
	});

	let text = $state<TextCompare>();
	const nothing = $derived(!!pair && pair.comparison.rows.every((r) => r.kind === 'same'));
	const what = $derived.by(() => {
		switch (view?.kind) {
			case 'version':
				return { name: history.sectionName, at: `${moment(view.version.at)} compared with now` };
			case 'scene':
				return {
					name: history.sectionName,
					at: `${history.nameOf(view.draft)} compared with now`
				};
			case 'read':
				return { name: history.nameOf(view.draft), at: history.momentOf(view.draft) };
			case 'changes':
				return view.section
					? {
							name: changeName,
							at: `${history.nameOf(view.before)} compared with ${history.nameOf(view.after)}`
						}
					: { name: picked?.name ?? '', at: picked ? moment(picked.madeAt) : '' };
		}
		return { name: '', at: '' };
	});
</script>

{#if view}
	<!-- Escape goes back a step, from anything in it. -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<section
		class="view hist-colors"
		aria-label={view.kind === 'read' ? `${what.name}, to read` : `Changes in ${what.name}`}
		style={vars}
		onkeydown={keys}
	>
		<header>
			{#if phone || (view.kind === 'changes' && view.section)}
				<button
					type="button"
					class="icon"
					bind:this={backButton}
					aria-label={view.kind === 'changes' && view.section ? 'All changes' : 'Back to history'}
					title={view.kind === 'changes' && view.section ? 'All changes' : 'Back to history'}
					onclick={back}><ArrowLeft size={18} /></button
				>
			{/if}
			<h2><b>{what.name}</b> <span class="at">{what.at}</span></h2>
			<div class="counts" role="status">
				{#if counting}
					<span class="at">Counting…</span>
				{:else if words}
					<span class="count removed">{many(words.removed, 'removed')}</span>
					<span class="count added">{many(words.added, 'added')}</span>
				{/if}
			</div>
			{#if pair && !nothing}
				<div class="steps">
					<button
						type="button"
						class="icon"
						aria-label="Previous change"
						title="Previous change"
						onclick={() => text?.step(-1)}><ChevronUp size={18} /></button
					>
					<button
						type="button"
						class="icon"
						aria-label="Next change"
						title="Next change"
						onclick={() => text?.step(1)}><ChevronDown size={18} /></button
					>
				</div>
			{/if}
			{#if wholeLabel}
				<Button size="sm" disabled={history.busy} onclick={() => void restoreWhole()}
					><RotateCcw size={14} />{wholeLabel}</Button
				>
			{/if}
			{#if !phone}
				<button
					type="button"
					class="icon"
					aria-label="Back to the text"
					title="Back to the text"
					onclick={() => (history.view = null)}><X size={18} /></button
				>
			{/if}
		</header>
		{#if picked && (view.kind === 'read' || (view.kind === 'changes' && !view.section))}
			<div class="bar">
				<div class="switch" role="group" aria-label="Show">
					<button
						type="button"
						aria-pressed={view.kind === 'changes'}
						onclick={() => view.kind === 'read' && compareWith('')}>Changes</button
					>
					<button
						type="button"
						aria-pressed={view.kind === 'read'}
						onclick={() => (history.view = { kind: 'read', draft: picked.id })}>Read</button
					>
				</div>
				{#if view.kind === 'changes'}
					<label>
						<span>Compare with</span>
						<select value={other ?? ''} onchange={(e) => compareWith(e.currentTarget.value)}>
							<option value="">The book now</option>
							{#each others as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
						</select>
					</label>
				{/if}
			</div>
		{/if}

		<!-- It scrolls, so the keyboard has to be able to get to it. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="scroll" tabindex="0" role="group" aria-label="Text">
			{#if failed}
				<div class="hint" role="alert">
					<p>{failed.message}</p>
					<Button size="sm" onclick={() => tries++}>Try again</Button>
				</div>
			{:else if view.kind === 'read'}
				<DraftReader {history} draft={view.draft} {language} />
			{:else if view.kind === 'changes' && !view.section}
				{#if book}
					<BookChanges
						comparison={book}
						{language}
						onopen={(id) => (history.view = { ...view, section: id })}
					/>
				{:else}
					<p class="hint" role="status">Comparing…</p>
				{/if}
			{:else if pair}
				{#if nothing}
					<p class="hint note">
						{#if view.kind !== 'changes'}This is how the {history.kindName} reads now.
						{:else if change?.moved || change?.renamed || change?.detailsChanged}Its text is the
							same.
						{:else}Nothing changed here.{/if}
					</p>
				{/if}
				<TextCompare
					bind:this={text}
					then={pair.then}
					now={pair.now}
					comparison={pair.comparison}
					onrestore={mayRestore && (view.kind !== 'changes' || (change?.before && change.after))
						? restoreRow
						: undefined}
				/>
			{:else if view.kind === 'changes' && book && view.section && !change}
				<p class="hint note">This section isn't in either of them.</p>
			{:else}
				<p class="hint" role="status">Loading…</p>
			{/if}
		</div>
		{#if phone}<RestoreFoot {history} {onrestore} />{/if}
	</section>
{/if}

<style>
	.view {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
		background: var(--surface-0);
	}
	header {
		display: flex;
		flex: none;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1) var(--space-2);
		min-height: 54px;
		padding: var(--space-2) var(--space-3) var(--space-2) var(--space-5);
		border-bottom: var(--border-width) solid var(--border);
	}
	h2 {
		flex: 1 1 200px;
		min-width: 0;
		font-size: var(--text-sm);
		font-weight: 400;
		overflow-wrap: anywhere;
	}
	b {
		font-weight: 600;
	}
	.at {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	h2 .at {
		display: inline-block;
		text-wrap: balance;
	}
	.counts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.count {
		padding: 3px var(--space-2);
		border-radius: var(--radius-full);
		font-size: var(--text-xs);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.removed {
		background: var(--hist-removed-bg);
		color: var(--hist-removed);
	}
	.added {
		background: var(--hist-added-bg);
		color: var(--hist-added);
	}
	.steps {
		display: flex;
	}
	.icon {
		display: grid;
		flex: none;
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
	.bar {
		display: flex;
		flex: none;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2) var(--space-4);
		padding: var(--space-2) var(--space-5);
		border-bottom: var(--border-width) solid var(--border);
	}
	.switch {
		display: flex;
		padding: 2px;
		border-radius: var(--radius-md);
		background: var(--surface-2);
	}
	.switch button {
		min-height: max(var(--tap-min), 26px);
		padding: 0 var(--space-3);
		border: none;
		border-radius: calc(var(--radius-md) - 2px);
		background: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.switch button[aria-pressed='true'] {
		background: var(--surface-0);
		color: var(--text-primary);
		font-weight: 550;
		box-shadow: var(--shadow-sm);
	}
	label {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	label span {
		flex: none;
	}
	select {
		min-width: 0;
		max-width: 260px;
		min-height: max(var(--tap-min), 30px);
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	.scroll {
		position: relative;
		flex: 1;
		min-height: 0;
		padding: var(--space-6) var(--space-5) 20vh;
		overflow-y: auto;
	}
	.scroll:focus-visible {
		outline: 2px solid var(--focus-ring-color);
		outline-offset: -2px;
		box-shadow: none;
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
	.note {
		margin-bottom: var(--space-5);
	}
	@media (max-width: 720px) {
		header {
			padding: var(--space-1) var(--space-3) var(--space-2);
		}
		h2 {
			flex-basis: 60%;
		}
		h2 b,
		h2 .at {
			display: block;
		}
		.bar {
			padding: var(--space-2) var(--space-3);
		}
		.scroll {
			padding: var(--space-4) var(--space-4) var(--space-6);
		}
		.counts {
			order: 5;
			flex: 1;
		}
		.steps {
			order: 6;
		}
	}
</style>
