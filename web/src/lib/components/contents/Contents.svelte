<script lang="ts">
	// A project's parts, chapters and scenes as a tree, each with its length.
	// One Tab stop: the arrows walk it and fold and unfold, and the section
	// commands (keys/commands.ts) add, rename, move and delete. A row drags
	// before, after or into another. Every one of these is in the row's
	// right-click menu too, and adding is in the header's + menu.
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import Plus from '@lucide/svelte/icons/plus';
	import { tick, untrack } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { folds } from '../../book/folds.svelte';
	import { BACK_MATTER, FRONT_MATTER, KIND_NAMES, ROLE_NAMES, sectionName } from '../../book/names';
	import { numbersOf } from '../../book/numbers';
	import {
		placeForMatter,
		placeForNew,
		placeToDrop,
		treeOf,
		type Direction,
		type SectionNode
	} from '../../book/tree';
	import type { SectionKind, SectionRole } from '../../book/types';
	import { countWords, numberLabel, wordsLabel, wordTotals } from '../../book/words';
	import { menu, type MenuItem, type MenuSpec } from '../../contextMenu.svelte';
	import { keymap } from '../../keys/keymap.svelte';
	import { createSection, moveSection, renameSection, updateSection } from '../../sync/data';
	import type { Section } from '../../sync/entities';
	import { engine } from '../../sync/engine.svelte';
	import { liveWords } from '../../sync/openBooks.svelte';
	import SheetButton from '../SheetButton.svelte';

	interface Props {
		ws: string;
		projectId: string;
		/** The section open beside it. */
		current: string | null;
		/** Asked to stay, the focus is to be left in the contents: a section just made is named here. */
		onopen: (id: string, stay?: boolean) => void;
		/** Covering a phone's screen: larger rows, and a finger scrolls rather than drags. */
		touch?: boolean;
	}

	let { ws, projectId, current, onopen, touch = false }: Props = $props();

	const language = $derived(engine.replica(ws)?.anyProject(projectId)?.language);
	const sections = $derived(engine.replica(ws)?.sections(projectId) ?? []);
	const tree = $derived(treeOf(sections));
	const numbers = $derived(numbersOf(sections));

	/** What a row shows, and no more of its section: a row is kept until one of these changes. */
	interface Item {
		section: Pick<Section, 'id' | 'kind' | 'role' | 'included'>;
		name: string;
		depth: number;
		parent: string | null;
		kids: number;
		words: number;
		/** Left out of exports itself, or in something that is. */
		out: boolean;
	}
	const totals = $derived(wordTotals(sections, (s) => liveWords(s.id) ?? countWords(s.body)));
	/** Whether two rows look the same. */
	const same = (a: Item, b: Item) =>
		a.name === b.name &&
		a.depth === b.depth &&
		a.parent === b.parent &&
		a.kids === b.kids &&
		a.words === b.words &&
		a.out === b.out &&
		a.section.kind === b.section.kind &&
		a.section.role === b.section.role &&
		a.section.included === b.section.included;
	// Every save of what is typed comes through here, and changes a row or two of
	// hundreds: the rest stay the objects they were, so they aren't drawn again.
	let drawn = new Map<string, Item>();
	const items = $derived.by((): Item[] => {
		const out: Item[] = [];
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- made afresh each time
		const now = new Map<string, Item>();
		const walk = (nodes: SectionNode<Section>[], parent: string | null, left: boolean) => {
			for (const n of nodes) {
				const s = n.section;
				const outside = left || !s.included;
				const fresh: Item = {
					section: s,
					name: sectionName(s, numbers.get(s.id), language),
					depth: n.depth,
					parent,
					kids: n.children.length,
					words: totals.of.get(s.id) ?? 0,
					out: outside
				};
				const was = drawn.get(s.id);
				const item = was && same(was, fresh) ? was : fresh;
				now.set(s.id, item);
				out.push(item);
				if (!folds.has(s.id)) walk(n.children, s.id, outside);
			}
		};
		walk(tree, null, false);
		drawn = now;
		return out;
	});

	let root = $state<HTMLElement>();
	let focused = $state<string | null>(null);
	const has = (id: string | null) => items.some((i) => i.section.id === id);
	const active = $derived(
		has(focused) ? focused : has(current) ? current : (items[0]?.section.id ?? null)
	);

	// What is open shows: the parts and chapters it is in unfold when it opens.
	let opened: string | null = null;
	$effect(() => {
		if (current === opened) return;
		opened = current;
		for (let s = sections.find((x) => x.id === current); s?.parentId;) {
			folds.set(s.parentId, false);
			const up: string = s.parentId;
			s = sections.find((x) => x.id === up);
		}
	});

	async function focusItem(id: string | null) {
		focused = id;
		await tick();
		const el = id
			? root?.querySelector<HTMLElement>(`[data-section-row="${CSS.escape(id)}"]`)
			: root;
		el?.focus();
	}

	// A row that goes from under the focus, as by an undo or from another device,
	// leaves it to the row after it, or the one before: not to the page.
	let shown: string[] = [];
	$effect.pre(() => {
		const was = shown;
		shown = items.map((i) => i.section.id);
		const el = root?.contains(document.activeElement) ? document.activeElement : null;
		const at = was.indexOf(
			el?.closest<HTMLElement>('[data-section-row]')?.dataset.sectionRow ?? ''
		);
		// Only folded away, it is still in the book.
		if (at < 0 || sections.some((s) => s.id === was[at])) return;
		const here = (id: string) => shown.includes(id);
		const next = was.slice(at + 1).find(here) ?? was.slice(0, at).findLast(here);
		untrack(() => void focusItem(next ?? null));
	});

	// Adding, and naming what was added.
	let naming = $state<string | null>(null);
	let name = $state('');
	async function rename(id: string) {
		const s = sections.find((x) => x.id === id);
		if (!s) return;
		name = s.title;
		naming = id;
		await tick();
		const field = root?.querySelector<HTMLInputElement>('input');
		field?.focus();
		field?.select();
	}
	async function named(keep: boolean) {
		const id = naming;
		if (!id) return;
		naming = null;
		const s = sections.find((x) => x.id === id);
		if (keep && s && name.trim() !== s.title) await renameSection(ws, id, name);
		await focusItem(id);
	}
	/** Shows a section just made: its parents open, its name ready to type. */
	async function made(id: string) {
		const parent = engine.replica(ws)?.section(id)?.parentId;
		if (parent) folds.set(parent, false);
		await tick();
		// On a phone the section would take the contents' place: it is named first.
		if (!touch) onopen(id, true);
		await rename(id);
	}
	const selected = () => active ?? undefined;
	const add = async (kind: SectionKind) =>
		made(await createSection(ws, projectId, { kind }, placeForNew(tree, kind, selected())));
	const addMatter = async (role: Exclude<SectionRole, ''>) => {
		const id = await createSection(
			ws,
			projectId,
			{ kind: 'matter', role },
			placeForMatter(tree, role)
		);
		if (!touch) onopen(id, true);
		await tick();
		await focusItem(id);
	};
	/** A chapter that stands outside the numbers: a prologue, an epilogue. */
	const addApart = async (role: 'prologue' | 'interlude' | 'epilogue') => {
		const place =
			role === 'interlude' ? placeForNew(tree, 'chapter', selected()) : placeForMatter(tree, role);
		await made(
			await createSection(
				ws,
				projectId,
				{ kind: 'chapter', role, numbered: false, title: ROLE_NAMES[role] },
				place
			)
		);
	};
	const taken = $derived(new Set(sections.map((s) => s.role)));
	function addMenu(): MenuSpec {
		const matter = (roles: readonly Exclude<SectionRole, ''>[]): MenuItem[] =>
			roles
				// A book has one title page; pages of any other kind it may have several of.
				.filter((r) => r === 'other' || !taken.has(r))
				.map((r) => ({ id: r, label: ROLE_NAMES[r], run: () => addMatter(r) }));
		const [front, back] = [matter(FRONT_MATTER), matter(BACK_MATTER)];
		return {
			name: 'Add to the contents',
			kind: 'choices',
			items: [
				...(['part', 'chapter', 'scene'] as const).map((k) => ({
					id: k,
					label: KIND_NAMES[k],
					run: () => add(k)
				})),
				'separator',
				...(['prologue', 'interlude', 'epilogue'] as const).map((r) => ({
					id: r,
					label: ROLE_NAMES[r],
					run: () => addApart(r)
				})),
				'separator',
				...(front.length ? [{ id: 'front', label: 'Front matter', sub: () => front }] : []),
				{ id: 'back', label: 'Back matter', sub: () => back }
			]
		};
	}

	const nameOf = (id: string | null) =>
		items.find((i) => i.section.id === id)?.name ??
		(() => {
			const s = sections.find((x) => x.id === id);
			return s ? sectionName(s, numbers.get(s.id), language) : 'the top';
		})();

	const MOVED: Record<Direction, string> = {
		up: 'up',
		down: 'down',
		in: 'in a level',
		out: 'out a level'
	};
	async function move(id: string, way: Direction) {
		const was = nameOf(id);
		const { stepSection } = await import('../../menus');
		if (!(await stepSection(ws, id, way))) return announce(`${was} can't move ${MOVED[way]}.`);
		const now = engine.replica(ws)?.section(id);
		if (now?.parentId) folds.set(now.parentId, false);
		await tick();
		const beside = sections.filter((s) => s.parentId === (now?.parentId ?? null));
		const at = beside.findIndex((s) => s.id === id) + 1;
		announce(
			`Moved ${was} to ${at} of ${beside.length}${now?.parentId ? ` in ${nameOf(now.parentId)}` : ''}`
		);
		await focusItem(id);
	}
	async function remove(id: string) {
		const at = items.findIndex((i) => i.section.id === id);
		const { trashSection } = await import('../../menus');
		// Focus goes to the row after it, past what was inside it, or the one before.
		const depth = items[at]?.depth ?? 0;
		const next = items.slice(at + 1).find((i) => i.depth <= depth) ?? items[at - 1];
		await trashSection(ws, id);
		await focusItem(next?.section.id ?? null);
	}

	function onkeydown(e: KeyboardEvent) {
		const el = (e.target as HTMLElement).closest<HTMLElement>('[data-section-row]');
		if (!el || (e.target as HTMLElement).closest('input')) return;
		const id = el.dataset.sectionRow!;
		const at = items.findIndex((i) => i.section.id === id);
		const item = items[at];
		if (!item) return;
		const go = (i: number) => {
			const next = items[Math.max(0, Math.min(items.length - 1, i))];
			if (next) void focusItem(next.section.id);
		};
		const bare = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
		const run = (fn: () => unknown) => {
			e.preventDefault();
			void fn();
		};
		if (bare && e.key === 'Home') return run(() => go(0));
		if (bare && e.key === 'End') return run(() => go(items.length - 1));
		if (bare && e.key === 'ArrowRight')
			return run(() => {
				if (item.kids && folds.has(id)) folds.set(id, false);
				else if (item.kids) go(at + 1);
			});
		if (bare && e.key === 'ArrowLeft')
			return run(() => {
				if (item.kids && !folds.has(id)) folds.set(id, true);
				else if (item.parent) void focusItem(item.parent);
			});
		if (bare && e.key === ' ') return run(() => onopen(id));
		switch (keymap.match('section', e)) {
			case 'section.next':
				return run(() => go(at + 1));
			case 'section.prev':
				return run(() => go(at - 1));
			case 'section.open':
				return run(() => onopen(id));
			case 'section.new':
				return run(() =>
					item.section.kind === 'matter' ? add('chapter') : add(item.section.kind)
				);
			case 'section.rename':
				return run(() => rename(id));
			case 'section.include':
				return run(async () => {
					const on = !item.section.included;
					await updateSection(ws, id, { included: on });
					announce(`${item.name} is ${on ? 'included in' : 'left out of'} exports`);
				});
			case 'section.move-up':
				return run(() => move(id, 'up'));
			case 'section.move-down':
				return run(() => move(id, 'down'));
			case 'section.move-in':
				return run(() => move(id, 'in'));
			case 'section.move-out':
				return run(() => move(id, 'out'));
			case 'section.delete':
				return run(() => remove(id));
		}
	}

	const menuOf = (id: string) => () =>
		import('../../menus').then((m) =>
			m.sectionMenu(ws, id, { open: () => onopen(id), rename: () => rename(id), made })
		);

	// Dragging a section: before, after or into another, by where it is dropped.
	type Where = 'before' | 'after' | 'inside';
	let drag = $state<{ id: string; x: number; y: number; moved: boolean } | null>(null);
	// A drag that ends over a section does not also open it.
	let dragged = false;
	let drop = $state<{ id: string; where: Where } | null>(null);

	function down(e: PointerEvent, id: string) {
		if (e.button !== 0 || naming || e.pointerType !== 'mouse') return;
		dragged = false;
		drag = { id, x: e.clientX, y: e.clientY, moved: false };
	}
	function over(e: PointerEvent) {
		if (!drag) return;
		if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
		if (!drag.moved) {
			drag.moved = true;
			(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
		}
		const target = document
			.elementsFromPoint(e.clientX, e.clientY)
			.map((el) => el.closest<HTMLElement>('[data-section-row]'))
			.find((el) => el && root?.contains(el));
		if (!target) return void (drop = null);
		const onto = target.dataset.sectionRow!;
		const r = target.getBoundingClientRect();
		const y = (e.clientY - r.top) / r.height;
		// Into one that can hold it from its middle; beside it from its edges.
		const inside = placeToDrop(tree, drag.id, onto, 'inside') !== null;
		const edge: Where = y < 0.5 ? 'before' : 'after';
		const where: Where = inside && y > 0.25 && y < 0.75 ? 'inside' : edge;
		drop = placeToDrop(tree, drag.id, onto, where)
			? { id: onto, where }
			: inside
				? { id: onto, where: 'inside' }
				: null;
	}
	async function up() {
		const [d, to] = [drag, drop];
		drag = drop = null;
		if (!d?.moved) return;
		dragged = true;
		const place = to && placeToDrop(tree, d.id, to.id, to.where);
		if (!place) return;
		if (place.parentId) folds.set(place.parentId, false);
		await moveSection(ws, d.id, place);
		announce(`Moved ${nameOf(d.id)} ${to.where === 'inside' ? 'into' : to.where} ${nameOf(to.id)}`);
	}
</script>

<div class="contents" class:touch>
	<header>
		<h2 id="contents-title">Contents</h2>
		<SheetButton class="add" label="Add to the contents" sheet={touch} menu={addMenu}
			><Plus size={18} /></SheetButton
		>
	</header>
	{#if items.length}
		<!-- The tree's keys are on the list; a row's click opens it, as Enter does. -->
		<ul
			role="tree"
			aria-labelledby="contents-title"
			bind:this={root}
			{onkeydown}
			class:dragging={drag?.moved}
		>
			{#each items as item (item.section.id)}
				{@const id = item.section.id}
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<li
					role="treeitem"
					aria-level={item.depth}
					aria-expanded={item.kids ? !folds.has(id) : undefined}
					aria-selected={id === current}
					aria-current={id === current ? 'page' : undefined}
					aria-label={naming === id
						? undefined
						: `${item.name}, ${wordsLabel(item.words)}${item.section.included ? '' : ', left out of exports'}`}
					data-section-row={id}
					use:menu={menuOf(id)}
					tabindex={id === active ? 0 : -1}
					class={item.section.kind}
					class:on={id === current}
					class:out={item.out}
					class:lifted={drag?.moved && drag.id === id}
					class:into={drop?.id === id && drop.where === 'inside'}
					class:before={drop?.id === id && drop.where === 'before'}
					class:after={drop?.id === id && drop.where === 'after'}
					style:--depth={item.depth - 1}
					onfocus={(e) => e.target === e.currentTarget && (focused = id)}
					onclick={() => {
						if (dragged) dragged = false;
						else if (naming !== id) onopen(id);
					}}
					ondblclick={() => void rename(id)}
					onpointerdown={(e) => down(e, id)}
					onpointermove={over}
					onpointerup={up}
					onpointercancel={() => (drag = drop = null)}
				>
					{#if item.kids}
						<!-- The mouse's way to fold; Left and Right do it from the keyboard. -->
						<span
							class="twisty"
							class:closed={folds.has(id)}
							aria-hidden="true"
							onclick={(e) => {
								e.stopPropagation();
								folds.set(id, !folds.has(id));
							}}
							ondblclick={(e) => e.stopPropagation()}
							onpointerdown={(e) => e.stopPropagation()}><ChevronDown size={14} /></span
						>
					{:else}<span class="gap"></span>{/if}
					{#if naming === id}
						<input
							aria-label="Title of the {KIND_NAMES[item.section.kind].toLowerCase()}"
							placeholder={sectionName({ ...item.section, title: '' })}
							maxlength="300"
							autocomplete="off"
							bind:value={name}
							onblur={() => void named(true)}
							onkeydown={(e) => {
								if (e.key !== 'Enter' && e.key !== 'Escape') return;
								// An input method's Enter confirms what is being composed.
								if (e.isComposing) return;
								e.preventDefault();
								e.stopPropagation();
								void named(e.key === 'Enter');
							}}
						/>
					{:else}
						<span class="title">{item.name}</span>
						{#if !item.section.included}<span class="left" title="Left out of exports"
								><EyeOff size={13} /></span
							>{/if}
						<span class="words tabular">{numberLabel(item.words)}</span>
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<p class="none" bind:this={root} tabindex="-1">Nothing here yet. Add a chapter or a scene.</p>
	{/if}
	<footer class="tabular">{wordsLabel(totals.book)}</footer>
</div>

<style>
	.contents {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: var(--space-3) var(--space-2) var(--space-2) var(--space-4);
	}
	h2 {
		font-size: var(--text-md);
	}
	header :global(.add) {
		display: grid;
		place-items: center;
		width: max(var(--tap-min), 28px);
		height: max(var(--tap-min), 28px);
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	header :global(.add:hover) {
		background: var(--sidebar-item-hover);
		color: var(--text-primary);
	}
	ul {
		flex: 1;
		min-height: 0;
		margin: 0;
		padding: 0 var(--space-2) var(--space-4);
		overflow-y: auto;
		list-style: none;
	}
	ul.dragging {
		user-select: none;
	}
	li {
		position: relative;
		display: flex;
		align-items: center;
		gap: var(--space-1);
		min-height: max(var(--tap-min), calc(30px * var(--control-scale)));
		padding: 0 var(--space-2) 0 calc(var(--space-1) + var(--depth) * 14px);
		border-radius: var(--radius-md);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	li.chapter {
		color: var(--text-primary);
		font-weight: 600;
	}
	li.part {
		margin-top: var(--space-2);
		font-weight: 600;
	}
	li:hover {
		background: var(--sidebar-item-hover);
	}
	li.on {
		background: var(--accent-soft);
		color: var(--accent-text);
	}
	li:focus-visible {
		outline: none;
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	li.lifted {
		opacity: 0.45;
	}
	li.into {
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	li.before::before,
	li.after::after {
		content: '';
		position: absolute;
		right: 0;
		left: calc(var(--space-1) + var(--depth) * 14px);
		height: 2px;
		border-radius: 1px;
		background: var(--accent);
	}
	li.before::before {
		top: -1px;
	}
	li.after::after {
		bottom: -1px;
	}
	.twisty,
	.gap {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		border-radius: var(--radius-sm);
	}
	.twisty:hover {
		background: var(--surface-3);
	}
	.twisty.closed > :global(svg) {
		transform: rotate(-90deg);
	}
	.title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	/* Left out of exports: slanted, with the mark beside it. */
	.out .title {
		font-style: italic;
	}
	.left {
		display: inline-flex;
		flex: none;
	}
	.words {
		flex: none;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 500;
	}
	li.on .words {
		color: inherit;
	}
	input {
		flex: 1;
		min-width: 0;
		height: calc(26px * var(--control-scale));
		padding: 0 calc(var(--space-1) - 1px);
		border: var(--border-width) solid var(--accent);
		border-radius: var(--radius-sm);
		background: var(--input-bg);
		color: var(--input-text);
		font-weight: 400;
	}
	.none {
		flex: 1;
		padding: var(--space-2) var(--space-4);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	footer {
		padding: var(--space-3) var(--space-4);
		border-top: var(--border-width) solid var(--border);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.touch li {
		min-height: 48px;
		padding-left: calc(var(--space-1) + var(--depth) * 18px);
		font-size: var(--text-md);
	}
	.touch .twisty,
	.touch .gap {
		width: 32px;
		height: 32px;
	}
</style>
