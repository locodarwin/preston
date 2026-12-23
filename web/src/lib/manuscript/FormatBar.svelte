<script lang="ts">
	// The formatting buttons: over a selection, or along the top of a phone's
	// keyboard while the text is being edited. They never take the cursor out of
	// the text; Alt+F10 goes to them, and Escape back.
	import Bold from '@lucide/svelte/icons/bold';
	import Heading2 from '@lucide/svelte/icons/heading-2';
	import Highlighter from '@lucide/svelte/icons/highlighter';
	import Italic from '@lucide/svelte/icons/italic';
	import Link from '@lucide/svelte/icons/link';
	import Quote from '@lucide/svelte/icons/quote';
	import Redo2 from '@lucide/svelte/icons/redo-2';
	import Strikethrough from '@lucide/svelte/icons/strikethrough';
	import Underline from '@lucide/svelte/icons/underline';
	import Undo2 from '@lucide/svelte/icons/undo-2';
	import { tick, type Component, type Snippet } from 'svelte';
	import { aboveKeyboard } from '../aboveKeyboard';
	import { placeMenu, visibleArea } from '../docs/placement';
	import type { Manuscript } from './manuscript';
	import type { Watch } from './menus.svelte';

	interface Props {
		book: Manuscript;
		watch: Watch;
		/** Along the keyboard's top, on a phone. */
		docked?: boolean;
		/** More buttons at the end, such as one to comment. */
		extra?: Snippet;
	}
	let { book, watch, docked = false, extra }: Props = $props();

	const { editor } = $derived(book);
	const run = (name: string, ...args: unknown[]) => {
		const chain = editor.chain().focus() as unknown as Record<string, (...a: unknown[]) => never>;
		(chain[name](...args) as unknown as { run(): void }).run();
	};
	interface Tool {
		id: string;
		label: string;
		icon: Component<{ size?: number }>;
		run: () => void;
		on?: () => boolean;
		can?: () => boolean;
	}
	const TOOLS: Tool[] = [
		{
			id: 'bold',
			label: 'Bold',
			icon: Bold,
			run: () => run('toggleBold'),
			on: () => editor.isActive('bold')
		},
		{
			id: 'italic',
			label: 'Italic',
			icon: Italic,
			run: () => run('toggleItalic'),
			on: () => editor.isActive('italic')
		},
		{
			id: 'underline',
			label: 'Underline',
			icon: Underline,
			run: () => run('toggleUnderline'),
			on: () => editor.isActive('underline')
		},
		{
			id: 'strike',
			label: 'Strikethrough',
			icon: Strikethrough,
			run: () => run('toggleStrike'),
			on: () => editor.isActive('strike')
		},
		{
			id: 'highlight',
			label: 'Highlight',
			icon: Highlighter,
			run: () =>
				editor.isActive('highlight')
					? run('unsetMark', 'highlight')
					: run('setMark', 'highlight', { color: 'yellow' }),
			on: () => editor.isActive('highlight')
		},
		{
			id: 'link',
			label: 'Link',
			icon: Link,
			run: () => void startLink(),
			on: () => editor.isActive('link')
		},
		{
			id: 'heading',
			label: 'Heading',
			icon: Heading2,
			run: () => run('toggleHeading', { level: 2 }),
			on: () => editor.isActive('heading')
		},
		{
			id: 'quote',
			label: 'Quote',
			icon: Quote,
			run: () => run('toggleBlockquote'),
			on: () => editor.isActive('blockquote')
		}
	];
	const HISTORY: Tool[] = [
		{
			id: 'undo',
			label: 'Undo',
			icon: Undo2,
			run: () => void book.undo(),
			can: () => book.canUndo()
		},
		{
			id: 'redo',
			label: 'Redo',
			icon: Redo2,
			run: () => void book.redo(),
			can: () => book.canRedo()
		}
	];
	const tools = $derived(docked ? [...TOOLS, ...HISTORY] : TOOLS);

	let el = $state<HTMLElement>();
	let inside = $state(false);
	// A bar that comes while the mouse is still choosing would be in its way.
	let pressed = $state(false);
	let moved = $state(0);

	const selected = $derived.by(() => {
		void watch.version;
		const { selection } = book.state;
		return !selection.empty && 'from' in selection && !book.readOnly;
	});
	const shown = $derived(
		!book.readOnly &&
			(docked ? watch.focused || inside : selected && !pressed && (watch.focused || inside))
	);
	let linking = $state<string | null>(null);
	$effect(() => {
		if (!shown) linking = null;
	});

	let place = $state<{ top: number; left: number } | null>(null);
	$effect(() => {
		if (docked || !shown || !el) return;
		void watch.version;
		void moved;
		void linking;
		const { from, to } = book.state.selection;
		const area = visibleArea(book.view.dom);
		const a = book.view.coordsAtPos(from, 1);
		const b = book.view.coordsAtPos(to, -1);
		if (b.bottom < area.top || a.top > area.bottom) {
			place = null;
			return;
		}
		const { offsetWidth: width, offsetHeight: height } = el;
		// Over the first line of the selection, or under its last when there is no room.
		const over = a.top - height - 6 >= area.top;
		const middle = a.top === b.top ? (a.left + b.right) / 2 : a.left + width / 2;
		const box = over
			? { top: a.top, bottom: a.top - height - 10 }
			: { top: b.top, bottom: Math.min(b.bottom, area.bottom - height - 14) };
		const at = placeMenu(
			{ ...box, left: middle - width / 2, right: middle },
			area,
			{ width, height },
			{ gap: 6, tallest: height }
		);
		place = { top: over ? a.top - height - 6 : box.bottom + 6, left: at.left };
	});

	$effect(() => {
		const dom = book.view.dom;
		const down = () => (pressed = true);
		const up = () => (pressed = false);
		const scrolled = () => (moved += 1);
		dom.addEventListener('pointerdown', down);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', up);
		window.addEventListener('scroll', scrolled, { capture: true, passive: true });
		window.addEventListener('resize', scrolled);
		return () => {
			dom.removeEventListener('pointerdown', down);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', up);
			window.removeEventListener('scroll', scrolled, { capture: true });
			window.removeEventListener('resize', scrolled);
		};
	});

	const maybeAboveKeyboard = (node: HTMLElement) => (docked ? aboveKeyboard(node) : undefined);

	async function startLink() {
		linking = String(editor.getAttributes('link').href ?? '');
		await tick();
		el?.querySelector('input')?.focus();
	}
	const SAFE = /^(https?:|mailto:|tel:)/i;
	function setLink() {
		let href = (linking ?? '').trim();
		linking = null;
		if (href && !/^[a-z][a-z0-9+.-]*:/i.test(href)) href = `https://${href}`;
		if (!href) run('unsetLink');
		else if (SAFE.test(href)) run('setLink', { href });
		else editor.commands.focus();
	}

	/** Moves focus to the first button. False when the bar is not showing. */
	export function focus(): boolean {
		const first = el?.querySelector('button');
		if (!shown || !first) return false;
		first.focus();
		return true;
	}
	function keys(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			linking = null;
			book.view.focus();
			return;
		}
		if ((e.target as HTMLElement).localName === 'input') return;
		const way = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
		if (!way) return;
		e.preventDefault();
		const all = [...el!.querySelectorAll('button')];
		const i = all.indexOf(document.activeElement as HTMLButtonElement);
		all[(i + way + all.length) % all.length]?.focus();
	}
</script>

{#snippet bar()}
	{#if linking !== null}
		<input
			class="href"
			aria-label="Link address"
			placeholder="https://"
			bind:value={linking}
			onkeydown={(e) => {
				if (e.key !== 'Enter' || e.isComposing) return;
				e.preventDefault();
				setLink();
			}}
		/>
		<button class="text" onmousedown={(e) => e.preventDefault()} onclick={setLink}>
			{linking.trim() ? 'Link' : 'Remove'}
		</button>
	{:else}
		{#each tools as t, i (t.id)}
			<button
				aria-label={t.label}
				title={t.label}
				aria-pressed={t.on ? (void watch.version, t.on()) : undefined}
				disabled={t.can ? (void watch.version, !t.can()) : false}
				tabindex={i ? -1 : 0}
				onmousedown={(e) => e.preventDefault()}
				onclick={t.run}
			>
				<t.icon size={16} />
			</button>
		{/each}
		{@render extra?.()}
	{/if}
{/snippet}

{#if shown}
	<div
		bind:this={el}
		class="bar"
		class:docked
		class:unplaced={!docked && !place}
		role="toolbar"
		aria-label="Formatting"
		tabindex="-1"
		style:top={docked ? undefined : `${place?.top ?? 0}px`}
		style:left={docked ? undefined : `${place?.left ?? 0}px`}
		onkeydown={keys}
		onfocusin={() => (inside = true)}
		onfocusout={(e) => (inside = !!el?.contains(e.relatedTarget as Node | null))}
		use:maybeAboveKeyboard
	>
		{@render bar()}
	</div>
{/if}

<style>
	.bar {
		position: fixed;
		z-index: 20;
		display: flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--menu-bg);
		box-shadow: var(--shadow-md);
	}
	.bar.unplaced {
		visibility: hidden;
	}
	.bar.docked {
		right: 0;
		bottom: 0;
		left: 0;
		overflow-x: auto;
		border-width: var(--border-width) 0 0;
		border-radius: 0;
		box-shadow: none;
	}
	button {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		min-width: max(var(--tap-min), 28px);
		min-height: max(var(--tap-min), 28px);
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--text-primary);
		cursor: pointer;
	}
	button:hover {
		background: var(--surface-2);
	}
	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	button[aria-pressed='true'] {
		background: var(--accent-soft);
		color: var(--accent-text);
	}
	button.text {
		padding: 0 var(--space-2);
		font-size: var(--text-sm);
	}
	.href {
		width: 220px;
		min-height: max(var(--tap-min), 28px);
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-sm);
		background: var(--surface-0);
		color: var(--text-primary);
		font-size: var(--text-sm);
	}
</style>
