<script lang="ts">
	// The manuscript: the whole book on one page to write in, with its format
	// bar, `/` menu and Find. It fills what it is put in and scrolls inside
	// itself. manuscript.ts is the editor; onopen hands it to the page around.
	import '../styles/doctext.css';
	import './manuscript.css';
	import type { AnyExtension, NodeViewRenderer } from '@tiptap/core';
	import { untrack, type Snippet } from 'svelte';
	import { cssVars, DEFAULTS, type Appearance } from './appearance';
	import { Finder } from './find.svelte';
	import FindPanel from './FindPanel.svelte';
	import FormatBar from './FormatBar.svelte';
	import { Manuscript } from './manuscript';
	import { Watch } from './menus.svelte';
	import SlashMenu from './SlashMenu.svelte';
	import type { BookSource } from './source';
	import { ALL_ON, type Typography } from './typography';

	interface Props {
		source: BookSource;
		label?: string;
		appearance?: Appearance;
		typography?: Typography;
		userId?: string;
		/** The formatting buttons along the keyboard's top, as on a phone. */
		phone?: boolean;
		/** The page alone, dimmed around the paragraph being written. */
		focusMode?: boolean;
		onfocusmode?: (on: boolean) => void;
		/** Whether Find is open. */
		finding?: boolean;
		keepImage?: (src: string) => boolean;
		nodeViews?: Record<string, NodeViewRenderer>;
		extensions?: AnyExtension[];
		onopen?: (book: Manuscript) => void;
		onfail?: (error: unknown) => void;
		/** More buttons for the format bar. */
		tools?: Snippet;
		/** The section to show first (Manuscript.open). */
		at?: string | null;
		/** A line under the page: counts, or where one is. */
		footer?: Snippet;
	}
	let {
		source,
		label = 'Manuscript',
		appearance = DEFAULTS,
		typography = ALL_ON,
		userId,
		phone = false,
		focusMode = false,
		onfocusmode,
		finding = $bindable(false),
		keepImage,
		nodeViews,
		extensions,
		onopen,
		onfail,
		tools,
		at,
		footer
	}: Props = $props();

	let page = $state<HTMLElement>();
	let book = $state.raw<Manuscript | null>(null);
	let watch = $state.raw<Watch | null>(null);
	let finder = $state.raw<Finder | null>(null);
	let readOnly = $state(false);
	let bar = $state<FormatBar>();
	let slash = $state<SlashMenu>();
	let panel = $state<FindPanel>();
	let failed = $state(false);

	// In focus mode the rest is dimmed even when it is not otherwise.
	const shown = $derived<Appearance>(
		focusMode && appearance.dim === 'off' ? { ...appearance, dim: 'paragraph' } : appearance
	);
	const vars = $derived(
		Object.entries(cssVars(shown))
			.map(([k, v]) => `${k}: ${v}`)
			.join('; ')
	);

	$effect(() => {
		const el = page;
		const from = source;
		if (!el) return;
		let made: Manuscript | null = null;
		let gone = false;
		failed = false;
		// Only another book makes another editor: the rest is read as it is now.
		// Opening reads the source, which may be watched too: every save would open it again.
		const opening = untrack(() =>
			Manuscript.open(from, {
				label,
				userId,
				keepImage,
				nodeViews,
				extensions,
				at,
				keydown: (e) => slash?.keydown(e) ?? false
			})
		);
		opening.then(
			(b) => {
				if (gone) return b.destroy();
				made = b;
				b.setAppearance(shown);
				b.typography = typography;
				b.mount(el);
				readOnly = b.readOnly;
				b.on('readonly', (v) => (readOnly = v));
				watch = new Watch(b);
				finder = new Finder(b);
				book = b;
				onopen?.(b);
			},
			(err) => {
				if (gone) return;
				failed = true;
				onfail?.(err);
			}
		);
		return () => {
			gone = true;
			untrack(() => finder?.destroy());
			made?.destroy();
			finder = watch = book = null;
		};
	});
	$effect(() => book?.setAppearance(shown));
	$effect(() => {
		if (book) book.typography = typography;
	});
	$effect(() => {
		if (!finder || !finding) return;
		const f = finder;
		// Opened once: what it finds is not a reason to open it again.
		untrack(() => f.open());
		return () => untrack(() => f.close());
	});

	function closeFind() {
		finding = false;
		book?.view.focus();
	}
	function keys(e: KeyboardEvent) {
		if (e.isComposing) return;
		// The editor takes Escape for itself and does nothing with it. A menu
		// that is closed by it stops it there.
		if (e.key === 'Escape' && focusMode) {
			e.preventDefault();
			onfocusmode?.(false);
			return;
		}
		if (e.defaultPrevented) return;
		const mod = e.ctrlKey || e.metaKey;
		if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
			e.preventDefault();
			if (finding) panel?.focus();
			else finding = true;
		} else if (e.altKey && e.key === 'F10') {
			if (bar?.focus()) e.preventDefault();
		}
	}
</script>

<!-- Keys that belong to the whole of it: Find, the format bar, leaving focus mode. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="manuscript"
	class:readonly={readOnly}
	class:dimmed={shown.dim !== 'off'}
	class:typewriter={shown.typewriter}
	class:focus={focusMode}
	style={vars}
	onkeydown={keys}
>
	<div class="ms-column">
		<div class="ms-scroller">
			<div class="ms-page doc-text" bind:this={page}></div>
			{#if failed}
				<p class="failed" role="alert">The book couldn't be opened. Reload to try again.</p>
			{/if}
		</div>
		{@render footer?.()}
	</div>
	{#if finding && finder}
		<FindPanel bind:this={panel} {finder} onclose={closeFind} />
	{/if}
	{#if book && watch && !readOnly}
		<FormatBar bind:this={bar} {book} {watch} docked={phone} extra={tools} />
		<SlashMenu bind:this={slash} {book} {watch} />
	{/if}
</div>

<style>
	.manuscript {
		--ms-paper: var(--surface-0);
		display: flex;
		width: 100%;
		height: 100%;
		min-height: 0;
		background: var(--ms-paper);
	}
	.ms-column {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
	}
	.ms-scroller {
		position: relative;
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overflow-x: hidden;
		padding: 0 var(--space-5);
		contain: content;
	}
	.focus {
		position: fixed;
		inset: 0;
		z-index: 30;
	}
	.failed {
		padding: var(--space-6);
		text-align: center;
		color: var(--text-secondary);
	}
	@media (max-width: 720px) {
		.ms-scroller {
			padding: 0 var(--space-4);
		}
		.manuscript :global(.find) {
			position: absolute;
			inset: 0;
			z-index: 10;
			width: 100%;
			border-left: none;
		}
		.manuscript {
			position: relative;
		}
		.manuscript.focus {
			position: fixed;
		}
	}
</style>
