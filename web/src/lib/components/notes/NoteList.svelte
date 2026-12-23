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
	import { noteTitle, placeHref } from '../../notes';
	import type { Note } from '../../sync/entities';

	interface Props {
		/** The notes, in the order they are shown. */
		notes: Note[];
		/** The one shown beside the list. */
		current: string | null;
		label: string;
		/** The color of each template, by its ID. */
		colors: Map<string, string>;
		menuOf?: (noteId: string) => MenuSource;
		onopen: (noteId: string) => void;
		/** A command of the list's on one of them, that is not walking the list. */
		oncommand?: (command: CommandId, noteId: string) => void;
		touch?: boolean;
	}
	let { notes, current, label, colors, menuOf, onopen, oncommand, touch = false }: Props = $props();

	let root = $state<HTMLElement>();
	let focused = $state<string | null>(null);
	const has = (id: string | null) => id !== null && notes.some((p) => p.id === id);
	const active = $derived(has(focused) ? focused : has(current) ? current : (notes[0]?.id ?? null));

	let now = $state(new Date());
	$effect(() => {
		const tick = setInterval(() => (now = new Date()), 60_000);
		return () => clearInterval(tick);
	});

	function focusRow(i: number) {
		const id = notes[Math.max(0, Math.min(notes.length - 1, i))]?.id;
		if (!id) return;
		focused = id;
		const row = root?.querySelector<HTMLElement>(`[data-note-row="${CSS.escape(id)}"]`);
		row?.focus();
		row?.scrollIntoView({ block: 'nearest' });
	}
	function onkeydown(e: KeyboardEvent) {
		const id = (e.target as Element).closest<HTMLElement>('[data-note-row]')?.dataset.noteRow;
		const at = notes.findIndex((p) => p.id === id);
		if (id === undefined || at < 0) return;
		const jump = { Home: 0, End: notes.length - 1 }[e.key];
		if (jump !== undefined && !e.ctrlKey && !e.metaKey && !e.altKey) {
			e.preventDefault();
			return focusRow(jump);
		}
		const command = keymap.match('note', e);
		// Enter on a link opens it.
		if (!command || command === 'note.open' || command === 'note.fold') return;
		e.preventDefault();
		if (command === 'note.next') focusRow(at + 1);
		else if (command === 'note.prev') focusRow(at - 1);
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
	{#each notes as note (note.id)}
		{@const title = noteTitle(note)}
		<li>
			<!-- eslint-disable svelte/no-navigation-without-resolve -- placeHref resolves it -->
			<a
				href={placeHref(null, note.id)}
				data-note-row={note.id}
				aria-current={note.id === current ? 'page' : undefined}
				tabindex={note.id === active ? 0 : -1}
				use:menu={menuOf?.(note.id) ?? (() => null)}
				onfocus={() => (focused = note.id)}
				onclick={(e) => click(e, note.id)}
			>
				<span
					class="icon"
					style:color={colors.has(note.templateId ?? '')
						? `var(--palette-${colors.get(note.templateId!)})`
						: null}><FileText size={touch ? 18 : 14} /></span
				>
				<span class="title">{title}</span>
				{#if note.lockedBy}<span class="icon"
						><Lock size={12} /><span class="visually-hidden">Locked</span></span
					>{/if}
				<time class="when" datetime={note.createdAt}>{ago(new Date(note.createdAt), now)}</time>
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
