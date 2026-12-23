<script module lang="ts">
	import { SvelteSet } from 'svelte/reactivity';

	// Pages opened to show what is under them, remembered on this device and
	// the same in every tree on the screen. The rest are folded: a long series'
	// bible has hundreds.
	const OPEN = 'preston.pages.open';
	const open = new SvelteSet<string>(read());
	function read(): string[] {
		try {
			const v = JSON.parse(localStorage.getItem(OPEN) ?? '[]');
			return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
		} catch {
			return [];
		}
	}
	/** Opens pages in the tree, or folds them. */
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
	// A space's pages as a tree. One Tab stop; the arrows walk it and fold and
	// unfold pages; Alt and the arrows move a page; a page drags before, after
	// or into another. A locked page, or one with a locked page under it, stays
	// where it is. Only the rows in view are drawn, so a bible of two thousand
	// pages opens as quickly as one of twenty.
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import FileText from '@lucide/svelte/icons/file-text';
	import Lock from '@lucide/svelte/icons/lock';
	import { tick, untrack } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { menu, type MenuSource } from '../../contextMenu.svelte';
	import { lockReason } from '../../pageLock';
	import { pageTitle } from '../../pages';
	import type { Page } from '../../sync/entities';
	import { movePage } from '../../sync/pages';
	import { toasts } from '../../toasts.svelte';
	import { childrenOf, treeItems } from './pageList';

	interface Props {
		ws: string;
		/** The space's live pages, in order. */
		pages: Page[];
		/** The page shown, if it is one of these. */
		current: string | null;
		onopen: (pageId: string) => void;
		/** What the tree is called, for screen readers. */
		label: string;
		/** The color of each template, by its ID, for its pages' icons. */
		colors: Map<string, string>;
		/** A page's right-click menu. */
		menuOf?: (pageId: string) => MenuSource;
		/** For a finger: it scrolls the list rather than dragging pages, and rows are larger. */
		touch?: boolean;
	}

	let { ws, pages, current, onopen, label, colors, menuOf, touch = false }: Props = $props();

	const byId = $derived(new Map(pages.map((p) => [p.id, p])));
	const children = $derived(childrenOf(pages));
	const items = $derived(treeItems(pages, (id) => open.has(id)));
	const indexOf = $derived(new Map(items.map((item, i) => [item.page.id, i])));

	let root = $state<HTMLElement>();
	let focused = $state<string | null>(null);
	/** The one row that Tab stops at. */
	const active = $derived(
		focused && indexOf.has(focused)
			? focused
			: current && indexOf.has(current)
				? current
				: (items[0]?.page.id ?? null)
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
	// The page shown is in the tree: what is above it opens, and it scrolls there.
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
		root?.querySelector<HTMLElement>(`[data-page="${CSS.escape(id)}"]`)?.focus();
	}

	const siblingsOf = (page: Page) =>
		children.get(page.parentId !== null && byId.has(page.parentId) ? page.parentId : null) ?? [];

	/** Moves a page among its siblings, under the page above, or out a level. */
	async function move(id: string, how: 'up' | 'down' | 'in' | 'out') {
		const why = lockReason(pages, id, 'move');
		if (why) return void toasts.show(why);
		const page = byId.get(id);
		if (!page) return;
		const sibs = siblingsOf(page);
		const i = sibs.findIndex((p) => p.id === id);
		const name = pageTitle(page);
		if (how === 'up' || how === 'down') {
			const to = how === 'up' ? i - 1 : i + 1;
			if (to < 0 || to >= sibs.length) return;
			const others = sibs.filter((p) => p.id !== id);
			await movePage(ws, id, {
				parentId: page.parentId,
				before: others[to - 1]?.sortKey ?? null,
				after: others[to]?.sortKey ?? null
			});
			announce(`Moved ${name} to ${to + 1} of ${sibs.length}`);
		} else if (how === 'in') {
			const over = sibs[i - 1];
			if (!over) return announce(`${name} has no page above it to go under.`);
			await into(page, over);
		} else {
			const parent = byId.get(page.parentId ?? '');
			if (!parent) return announce(`${name} is already at the top level.`);
			const theirs = siblingsOf(parent);
			const at = theirs.findIndex((p) => p.id === parent.id);
			await movePage(ws, id, {
				parentId: parent.parentId,
				before: parent.sortKey,
				after: theirs[at + 1]?.sortKey ?? null
			});
			announce(`Moved ${name} out, after ${pageTitle(parent)}`);
		}
		await focusItem(id);
	}
	/** Puts a page last under another. */
	async function into(page: Page, over: Page) {
		const kids = (children.get(over.id) ?? []).filter((p) => p.id !== page.id);
		unfold([over.id]);
		await movePage(ws, page.id, {
			parentId: over.id,
			before: kids.at(-1)?.sortKey ?? null,
			after: null
		});
		announce(`Moved ${pageTitle(page)} under ${pageTitle(over)}`);
	}

	const MOVES: Record<string, 'up' | 'down' | 'in' | 'out'> = {
		ArrowUp: 'up',
		ArrowDown: 'down',
		ArrowRight: 'in',
		ArrowLeft: 'out'
	};
	// Typing goes to the next page that starts so.
	let typed = '';
	let typedAt = 0;

	function onkeydown(e: KeyboardEvent) {
		const id = (e.target as HTMLElement).closest<HTMLElement>('[data-page]')?.dataset.page;
		const at = id === undefined ? undefined : indexOf.get(id);
		if (id === undefined || at === undefined) return;
		const item = items[at];
		if (e.altKey && !e.ctrlKey && !e.metaKey) {
			if (MOVES[e.key]) {
				e.preventDefault();
				void move(id, MOVES[e.key]);
			}
			return;
		}
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const go = (i: number) => {
			e.preventDefault();
			const next = items[Math.max(0, Math.min(items.length - 1, i))];
			if (next) void focusItem(next.page.id);
		};
		const page = Math.max(1, view.to - view.from - 2);
		switch (e.key) {
			case 'ArrowDown':
				return go(at + 1);
			case 'ArrowUp':
				return go(at - 1);
			case 'PageDown':
				return go(at + page);
			case 'PageUp':
				return go(at - page);
			case 'Home':
				return go(0);
			case 'End':
				return go(items.length - 1);
			case 'ArrowRight':
				e.preventDefault();
				if (item.kids && !open.has(id)) unfold([id]);
				else if (item.kids) go(at + 1);
				return;
			case 'ArrowLeft':
				e.preventDefault();
				if (item.kids && open.has(id)) unfold([id], false);
				else if (item.parent) void focusItem(item.parent);
				return;
			case 'Enter':
			case ' ':
				e.preventDefault();
				return onopen(id);
		}
		if (e.key.length !== 1 || e.shiftKey) return;
		typed = Date.now() - typedAt < 700 ? typed + e.key.toLowerCase() : e.key.toLowerCase();
		typedAt = Date.now();
		const starts = (i: number) =>
			pageTitle(items[i % items.length].page)
				.toLowerCase()
				.startsWith(typed);
		for (let i = typed.length > 1 ? at : at + 1; i < at + 1 + items.length; i++)
			if (starts(i)) {
				e.stopPropagation();
				return go(i % items.length);
			}
	}

	// Dragging a page: before, after or into another, by where it is dropped.
	let drag = $state<{ id: string; x: number; y: number; moved: boolean } | null>(null);
	// A drag that ends over a page does not also open it.
	let dragged = false;
	let drop = $state<{ id: string; where: 'before' | 'after' | 'into' } | null>(null);

	/** Whether a page is the one dragged or below it, where it cannot go. */
	function within(id: string, of: string): boolean {
		let left = 64;
		for (let p = byId.get(id); p && left--; p = byId.get(p.parentId ?? ''))
			if (p.id === of) return true;
		return false;
	}

	function down(e: PointerEvent, id: string) {
		if (e.button !== 0 || (touch && e.pointerType !== 'mouse')) return;
		dragged = false;
		drag = { id, x: e.clientX, y: e.clientY, moved: false };
	}
	function moveDrag(e: PointerEvent) {
		if (!drag) return;
		if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
		if (!drag.moved) {
			drag.moved = true;
			// What is dragged stays drawn, however far the list scrolls.
			focused = drag.id;
			(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
		}
		const target = document
			.elementsFromPoint(e.clientX, e.clientY)
			.map((el) => (el as HTMLElement).closest?.<HTMLElement>('[data-page]'))
			.find((el) => el && root?.contains(el));
		const id = target?.dataset.page;
		if (!target || !id || within(id, drag.id)) {
			drop = null;
			return;
		}
		const r = target.getBoundingClientRect();
		const y = (e.clientY - r.top) / r.height;
		drop = { id, where: y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'into' };
	}
	async function up() {
		const d = drag;
		const target = drop;
		drag = null;
		drop = null;
		if (d?.moved) dragged = true;
		if (!d?.moved || !target) return;
		const page = byId.get(d.id);
		const onto = byId.get(target.id);
		if (!page || !onto) return;
		const why = lockReason(pages, d.id, 'move');
		if (why) return void toasts.show(why);
		if (target.where === 'into') return into(page, onto);
		const sibs = siblingsOf(onto).filter((p) => p.id !== d.id);
		const at = sibs.findIndex((p) => p.id === onto.id);
		const first = target.where === 'before';
		await movePage(ws, d.id, {
			parentId: onto.parentId,
			before: first ? (sibs[at - 1]?.sortKey ?? null) : onto.sortKey,
			after: first ? onto.sortKey : (sibs[at + 1]?.sortKey ?? null)
		});
		announce(`Moved ${pageTitle(page)} ${target.where} ${pageTitle(onto)}`);
	}
</script>

<!-- The tree's keys are on the list; an item's click opens it, as Enter does. -->
<ul
	class="tree"
	role="tree"
	aria-label={label}
	bind:this={root}
	{onkeydown}
	class:dragging={drag?.moved}
	class:touch
	style:height={`${items.length * row}px`}
>
	{#each drawn as { item, at } (item.page.id)}
		{@const { page } = item}
		{@const title = pageTitle(page)}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<li
			role="treeitem"
			aria-level={item.depth + 1}
			aria-posinset={item.place}
			aria-setsize={item.of}
			aria-expanded={item.kids ? open.has(page.id) : undefined}
			aria-selected={page.id === current}
			aria-current={page.id === current ? 'page' : undefined}
			aria-label={page.lockedBy ? `${title}, locked` : title}
			data-page={page.id}
			use:menu={menuOf?.(page.id) ?? (() => null)}
			tabindex={page.id === active ? 0 : -1}
			class="item"
			class:on={page.id === current}
			class:lifted={drag?.moved && drag.id === page.id}
			class:into={drop?.id === page.id && drop.where === 'into'}
			class:before={drop?.id === page.id && drop.where === 'before'}
			class:after={drop?.id === page.id && drop.where === 'after'}
			style:--depth={Math.min(item.depth, 12)}
			style:top={`${at * row}px`}
			onfocus={() => (focused = page.id)}
			onclick={() => {
				if (dragged) dragged = false;
				else onopen(page.id);
			}}
			onpointerdown={(e) => down(e, page.id)}
			onpointermove={moveDrag}
			onpointerup={up}
			onpointercancel={() => {
				drag = null;
				drop = null;
			}}
		>
			{#if item.kids}
				<!-- The mouse's way to fold; Left and Right do it from the keyboard. -->
				<span
					class="twisty"
					aria-hidden="true"
					title={open.has(page.id) ? 'Fold' : 'Unfold'}
					onclick={(e) => {
						e.stopPropagation();
						unfold([page.id], !open.has(page.id));
					}}
					onpointerdown={(e) => e.stopPropagation()}
				>
					<span class:closed={!open.has(page.id)}><ChevronDown size={14} /></span>
				</span>
			{:else}<span class="gap"></span>{/if}
			<span
				class="icon"
				style:color={colors.has(page.templateId ?? '')
					? `var(--palette-${colors.get(page.templateId!)})`
					: null}><FileText size={touch ? 18 : 14} /></span
			>
			<span class="title">{title}</span>
			{#if page.lockedBy}<span class="locked" title="Locked"><Lock size={12} /></span>{/if}
			{#if item.kids && !open.has(page.id)}<span class="count tabular" aria-hidden="true"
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
	.tree.dragging {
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
	.item.on {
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
	.touch .item.on {
		color: var(--accent-text);
		font-weight: 600;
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
