<script module lang="ts">
	import { SvelteSet } from 'svelte/reactivity';

	// Notes opened to show what is under them, remembered on this device and
	// the same in every tree on the screen. The rest are folded: there may be
	// hundreds.
	const OPEN = 'preston.notes.open';
	const open = new SvelteSet<string>(read());
	function read(): string[] {
		try {
			const v = JSON.parse(localStorage.getItem(OPEN) ?? '[]');
			return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
		} catch {
			return [];
		}
	}
	/** Opens notes in the tree, or folds them. */
	export function unfold(ids: string[], on = true) {
		if (ids.every((id) => open.has(id) === on)) return;
		for (const id of ids)
			if (on) open.add(id);
			else open.delete(id);
		try {
			localStorage.setItem(OPEN, JSON.stringify([...open].slice(-500)));
		} catch {
			// Kept for this visit only.
		}
	}
</script>

<script lang="ts">
	// A subnotebook's notes as a tree. One Tab stop; the arrows walk it and fold and
	// unfold notes; Alt and the arrows move a note; a note drags before, after
	// or into another, or to a place in the left pane. A locked note, or one with a locked note under it, stays
	// where it is. Only the rows in view are drawn, so two
	// thousand notes open as quickly as twenty.
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import FileText from '@lucide/svelte/icons/file-text';
	import Lock from '@lucide/svelte/icons/lock';
	import Pin from '@lucide/svelte/icons/pin';
	import { tick, untrack } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { menu, type MenuSource } from '../../contextMenu.svelte';
	import type { CommandId } from '../../keys/commands';
	import { keymap } from '../../keys/keymap.svelte';
	import { lockReason } from '../../noteLock';
	import { keysBeside, SORTED_MESSAGE } from '../../noteOrder';
	import { noteTitle } from '../../notes';
	import type { Note } from '../../sync/entities';
	import { moveNote } from '../../sync/notes';
	import { bySortKey } from '../../sync/sortkey';
	import { toasts } from '../../toasts.svelte';
	import NameIcon from '../NameIcon.svelte';
	import { carrying, type Load } from './carrying.svelte';
	import { childrenOf, treeItems } from './noteList';
	import type { Pick } from './picking.svelte';

	interface Props {
		ws: string;
		/** The subnotebook's live notes, in the order they are shown. */
		notes: Note[];
		/** The note shown, if it is one of these. */
		current: string | null;
		onopen: (noteId: string) => void;
		/** What the tree is called, for screen readers. */
		label: string;
		/** The color of each template, by its ID, for its notes' icons. */
		colors: Map<string, string>;
		/** A note's right-click menu. */
		menuOf?: (noteId: string) => MenuSource;
		/** A command of the list's on a note, that is not walking or moving in the tree. */
		oncommand?: (command: CommandId, noteId: string) => void;
		/** For somebody who only reads: notes stay where they are. */
		fixed?: boolean;
		/** For a finger: it scrolls the list rather than dragging notes, and rows are larger. */
		touch?: boolean;
		/** Picking several of them. */
		pick?: Pick | null;
		/** What dragging a note takes to a place in the left pane. */
		carry?: (noteId: string) => Load | null;
		/** Whether their order is the one they were put in. Another decides it by itself. */
		byHand?: boolean;
	}

	let {
		ws,
		notes,
		current,
		onopen,
		label,
		colors,
		menuOf,
		oncommand,
		fixed = false,
		touch = false,
		pick = null,
		carry,
		byHand = true
	}: Props = $props();

	const byId = $derived(new Map(notes.map((p) => [p.id, p])));
	const children = $derived(childrenOf(notes));
	const items = $derived(treeItems(notes, (id) => open.has(id)));
	const indexOf = $derived(new Map(items.map((item, i) => [item.note.id, i])));

	let root = $state<HTMLElement>();
	let focused = $state<string | null>(null);
	/** The one row that Tab stops at. */
	const active = $derived(
		focused && indexOf.has(focused)
			? focused
			: current && indexOf.has(current)
				? current
				: (items[0]?.note.id ?? null)
	);

	// The rows in view, some to each side of them, and the one Tab stops at.
	let row = $state(28);
	let view = $state({ from: 0, to: 60 });
	const SPARE = 10;
	const drawn = $derived.by(() => {
		const from = Math.max(0, Math.min(view.from, items.length - 1) - SPARE);
		const out = items.slice(from, view.to + SPARE).map((item, i) => ({ item, at: from + i }));
		const stop = active === null ? undefined : indexOf.get(active);
		if (stop !== undefined && stop < from) out.unshift({ item: items[stop], at: stop });
		else if (stop !== undefined && stop >= from + out.length)
			out.push({ item: items[stop], at: stop });
		return out;
	});

	/** What scrolls the tree: the nearest thing around it that does. */
	function scrollerOf(el: HTMLElement): HTMLElement {
		for (let at = el.parentElement; at; at = at.parentElement)
			if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
		return document.documentElement;
	}
	$effect(() => {
		const el = root;
		if (!el) return;
		const scroller = scrollerOf(el);
		const look = () => {
			const line = el.querySelector<HTMLElement>('.item');
			if (line?.offsetHeight) row = line.offsetHeight;
			const top = scroller.getBoundingClientRect().top - el.getBoundingClientRect().top;
			const from = Math.max(0, Math.floor(top / row));
			const to = Math.max(0, Math.ceil((top + scroller.clientHeight) / row));
			if (from !== view.from || to !== view.to) view = { from, to };
		};
		untrack(look);
		const sized = new ResizeObserver(look);
		sized.observe(scroller);
		sized.observe(el);
		scroller.addEventListener('scroll', look, { passive: true });
		return () => {
			sized.disconnect();
			scroller.removeEventListener('scroll', look);
		};
	});
	/** Scrolls a row into view, drawn or not. */
	function reveal(id: string) {
		const at = indexOf.get(id);
		if (at === undefined || !root) return;
		const scroller = scrollerOf(root);
		const box = scroller.getBoundingClientRect();
		const top = root.getBoundingClientRect().top + at * row;
		// Clear of the heading that stays at the top.
		if (top < box.top + 40) scroller.scrollTop += top - box.top - 40;
		else if (top + row > box.bottom) scroller.scrollTop += top + row - box.bottom + 8;
	}
	// The note shown is in the tree: what is above it opens, and it scrolls there.
	let shownId: string | null = null;
	$effect(() => {
		const id = current;
		if (id === shownId || !id || !byId.has(id)) return;
		shownId = id;
		untrack(() => {
			const up: string[] = [];
			for (
				let p = byId.get(byId.get(id)?.parentId ?? '');
				p && !up.includes(p.id);
				p = byId.get(p.parentId ?? '')
			)
				up.push(p.id);
			unfold(up);
			void tick().then(() => reveal(id));
		});
	});

	async function focusItem(id: string) {
		focused = id;
		reveal(id);
		await tick();
		root?.querySelector<HTMLElement>(`[data-note-row="${CSS.escape(id)}"]`)?.focus();
	}

	const siblingsOf = (note: Note) =>
		children.get(note.parentId !== null && byId.has(note.parentId) ? note.parentId : null) ?? [];

	/** Moves a note among its siblings, under the note above, or out a level. */
	async function move(id: string, how: 'up' | 'down' | 'in' | 'out') {
		if (fixed) return;
		const why = lockReason(notes, id, 'move');
		if (why) return void toasts.show(why);
		const note = byId.get(id);
		if (!note) return;
		const sibs = siblingsOf(note);
		const i = sibs.findIndex((p) => p.id === id);
		const name = noteTitle(note);
		if (how === 'up' || how === 'down') {
			if (!byHand) return void toasts.show(SORTED_MESSAGE);
			const to = how === 'up' ? i - 1 : i + 1;
			// Pinned notes stay above the rest.
			if (!sibs[to] || !sibs[to].pinnedAt !== !note.pinnedAt) return;
			await moveNote(ws, id, {
				parentId: note.parentId,
				...keysBeside(sibs, note, sibs[to], how === 'up' ? 'before' : 'after')
			});
			announce(`Moved ${name} to ${to + 1} of ${sibs.length}`);
		} else if (how === 'in') {
			const over = sibs[i - 1];
			if (!over) return announce(`${name} has no note above it to go under.`);
			await into(note, over);
		} else {
			const parent = byId.get(note.parentId ?? '');
			if (!parent) return announce(`${name} is already at the top level.`);
			await moveNote(ws, id, {
				parentId: parent.parentId,
				...keysBeside(siblingsOf(parent), note, parent, 'after')
			});
			announce(`Moved ${name} out, after ${noteTitle(parent)}`);
		}
		await focusItem(id);
	}
	/** Puts a note last under another. */
	async function into(note: Note, over: Note) {
		const kids = (children.get(over.id) ?? []).filter((p) => p.id !== note.id).sort(bySortKey);
		unfold([over.id]);
		await moveNote(ws, note.id, {
			parentId: over.id,
			before: kids.at(-1)?.sortKey ?? null,
			after: null
		});
		announce(`Moved ${noteTitle(note)} under ${noteTitle(over)}`);
	}

	const MOVES: Partial<Record<CommandId, 'up' | 'down' | 'in' | 'out'>> = {
		'note.move-up': 'up',
		'note.move-down': 'down',
		'note.move-in': 'in',
		'note.move-out': 'out'
	};

	function onkeydown(e: KeyboardEvent) {
		const id = (e.target as HTMLElement).closest<HTMLElement>('[data-note-row]')?.dataset.noteRow;
		const at = id === undefined ? undefined : indexOf.get(id);
		if (id === undefined || at === undefined) return;
		const item = items[at];
		const go = (i: number) => {
			e.preventDefault();
			const next = items[Math.max(0, Math.min(items.length - 1, i))];
			if (next) void focusItem(next.note.id);
		};
		if (!e.ctrlKey && !e.metaKey && !e.altKey) {
			const screen = Math.max(1, view.to - view.from - 2);
			switch (e.key) {
				case 'PageDown':
					return go(at + screen);
				case 'PageUp':
					return go(at - screen);
				case 'Home':
					return go(0);
				case 'End':
					return go(items.length - 1);
				case ' ':
					// Where nothing can be picked, as Enter.
					if (pick) break;
					e.preventDefault();
					return onopen(id);
			}
		}
		const command = keymap.match('note', e);
		// Escape is the whole list's (Notes.svelte).
		if (!command || command === 'note.pick-none') return;
		if (!pick && command.startsWith('note.pick')) return;
		e.preventDefault();
		if (MOVES[command]) return void move(id, MOVES[command]);
		switch (command) {
			case 'note.next':
				return go(at + 1);
			case 'note.prev':
				return go(at - 1);
			case 'note.pick-all':
				return pick?.all();
			case 'note.pick-next':
			case 'note.pick-prev': {
				const to = items[at + (command === 'note.pick-next' ? 1 : -1)];
				if (!pick || !to) return;
				if (!pick.has(id)) pick.set(id, true, rows());
				pick.set(to.note.id, true, rows());
				return void focusItem(to.note.id);
			}
			case 'note.fold':
				if (e.key === 'ArrowRight') {
					if (item.kids && !open.has(id)) unfold([id]);
					else if (item.kids) go(at + 1);
				} else if (item.kids && open.has(id)) unfold([id], false);
				else if (item.parent) void focusItem(item.parent);
				return;
			default:
				oncommand?.(command, id);
		}
	}

	const rows = () => items.map((item) => item.note.id);
	/** Picks from a click on a row or its box, and leaves the keyboard on the row. */
	function choose(id: string, on: boolean, range: boolean) {
		pick?.set(id, on, rows(), range);
		void focusItem(id);
	}
	function click(e: MouseEvent, id: string) {
		if (drag.is === 'let go') drag = { is: 'none' };
		else if (pick && (e.shiftKey || pick.byRow))
			choose(id, e.shiftKey || !pick.has(id), e.shiftKey);
		else onopen(id);
	}

	// Dragging a note: before, after or into another, by where it is dropped.
	type Drop = { id: string; where: 'before' | 'after' | 'into' };
	type Drag =
		| { is: 'none' }
		/** Held down, and not moved far enough to be a drag. */
		| { is: 'pressed'; id: string; x: number; y: number }
		| { is: 'dragging'; id: string; drop: Drop | null }
		/** The click that follows one does not also open the note it ends over. */
		| { is: 'let go' };
	let drag = $state.raw<Drag>({ is: 'none' });
	const drop = $derived(drag.is === 'dragging' ? drag.drop : null);

	/** Whether a note is the one dragged or below it, where it cannot go. */
	function within(id: string, of: string): boolean {
		let left = 64;
		for (let p = byId.get(id); p && left--; p = byId.get(p.parentId ?? ''))
			if (p.id === of) return true;
		return false;
	}

	function down(e: PointerEvent, id: string) {
		if (fixed || e.button !== 0 || (touch && e.pointerType !== 'mouse')) return;
		drag = { is: 'pressed', id, x: e.clientX, y: e.clientY };
		// From the start: a quick move is on another row, or out of the list, by the time it
		// is first heard.
		(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
	}
	function moveDrag(e: PointerEvent) {
		if (drag.is === 'pressed') {
			if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
			const { id } = drag;
			drag = { is: 'dragging', id, drop: null };
			const load = carry?.(id);
			if (load) carrying.lift(load);
			// What is dragged stays drawn, however far the list scrolls.
			focused = id;
		}
		if (drag.is === 'dragging') drag = { ...drag, drop: dropAt(e, drag.id) };
	}
	/** Where in the list the note dragged would go, or null for nowhere in it. */
	function dropAt(e: PointerEvent, dragged: string): Drop | null {
		// Escape let go of it.
		if (carry && !carrying.load) return null;
		if (carrying.moved(e.clientX, e.clientY)) return null;
		const target = document
			.elementsFromPoint(e.clientX, e.clientY)
			.map((el) => (el as HTMLElement).closest?.<HTMLElement>('[data-note-row]'))
			.find((el) => el && root?.contains(el));
		const id = target?.dataset.noteRow;
		if (!target || !id || within(id, dragged)) return null;
		const r = target.getBoundingClientRect();
		const y = (e.clientY - r.top) / r.height;
		return { id, where: y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'into' };
	}
	async function up() {
		const d = drag;
		if (d.is === 'pressed') drag = { is: 'none' };
		if (d.is !== 'dragging') return;
		const isLetGo = !!carry && !carrying.load;
		const target = isLetGo || carrying.drop() ? null : d.drop;
		drag = { is: 'let go' };
		if (!target) return;
		const note = byId.get(d.id);
		const onto = byId.get(target.id);
		if (!note || !onto) return;
		const why = lockReason(notes, d.id, 'move');
		if (why) return void toasts.show(why);
		if (target.where === 'into') return into(note, onto);
		if (!byHand && note.parentId === onto.parentId) return void toasts.show(SORTED_MESSAGE);
		await moveNote(ws, d.id, {
			parentId: onto.parentId,
			...keysBeside(siblingsOf(onto), note, onto, target.where)
		});
		announce(`Moved ${noteTitle(note)} ${target.where} ${noteTitle(onto)}`);
	}
</script>

<!-- The tree's keys are on the list; an item's click opens it, as Enter does. -->
<ul
	class="tree"
	role="tree"
	aria-label={label}
	bind:this={root}
	{onkeydown}
	class:touch
	class:picking={pick?.on}
	style:height={`${items.length * row}px`}
>
	{#each drawn as { item, at } (item.note.id)}
		{@const { note } = item}
		{@const title = noteTitle(note)}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<li
			role="treeitem"
			aria-level={item.depth + 1}
			aria-posinset={item.place}
			aria-setsize={item.of}
			aria-expanded={item.kids ? open.has(note.id) : undefined}
			aria-selected={note.id === current}
			aria-current={note.id === current ? 'page' : undefined}
			aria-checked={pick ? pick.has(note.id) : undefined}
			aria-label={`${title}${note.pinnedAt ? ', pinned' : ''}${note.lockedBy ? ', locked' : ''}`}
			data-note-row={note.id}
			use:menu={menuOf?.(note.id) ?? (() => null)}
			tabindex={note.id === active ? 0 : -1}
			class="item"
			class:on={note.id === current}
			class:picked={pick?.has(note.id)}
			class:lifted={carry ? carrying.holds(note.id) : drag.is === 'dragging' && drag.id === note.id}
			class:into={drop?.id === note.id && drop.where === 'into'}
			class:before={drop?.id === note.id && drop.where === 'before'}
			class:after={drop?.id === note.id && drop.where === 'after'}
			style:--depth={Math.min(item.depth, 12)}
			style:top={`${at * row}px`}
			onfocus={() => (focused = note.id)}
			onclick={(e) => click(e, note.id)}
			onpointerdown={(e) => down(e, note.id)}
			onpointermove={moveDrag}
			onpointerup={up}
			onpointercancel={() => (drag = { is: 'none' })}
		>
			{#if item.kids}
				<!-- The mouse's way to fold; Left and Right do it from the keyboard. -->
				<span
					class="twisty"
					aria-hidden="true"
					title={open.has(note.id) ? 'Fold' : 'Unfold'}
					onclick={(e) => {
						e.stopPropagation();
						unfold([note.id], !open.has(note.id));
					}}
					onpointerdown={(e) => e.stopPropagation()}
				>
					<span class:closed={!open.has(note.id)}><ChevronDown size={14} /></span>
				</span>
			{:else}<span class="gap"></span>{/if}
			{#if pick}
				<!-- Space picks from the keyboard, and the row says whether it is picked. -->
				<label
					class="box"
					aria-hidden="true"
					onclick={(e) => e.stopPropagation()}
					onpointerdown={(e) => e.stopPropagation()}
					><input
						type="checkbox"
						tabindex="-1"
						checked={pick.has(note.id)}
						onclick={(e) => choose(note.id, e.currentTarget.checked, e.shiftKey)}
					/></label
				>
			{/if}
			<span
				class="icon"
				style:color={colors.has(note.templateId ?? '')
					? `var(--palette-${colors.get(note.templateId!)})`
					: null}><NameIcon icon={note.icon} usual={FileText} size={touch ? 18 : 14} /></span
			>
			<span class="title">{title}</span>
			{#if note.pinnedAt}<span class="locked" title="Pinned to the top"><Pin size={12} /></span
				>{/if}
			{#if note.lockedBy}<span class="locked" title="Locked"><Lock size={12} /></span>{/if}
			{#if item.kids && !open.has(note.id)}<span class="count tabular" aria-hidden="true"
					>{item.under}</span
				>{/if}
		</li>
	{/each}
</ul>

<style>
	.tree {
		position: relative;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	/* Shift and a click picks notes, not words. */
	.tree {
		user-select: none;
	}
	.item {
		position: absolute;
		right: var(--space-2);
		left: var(--space-2);
		display: flex;
		align-items: center;
		gap: var(--space-1);
		height: max(var(--tap-min), calc(28px * var(--control-scale)));
		padding: 0 var(--space-2) 0 calc(var(--space-1) + var(--depth) * 14px);
		border-radius: var(--radius-md);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		cursor: pointer;
		touch-action: none;
	}
	.item:hover {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	.item:is(.on, .picked) {
		background: var(--accent-soft);
		color: var(--text-primary);
		font-weight: 550;
	}
	.item:focus-visible {
		outline: none;
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.item.lifted {
		opacity: 0.45;
	}
	.item.into {
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.item.before::before,
	.item.after::after {
		content: '';
		position: absolute;
		left: calc(var(--space-1) + var(--depth) * 14px);
		right: 0;
		height: 2px;
		border-radius: 1px;
		background: var(--accent);
	}
	.item.before::before {
		top: -1px;
	}
	.item.after::after {
		bottom: -1px;
	}
	.item :global(svg) {
		flex: none;
	}
	.twisty,
	.gap {
		flex: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		border-radius: var(--radius-sm);
	}
	.twisty:hover {
		background: var(--surface-3);
	}
	.twisty .closed {
		display: inline-flex;
		transform: rotate(-90deg);
	}
	.icon,
	.locked {
		display: inline-flex;
		flex: none;
	}
	.title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	/* A note's box takes the place of its icon, on the row in hand and, once any is
	   picked, on them all. */
	.box {
		display: none;
		flex: none;
		cursor: pointer;
	}
	.box input {
		margin: 0;
		width: 14px;
		height: 14px;
	}
	.picking .box,
	.item:focus-visible .box {
		display: grid;
	}
	.picking .box + .icon,
	.item:focus-visible .box + .icon {
		display: none;
	}
	@media (hover: hover) {
		.item:hover .box {
			display: grid;
		}
		.item:hover .box + .icon {
			display: none;
		}
	}
	.count {
		flex: none;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 400;
	}
	/* A phone: rows for a finger, deeper steps, and scrolling. */
	.touch .item {
		gap: var(--space-2);
		height: 48px;
		padding-left: calc(var(--space-1) + var(--depth) * 18px);
		color: var(--text-primary);
		font-size: var(--text-lg);
		touch-action: pan-y;
	}
	/* Its box is large enough to say it. */
	.touch .item.picked:not(.on) {
		background: none;
		font-weight: inherit;
	}
	.touch .item.on {
		color: var(--accent-text);
		font-weight: 600;
	}
	.touch .box {
		margin: 0 calc((var(--touch-target) - 22px) / -2);
		padding: calc((var(--touch-target) - 22px) / 2);
	}
	.touch .box input {
		width: 22px;
		height: 22px;
	}
	.touch .icon {
		color: var(--text-secondary);
	}
	.touch .twisty,
	.touch .gap {
		width: 28px;
		height: 28px;
	}
</style>
