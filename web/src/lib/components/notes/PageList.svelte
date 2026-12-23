<script lang="ts">
	// Unfiled notes as a list, the newest first, each with how long ago it was
	// made. One Tab stop, as in the tree: the arrows walk it. A row is a link,
	// so it opens in a new tab as any does. Picking several goes at a row's start.
	import FileText from '@lucide/svelte/icons/file-text';
	import Lock from '@lucide/svelte/icons/lock';
	import { ago } from '../../ago';
	import { menu, type MenuSource } from '../../contextMenu.svelte';
	import type { CommandId } from '../../keys/commands';
	import { keymap } from '../../keys/keymap.svelte';
	import { pageTitle, placeHref } from '../../pages';
	import type { Page } from '../../sync/entities';

	interface Props {
		/** The notes, in the order they are shown. */
		pages: Page[];
		/** The one shown beside the list. */
		current: string | null;
		label: string;
		/** The color of each template, by its ID. */
		colors: Map<string, string>;
		menuOf?: (pageId: string) => MenuSource;
		onopen: (pageId: string) => void;
		/** A command of the list's on one of them, that is not walking the list. */
		oncommand?: (command: CommandId, pageId: string) => void;
		touch?: boolean;
	}
	let { pages, current, label, colors, menuOf, onopen, oncommand, touch = false }: Props = $props();

	let root = $state<HTMLElement>();
	let focused = $state<string | null>(null);
	const has = (id: string | null) => id !== null && pages.some((p) => p.id === id);
	const active = $derived(has(focused) ? focused : has(current) ? current : (pages[0]?.id ?? null));

	let now = $state(new Date());
	$effect(() => {
		const tick = setInterval(() => (now = new Date()), 60_000);
		return () => clearInterval(tick);
	});

	function focusRow(i: number) {
		const id = pages[Math.max(0, Math.min(pages.length - 1, i))]?.id;
		if (!id) return;
		focused = id;
		const row = root?.querySelector<HTMLElement>(`[data-page-row="${CSS.escape(id)}"]`);
		row?.focus();
		row?.scrollIntoView({ block: 'nearest' });
	}
	function onkeydown(e: KeyboardEvent) {
		const id = (e.target as Element).closest<HTMLElement>('[data-page-row]')?.dataset.pageRow;
		const at = pages.findIndex((p) => p.id === id);
		if (id === undefined || at < 0) return;
		const jump = { Home: 0, End: pages.length - 1 }[e.key];
		if (jump !== undefined && !e.ctrlKey && !e.metaKey && !e.altKey) {
			e.preventDefault();
			return focusRow(jump);
		}
		const command = keymap.match('page', e);
		// Enter on a link opens it.
		if (!command || command === 'page.open' || command === 'page.fold') return;
		e.preventDefault();
		if (command === 'page.next') focusRow(at + 1);
		else if (command === 'page.prev') focusRow(at - 1);
		else oncommand?.(command, id);
	}
	function click(e: MouseEvent, id: string) {
		if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
		e.preventDefault();
		onopen(id);
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<ul class="list" class:touch aria-label={label} bind:this={root} {onkeydown}>
	{#each pages as page (page.id)}
		{@const title = pageTitle(page)}
		<li>
			<!-- eslint-disable svelte/no-navigation-without-resolve -- placeHref resolves it -->
			<a
				href={placeHref(null, page.id)}
				data-page-row={page.id}
				aria-current={page.id === current ? 'page' : undefined}
				tabindex={page.id === active ? 0 : -1}
				use:menu={menuOf?.(page.id) ?? (() => null)}
				onfocus={() => (focused = page.id)}
				onclick={(e) => click(e, page.id)}
			>
				<span
					class="icon"
					style:color={colors.has(page.templateId ?? '')
						? `var(--palette-${colors.get(page.templateId!)})`
						: null}><FileText size={touch ? 18 : 14} /></span
				>
				<span class="title">{title}</span>
				{#if page.lockedBy}<span class="icon"
						><Lock size={12} /><span class="visually-hidden">Locked</span></span
					>{/if}
				<time class="when" datetime={page.createdAt}>{ago(new Date(page.createdAt), now)}</time>
			</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		</li>
	{/each}
</ul>

<style>
	.list {
		margin: 0;
		padding: 0 var(--space-2);
		list-style: none;
	}
	/* Rows out of view are not laid out, however many there are. */
	li {
		content-visibility: auto;
		contain-intrinsic-size: auto 30px;
	}
	a {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), calc(30px * var(--control-scale)));
		padding: 0 var(--space-2);
		border-radius: var(--radius-md);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		text-decoration: none;
	}
	a:hover {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	a[aria-current] {
		background: var(--accent-soft);
		color: var(--text-primary);
		font-weight: 550;
	}
	a:focus-visible {
		outline: none;
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.icon {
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
	.when {
		flex: none;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 400;
		white-space: nowrap;
	}
	.touch li {
		contain-intrinsic-size: auto 52px;
	}
	.touch a {
		min-height: 52px;
		color: var(--text-primary);
		font-size: var(--text-lg);
	}
	.touch .icon {
		color: var(--text-secondary);
	}
	.touch .when {
		font-size: var(--text-sm);
	}
</style>
