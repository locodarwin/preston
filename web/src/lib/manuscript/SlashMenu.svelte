<script lang="ts">
	// The `/` menu at the start of an empty line: blocks to put in, and a new
	// scene from here. Keys come from the text, which keeps the focus.
	import { announce } from '../announce.svelte';
	import { findBlocks, slashAt, type Block } from '../docs/blocks';
	import { placeMenu, visibleArea } from '../docs/placement';
	import type { Manuscript } from './manuscript';
	import type { Watch } from './menus.svelte';

	interface Props {
		book: Manuscript;
		watch: Watch;
	}
	let { book, watch }: Props = $props();
	const uid = $props.id();

	interface Item {
		id: string;
		label: string;
		choose: () => void;
	}
	const at = $derived.by(() => {
		void watch.version;
		return watch.focused && !book.readOnly && !book.composing ? slashAt(book.editor) : null;
	});
	let dismissed = $state<number | null>(null);
	$effect(() => {
		if (!at) dismissed = null;
	});

	// What a book is written with comes first, and what only pages have is left out.
	const FIRST = ['rule', 'heading', 'quote'];
	const LEFT_OUT = new Set(['diagram', 'checklist', 'code']);
	const rank = (b: Block) => (FIRST.includes(b.id) ? FIRST.indexOf(b.id) : FIRST.length);
	const SCENE = ['new scene', 'split', 'scene'];

	const items = $derived.by((): Item[] => {
		if (!at) return [];
		const q = at.query.trim().toLowerCase();
		const out: Item[] = [];
		if (!q || SCENE.some((w) => w.startsWith(q)))
			out.push({
				id: 'scene',
				label: 'New scene from here',
				choose: () => void book.structure.split()
			});
		const blocks = q && 'scene break'.startsWith(q) ? findBlocks('divider') : findBlocks(at.query);
		for (const b of [...blocks].sort((x, y) => rank(x) - rank(y))) {
			if (!b.insert || b.pageOnly || b.typed || (!q && LEFT_OUT.has(b.id))) continue;
			if (b.id.startsWith('columns') && book.editor.isActive('column')) continue;
			out.push({
				id: b.id,
				label: b.id === 'rule' ? 'Scene break' : b.label,
				choose: () => b.insert!(book.editor)
			});
		}
		return out;
	});
	const open = $derived(!!at && at.from !== dismissed && items.length > 0);
	let active = $state(0);
	const listKey = $derived(items.map((i) => i.id).join(' '));
	$effect(() => {
		void listKey;
		active = 0;
	});

	let el = $state<HTMLElement>();
	let place = $state<{ top: number; left: number; maxHeight: number } | null>(null);
	$effect(() => {
		if (!open || !at || !el) return;
		void listKey;
		const caret = book.view.coordsAtPos(at.from);
		const { offsetWidth: width, scrollHeight: height } = el;
		place = placeMenu(caret, visibleArea(book.view.dom), { width, height });
	});
	$effect(() => {
		const { dom } = book.view;
		if (open) {
			dom.setAttribute('aria-controls', `${uid}-menu`);
			dom.setAttribute('aria-activedescendant', `${uid}-${active}`);
			el?.children[active]?.scrollIntoView({ block: 'nearest' });
		} else {
			dom.removeAttribute('aria-controls');
			dom.removeAttribute('aria-activedescendant');
		}
	});
	let was = false;
	$effect(() => {
		if (open && !was) announce(`${items.length} blocks to insert. ${items[0].label}`);
		was = open;
	});

	function choose(item: Item) {
		const here = slashAt(book.editor);
		if (!here) return;
		book.editor.chain().focus().deleteRange({ from: here.from, to: here.to }).run();
		item.choose();
		announce(`Inserted ${item.label.toLowerCase()}`);
	}

	/** Keys typed in the text: true when the menu takes one. */
	export function keydown(e: KeyboardEvent): boolean {
		if (!open || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return false;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
		} else if (e.key === 'Enter' || e.key === 'Tab') {
			const item = items[active];
			if (item) choose(item);
		} else if (e.key === 'Escape') dismissed = at!.from;
		else return false;
		e.preventDefault();
		e.stopPropagation();
		return true;
	}
</script>

{#if open}
	<ul
		bind:this={el}
		class="ms-menu"
		id={`${uid}-menu`}
		role="listbox"
		aria-label="Insert a block"
		style:top={`${place?.top ?? 0}px`}
		style:left={`${place?.left ?? 0}px`}
		style:max-height={place ? `${place.maxHeight}px` : undefined}
		style:visibility={place ? undefined : 'hidden'}
	>
		{#each items as item, i (item.id)}
			<!-- Chosen with the keys in the text, or a click that keeps the text's focus. -->
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<li
				id={`${uid}-${i}`}
				role="option"
				aria-selected={i === active}
				class:active={i === active}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => choose(item)}
			>
				{item.label}
			</li>
		{/each}
	</ul>
{/if}

<style>
	.ms-menu {
		position: fixed;
		z-index: 20;
		min-width: 200px;
		margin: 0;
		padding: 3px;
		overflow-y: auto;
		list-style: none;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--menu-bg);
		box-shadow: var(--shadow-md);
	}
	li {
		display: flex;
		align-items: center;
		min-height: max(var(--tap-min), 30px);
		padding: 0 var(--space-2);
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	li.active {
		background: var(--accent-soft);
		color: var(--accent-text);
	}
</style>
