<script lang="ts">
	// Unfiled notes as a list, the newest first, each with how long ago it was
	// made. One Tab stop, as in the tree: the arrows walk it. A row is a link,
	// so it opens in a new tab as any does. Picking several goes at a row's start.
	import FileText from '@lucide/svelte/icons/file-text';
	import Lock from '@lucide/svelte/icons/lock';
	import Pin from '@lucide/svelte/icons/pin';
	import { ago } from '../../ago';
	import { menu, type MenuSource } from '../../contextMenu.svelte';
	import type { CommandId } from '../../keys/commands';
	import { keymap } from '../../keys/keymap.svelte';
	import { formatDate } from '../../dates';
	import { dayHref, noteTitle, placeHref } from '../../notes';
	import type { Note } from '../../sync/entities';
	import NameIcon from '../NameIcon.svelte';
	import { carrying, type Load } from './carrying.svelte';
	import type { Pick } from './picking.svelte';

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
		/** Picking several of them. */
		pick?: Pick | null;
		/** What dragging a note takes to a place in the left pane. */
		carry?: (noteId: string) => Load | null;
		/** For daily notes, those that are under one of them, and are listed after it. */
		under?: ReadonlySet<string>;
	}
	let {
		notes,
		current,
		label,
		colors,
		menuOf,
		onopen,
		oncommand,
		touch = false,
		pick = null,
		carry,
		under
	}: Props = $props();

	/** A day of another year in the days, short enough that its year shows. */
	const dayAlone = (n: Note) =>
		under && n.day && !n.title.trim() && !n.day.startsWith(`${now.getFullYear()}-`)
			? formatDate(n.day, { weekday: 'short', year: true })
			: undefined;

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
		if (!pick && command?.startsWith('note.pick')) return;
		if (!command || ['note.open', 'note.fold', 'note.pick-none'].includes(command)) return;
		e.preventDefault();
		if (command === 'note.next') focusRow(at + 1);
		else if (command === 'note.prev') focusRow(at - 1);
		else if (command === 'note.pick-all') pick?.all();
		else if (command === 'note.pick-next' || command === 'note.pick-prev') {
			const to = at + (command === 'note.pick-next' ? 1 : -1);
			if (!pick || !notes[to]) return;
			if (!pick.has(id)) pick.set(id, true, rows());
			pick.set(notes[to].id, true, rows());
			focusRow(to);
		} else oncommand?.(command, id);
	}
	const rows = () => notes.map((p) => p.id);
	/** Picks from a click on a row or its box, and leaves the keyboard on the row. */
	function choose(id: string, on: boolean, range: boolean) {
		pick?.set(id, on, rows(), range);
		focusRow(notes.findIndex((p) => p.id === id));
	}

	// Dragging a note to a place in the left pane, with a mouse or a pen: a finger scrolls.
	type Drag =
		| { is: 'none' }
		/** Held down, and not moved far enough to be a drag. */
		| { is: 'pressed'; id: string; x: number; y: number }
		| { is: 'dragging' }
		/** A click may follow one, and does not also open the note it ends over. */
		| { is: 'let go' };
	let drag: Drag = { is: 'none' };
	function down(e: PointerEvent, id: string) {
		drag = { is: 'none' };
		if (!carry || touch || e.button !== 0 || e.pointerType === 'touch') return;
		drag = { is: 'pressed', id, x: e.clientX, y: e.clientY };
		// From the start: a quick move is out of the list by the time it is first heard.
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}
	function moveDrag(e: PointerEvent) {
		if (drag.is === 'pressed') {
			if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
			const load = carry?.(drag.id);
			if (!load) return void (drag = { is: 'none' });
			drag = { is: 'dragging' };
			carrying.lift(load);
		}
		if (drag.is !== 'dragging') return;
		carrying.moved(e.clientX, e.clientY);
	}
	function up() {
		if (drag.is === 'dragging') carrying.drop();
		letGo();
	}
	function letGo() {
		if (drag.is === 'dragging') drag = { is: 'let go' };
		else if (drag.is === 'pressed') drag = { is: 'none' };
	}
	function click(e: MouseEvent, id: string) {
		if (drag.is === 'let go') {
			drag = { is: 'none' };
			return e.preventDefault();
		}
		if (e.ctrlKey || e.metaKey || e.button !== 0) return;
		if (e.shiftKey && !pick) return;
		e.preventDefault();
		if (e.shiftKey) return choose(id, true, true);
		onopen(id);
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<ul class="list" class:touch class:days={!!under} aria-label={label} bind:this={root} {onkeydown}>
	{#each notes as note (note.id)}
		{@const title = dayAlone(note) ?? noteTitle(note)}
		<li
			class:on={note.id === current}
			class:picked={pick?.has(note.id)}
			class:lifted={carrying.holds(note.id)}
		>
			{#if pick}
				<label class="box"
					><input
						type="checkbox"
						tabindex="-1"
						aria-label={`Select ${title}`}
						checked={pick.has(note.id)}
						onclick={(e) => choose(note.id, e.currentTarget.checked, e.shiftKey)}
					/></label
				>
			{/if}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- placeHref resolves it -->
			<a
				href={!under
					? placeHref(null, note.id)
					: note.day
						? dayHref(note.day)
						: dayHref(null, note.id)}
				class:under={under?.has(note.id)}
				draggable="false"
				data-note-row={note.id}
				aria-current={note.id === current ? 'page' : undefined}
				tabindex={note.id === active ? 0 : -1}
				use:menu={menuOf?.(note.id) ?? (() => null)}
				onfocus={() => (focused = note.id)}
				onclick={(e) => click(e, note.id)}
				onpointerdown={(e) => down(e, note.id)}
				onpointermove={moveDrag}
				onpointerup={up}
				onpointercancel={letGo}
			>
				<span
					class="icon kind"
					style:color={colors.has(note.templateId ?? '')
						? `var(--palette-${colors.get(note.templateId!)})`
						: null}><NameIcon icon={note.icon} usual={FileText} size={touch ? 18 : 14} /></span
				>
				<span class="title">{title}</span>
				{#if note.pinnedAt && !under}<span class="icon" title="Pinned to the top"
						><Pin size={12} /><span class="visually-hidden">Pinned</span></span
					>{/if}
				{#if note.lockedBy}<span class="icon"
						><Lock size={12} /><span class="visually-hidden">Locked</span></span
					>{/if}
				{#if !under}<time class="when" datetime={note.createdAt}
						>{ago(new Date(note.createdAt), now)}</time
					>
				{:else if note.day && note.title.trim()}<time class="when" datetime={note.day}
						>{formatDate(note.day, {}, undefined, now)}</time
					>{/if}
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
		display: flex;
		border-radius: var(--radius-md);
		content-visibility: auto;
		contain-intrinsic-size: auto 30px;
	}
	/* Shift and a click picks notes, not words. */
	li {
		user-select: none;
	}
	.lifted {
		opacity: 0.45;
	}
	.box {
		display: grid;
		flex: none;
		place-items: center;
		padding-left: 6px;
		cursor: pointer;
	}
	.box input {
		margin: 0;
	}
	/* A day's box is its mark, or the day would not fit. */
	.days .box + a .kind {
		display: none;
	}
	a {
		display: flex;
		flex: 1;
		min-width: 0;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), calc(30px * var(--control-scale)));
		padding: 0 var(--space-2);
		border-radius: var(--radius-md);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		text-decoration: none;
	}
	li:hover {
		background: var(--surface-2);
	}
	a.under {
		padding-left: var(--space-7);
	}
	li:hover a {
		color: var(--text-primary);
	}
	li:is(.on, .picked) {
		background: var(--accent-soft);
	}
	li:is(.on, .picked) a {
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
	/* Its box is large enough to say it. */
	.touch li:is(.on, .picked) {
		background: none;
	}
	.touch li:is(.on, .picked) a {
		font-weight: inherit;
	}
	.touch a {
		min-height: 52px;
		color: var(--text-primary);
		font-size: var(--text-lg);
	}
	/* The box is in the place of the icon, with room for a finger around it. */
	.touch .box {
		width: var(--touch-target);
		padding: 0;
	}
	.touch .box input {
		width: 22px;
		height: 22px;
	}
	.touch .box + a {
		padding-left: 0;
	}
	.touch .box + a .kind {
		display: none;
	}
	.touch .icon {
		color: var(--text-secondary);
	}
	.touch .when {
		font-size: var(--text-sm);
	}
</style>
