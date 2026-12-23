<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import SearchIcon from '@lucide/svelte/icons/search';
	import Archive from '@lucide/svelte/icons/archive';
	import BookOpen from '@lucide/svelte/icons/book-open';
	import Download from '@lucide/svelte/icons/download';
	import CircleQuestionMark from '@lucide/svelte/icons/circle-question-mark';
	import History from '@lucide/svelte/icons/history';
	import Import from '@lucide/svelte/icons/import';
	import Lock from '@lucide/svelte/icons/lock';
	import Feather from '@lucide/svelte/icons/feather';
	import FileText from '@lucide/svelte/icons/file-text';
	import Keyboard from '@lucide/svelte/icons/keyboard';
	import Library from '@lucide/svelte/icons/library';
	import LibraryBig from '@lucide/svelte/icons/library-big';
	import Moon from '@lucide/svelte/icons/moon';
	import Palette from '@lucide/svelte/icons/palette';
	import Plus from '@lucide/svelte/icons/plus';
	import Rows3 from '@lucide/svelte/icons/rows-3';
	import Settings from '@lucide/svelte/icons/settings';
	import Sun from '@lucide/svelte/icons/sun';
	import SunMoon from '@lucide/svelte/icons/sun-moon';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Type from '@lucide/svelte/icons/type';
	import X from '@lucide/svelte/icons/x';
	import type { Component } from 'svelte';
	import { sectionName, TYPE_NAMES } from '../book/names';
	import { sectionHref } from '../links';
	import { canOrganize } from '../roles';
	import { session } from '../session.svelte';
	import { engine } from '../sync/engine.svelte';
	import { appearance } from '../theme/appearance.svelte';
	import { presets } from '../theme/presets.svelte';
	import { themes } from '../theme/themes.svelte';
	import { libraryThemes } from '../theme/libraryThemes.svelte';
	import { preferences } from '../preferences.svelte';
	import { uuid } from '../uuid';
	import { toasts } from '../toasts.svelte';
	import { ui } from '../ui.svelte';
	import { announce } from '../announce.svelte';
	import Announcer from './Announcer.svelte';
	import { ACTIONS } from '../keys/actions';
	import { command, type CommandId } from '../keys/commands';
	import { keymap } from '../keys/keymap.svelte';
	import { helpHref } from '../help/links';
	import { pageHref, pageTitle, whereIs } from '../pages';
	import { score } from '../search';
	import { mayMakeDrafts, mayReadDrafts } from '../drafts/role';
	import { findPages } from './bible/pageList';

	interface Item {
		id: string;
		title: string;
		hint?: string;
		/** The registry command it runs, whose key is shown while one works. */
		command?: CommandId;
		icon: Component;
		run: () => unknown;
	}

	let dialog = $state<HTMLDialogElement>();
	let query = $state('');
	let active = $state(0);
	// The style guide gives it a sample library; the app, the one in view.
	let { ws: sample }: { ws?: string } = $props();
	const ws = $derived(sample ?? session.library?.id ?? '');
	const replica = $derived(engine.replica(ws));

	/** An item for a registry command: its name, its key, and what it does. */
	const registry = (id: CommandId, icon: Component): Item => ({
		id,
		title: command(id).name,
		command: id,
		icon,
		run: () => ACTIONS[id]?.()
	});

	const commands: Item[] = [
		registry('project.new', Plus),
		{ id: 'series-new', title: 'New series', icon: Library, run: () => ui.newSeries() },
		{ id: 'book-import', title: 'Import a book', icon: Import, run: () => ui.importBook() },
		{
			id: 'library-export',
			title: 'Export the library',
			icon: Download,
			run: () => ui.open('export-library')
		},
		registry('go.library', LibraryBig),
		registry('go.archive', Archive),
		registry('go.trash', Trash2),
		registry('go.settings', Settings),
		registry('go.preferences', Settings),
		registry('go.keyboard', Keyboard),
		registry('scheme.dark', Moon),
		registry('scheme.light', Sun),
		registry('scheme.system', SunMoon),
		...(
			[
				['standard', 'Standard'],
				['calm', 'Calm'],
				['playful', 'Playful'],
				['contrast', 'High contrast']
			] as const
		).map(([character, name]) => ({
			id: `theme-${character}`,
			title: `Theme: ${name}`,
			icon: Palette,
			run: () => appearance.set({ character })
		})),
		...(
			[
				['comfortable', 'Comfortable'],
				['dense', 'Dense']
			] as const
		).map(([density, name]) => ({
			id: `density-${density}`,
			title: `Density: ${name}`,
			icon: Rows3,
			run: () => appearance.set({ density })
		})),
		...(
			[
				['s', 'Small'],
				['m', 'Medium'],
				['l', 'Large'],
				['xl', 'Extra large'],
				['xxl', 'Extra extra large']
			] as const
		).map(([fontSize, name]) => ({
			id: `font-${fontSize}`,
			title: `Font size: ${name}`,
			icon: Type,
			run: () => appearance.set({ fontSize })
		})),
		registry('help', Keyboard),
		registry('go.help', CircleQuestionMark)
	];

	// Those made from Omarchy's, the library's themes, the person's own,
	// and making a theme of the one in use. A theme Preston cannot show
	// readably is refused (themes.use, presets.use, and the library's use).
	const themeCommands = $derived<Item[]>([
		...presets.list.map((p) => ({
			id: `theme:${p.doc.id}`,
			title: `Theme: ${p.doc.name}`,
			hint: 'Omarchy',
			icon: Palette,
			run: async () => {
				const why = await presets.use(p.doc.id);
				if (why) toasts.error(why);
			}
		})),
		...(libraryThemes.offered?.list ?? []).map((t) => ({
			id: `theme:${t.id}`,
			title: `Theme: ${t.name}`,
			hint: libraryThemes.offered?.wsName,
			icon: Palette,
			run: async () => {
				const offered = libraryThemes.offered;
				if (!offered) return;
				const why = (await import('../theme/libraryActions')).use(offered.ws, t);
				if (why) toasts.error(why);
			}
		})),
		...themes.list.map((t) => ({
			id: `theme:${t.id}`,
			title: `Theme: ${t.name}`,
			hint: libraryThemes.offered ? 'Yours' : undefined,
			icon: Palette,
			run: async () => {
				const why = await themes.use(t.id);
				if (why) toasts.error(why);
			}
		})),
		{
			id: 'theme-customize',
			title: 'Customize this theme',
			icon: Palette,
			run: () => customize()
		}
	]);

	async function customize() {
		const custom = appearance.custom;
		if (custom && themes.get(custom.id))
			return goto(resolve('/(app)/settings/themes/[id]', { id: custom.id }));
		const { blank, uniqueName, LIMITS } = await import('../theme/document');
		if (themes.list.length >= LIMITS.themes)
			return toasts.error(`You have ${LIMITS.themes} themes, the most Preston keeps.`);
		const names: Record<string, string> = {
			standard: 'Standard',
			calm: 'Calm',
			playful: 'Playful',
			contrast: 'High contrast'
		};
		const base = appearance.current.character;
		const taken = themes.list.map((t) => t.name);
		// A library's theme is customized as a copy of one's own, which
		// comes into use.
		const doc = custom
			? { ...$state.snapshot(custom), id: uuid(), name: uniqueName(custom.name, taken) }
			: blank(base, uniqueName(`My ${names[base]}`, taken));
		themes.put(doc);
		if (custom) preferences.set({ customTheme: doc.id, theme: doc.base });
		return goto(resolve('/(app)/settings/themes/[id]', { id: doc.id }));
	}

	// Help's index and search load on the first query, so they cost no
	// page that never searches.
	let help = $state<typeof import('../help/search')>();
	$effect(() => {
		if (query.trim() && !help) void import('../help/search').then((m) => (help = m));
	});

	/** What can be done with the project in view, while one is. */
	const projectCommands = $derived.by((): Item[] => {
		const project =
			page.route.id === '/(app)/projects/[id]' ? replica?.project(page.params.id ?? '') : undefined;
		if (!project) return [];
		return [
			{
				id: 'project-export',
				title: 'Export this project',
				hint: project.name,
				icon: Download,
				run: () => ui.exportProject(project.id)
			},
			...(!project.archivedAt && mayMakeDrafts(ws, project.id)
				? [
						{
							id: 'project-draft',
							title: 'Save draft',
							hint: project.name,
							command: 'write.draft' as const,
							icon: Lock,
							run: () => ui.saveDraft(project.id)
						}
					]
				: []),
			...(mayReadDrafts(ws, project.id)
				? [
						{
							id: 'project-history',
							title: 'History of this scene',
							hint: project.name,
							command: 'write.history' as const,
							icon: History,
							run: () => ui.showHistory(project.id, 'scene')
						},
						{
							id: 'project-drafts',
							title: 'Drafts of this book',
							hint: project.name,
							icon: History,
							run: () => ui.showHistory(project.id, 'drafts')
						}
					]
				: [])
		];
	});

	/** Commands that make a project or a series, which guests can't. */
	const MAKES = new Set(['project.new', 'series-new', 'book-import']);
	const organizes = $derived(!session.library || canOrganize(session.library.role));

	const results = $derived.by(() => {
		const q = query.trim().toLowerCase();
		const out: (Item & { s: number })[] = [];
		for (const c of [...projectCommands, ...commands, ...themeCommands]) {
			if (!organizes && MAKES.has(c.id)) continue;
			const s = score(c.title, q);
			if (s) out.push({ ...c, s: s + 5 });
		}
		// Up to five help topics and sections, after any command that
		// matches (Trash goes there before it explains it) and, on a tie,
		// ahead of projects, series and sections. Commands are here already.
		const below = Math.min(100, ...out.map((c) => c.s - 1));
		for (const h of (help?.searchHelp(q) ?? []).filter((h) => !h.command).slice(0, 5)) {
			const href = helpHref(h);
			out.push({
				id: 'h:' + href,
				title: h.title,
				hint: h.context === 'Help' ? 'Help' : `Help, ${h.context}`,
				icon: CircleQuestionMark,
				s: Math.min(h.s, below),
				// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in helpHref, with a fragment
				run: () => goto(href)
			});
		}
		const projects = replica?.projects() ?? [];
		for (const p of [...projects, ...(replica?.archivedProjects() ?? [])]) {
			const s = Math.max(score(p.name, q), q ? score(p.subtitle, q) / 2 : 0);
			if (s)
				out.push({
					id: 'p:' + p.id,
					title: p.name,
					hint: p.archivedAt ? `${TYPE_NAMES[p.type]}, archived` : TYPE_NAMES[p.type],
					icon: BookOpen,
					s: s - (p.archivedAt ? 5 : 0),
					run: () => goto(resolve('/(app)/projects/[id]', { id: p.id }))
				});
		}
		for (const series of replica?.allSeries() ?? []) {
			const s = score(series.name, q);
			if (s)
				out.push({
					id: 's:' + series.id,
					title: series.name,
					hint: 'Series',
					icon: Library,
					s,
					run: () => goto(resolve('/(app)/series/[id]', { id: series.id }))
				});
		}
		// Pages by title and their other names, and by what they say.
		if (q && replica)
			for (const { page, s } of findPages(replica.allPages(), q, 20))
				out.push({
					id: 'g:' + page.id,
					title: pageTitle(page),
					hint: whereIs(replica, page),
					icon: FileText,
					s,
					// eslint-disable-next-line svelte/no-navigation-without-resolve -- pageHref resolves it
					run: () => goto(pageHref(page))
				});
		// Sections by title, and by what they say.
		if (q)
			for (const p of projects)
				for (const x of replica?.sections(p.id) ?? []) {
					const s = Math.max(score(x.title, q), score(x.synopsis, q) / 2, score(x.body, q) / 2);
					if (s)
						out.push({
							id: 'x:' + x.id,
							title: sectionName(x),
							hint: p.name,
							icon: Feather,
							s,
							// eslint-disable-next-line svelte/no-navigation-without-resolve -- sectionHref's address
							run: () => goto(sectionHref(x))
						});
				}
		// A stable sort keeps commands in their order when scores tie.
		return out.sort((a, b) => b.s - a.s).slice(0, 30);
	});

	$effect(() => {
		void query;
		active = 0;
	});

	// The count of results is said as the query changes; the list itself
	// is not read while typing. Only a new query or count is said: the
	// results are worked out again whenever the library syncs, and
	// saying it again each time would hold the words back for good in a
	// busy library.
	let counted = '';
	$effect(() => {
		const n = results.length;
		if (ui.overlay !== 'palette' || !query) {
			counted = '';
			return;
		}
		if (`${query}\n${n}` === counted) return;
		counted = `${query}\n${n}`;
		announce(n ? `${n} ${n === 1 ? 'result' : 'results'}` : 'Nothing matches', 500);
	});

	// The chosen option stays in view as the arrows move past the edge.
	$effect(() => {
		const id = results[active]?.id;
		if (!id || !dialog?.open) return;
		dialog.querySelector(`#palette-${CSS.escape(id)}`)?.scrollIntoView({ block: 'nearest' });
	});

	$effect(() => {
		if (ui.overlay === 'palette' && dialog && !dialog.open) {
			query = '';
			// The person's themes and Omarchy's, for their commands, if not fetched yet this visit.
			void themes.ensure();
			void presets.ensure().catch(() => {});
			dialog.showModal();
			// autofocus is not enough when a key opened it: the key's target keeps focus.
			dialog.querySelector('input')?.focus();
		} else if (ui.overlay !== 'palette' && dialog?.open) {
			dialog.close();
		}
	});

	function run(item: Item | undefined) {
		if (!item) return;
		ui.close();
		void item.run();
	}

	function keys(e: KeyboardEvent) {
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			active = Math.min(active + 1, results.length - 1);
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			active = Math.max(active - 1, 0);
		} else if (e.key === 'Enter') {
			// An input method's Enter confirms what is being composed.
			if (e.isComposing) return;
			e.preventDefault();
			run(results[active]);
		}
	}
</script>

<!-- Escape frees the overlay at once (cancel). The close event comes later,
     at the next frame, and by then a key may have opened the dialog again:
     a close event on an open dialog is a stale one and changes nothing. -->
<dialog
	bind:this={dialog}
	class="palette"
	aria-label="Command palette"
	onclose={(e) => !e.currentTarget.open && ui.overlay === 'palette' && ui.close()}
	oncancel={() => ui.overlay === 'palette' && ui.close()}
>
	<!-- A phone has no Escape key, and the palette fills its screen: the
	     button is the way out. -->
	<div class="bar">
		<span class="field">
			<span class="glass" aria-hidden="true"><SearchIcon size={18} /></span>
			<!-- svelte-ignore a11y_autofocus -->
			<input
				aria-label="Search for a project, section or command"
				placeholder="Search projects, sections and commands"
				bind:value={query}
				onkeydown={keys}
				autofocus
				autocomplete="off"
				role="combobox"
				aria-expanded="true"
				aria-controls="palette-results"
				aria-activedescendant={results[active] ? `palette-${results[active].id}` : undefined}
			/>
		</span>
		<button class="icon close" type="button" aria-label="Close search" onclick={() => ui.close()}
			><X size={18} /></button
		>
	</div>
	<ul id="palette-results" role="listbox" aria-label="Results" class:typed={query.trim() !== ''}>
		{#each results as item, i (item.id)}
			<li
				id={`palette-${item.id}`}
				role="option"
				aria-selected={i === active}
				onclick={() => run(item)}
				onmousemove={() => (active = i)}
				onkeydown={() => {}}
			>
				<item.icon size={16} />
				<span class="title">{item.title}</span>
				{#if item.hint}<span class="hint">{item.hint}</span>{/if}
				{#if item.command && keymap.label(item.command)}<span class="hint keys" aria-hidden="true"
						>{keymap.label(item.command)}</span
					>{/if}
			</li>
		{:else}
			<li class="empty" role="presentation">Nothing matches.</li>
		{/each}
	</ul>
	<!-- The page's live regions are inert behind a modal dialog. -->
	{#if ui.overlay === 'palette'}<Announcer inDialog />{/if}
</dialog>

<style>
	.palette {
		width: min(600px, calc(100vw - 32px));
		margin: 12vh auto auto;
		padding: 0;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--dialog-bg);
		color: var(--text-primary);
		box-shadow: var(--shadow-lg);
		overflow: hidden;
	}
	.palette::backdrop {
		/* With the value as written, for browsers whose ::backdrop does not inherit custom properties. */
		background: var(--scrim, oklch(0 0 0 / 0.25));
	}
	.bar {
		display: flex;
		align-items: center;
		border-bottom: var(--border-width) solid var(--border);
	}
	input {
		flex: 1;
		min-width: 0;
		width: 100%;
		height: 52px;
		padding: 0 var(--space-4);
		border: none;
		background: none;
		font-size: var(--text-lg);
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
		background: var(--surface-2);
		color: var(--text-primary);
	}
	/* Escape closes it on a desktop. */
	.close {
		display: none;
	}
	input:focus-visible {
		box-shadow: none;
	}
	ul {
		max-height: min(420px, 60vh);
		margin: 0;
		padding: var(--space-2);
		overflow-y: auto;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		color: var(--text-secondary);
		cursor: pointer;
	}
	/* A bar as well as the tint marks the chosen option. */
	li[aria-selected='true'] {
		box-shadow: inset 3px 0 0 var(--accent);
		background: var(--accent-soft);
		color: var(--text-primary);
	}
	.title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		color: var(--text-primary);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.hint {
		font-size: var(--text-xs);
	}
	.empty {
		cursor: default;
	}
	/* The search field's parts: as they are on a wider screen, with no glass. */
	.field {
		display: contents;
	}
	.glass {
		display: none;
	}
	/* A phone: the whole screen, as the Search tab, with the results
	   running down to the keyboard. */
	@media (max-width: 720px) {
		.palette[open] {
			display: flex;
			flex-direction: column;
			width: 100%;
			max-width: 100%;
			height: 100dvh;
			max-height: 100dvh;
			margin: 0;
			padding: env(safe-area-inset-top) 0 env(safe-area-inset-bottom);
			border: none;
			border-radius: 0;
		}
		/* A search screen: a rounded field with its glass, and Close beside it. */
		.bar {
			gap: var(--space-1);
			padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
		}
		.field {
			position: relative;
			display: flex;
			flex: 1;
			min-width: 0;
		}
		.glass {
			position: absolute;
			top: 50%;
			left: var(--space-3);
			display: grid;
			color: var(--text-secondary);
			transform: translateY(-50%);
			pointer-events: none;
		}
		input {
			height: var(--touch-target);
			padding: 0 var(--space-3) 0 calc(var(--space-3) + 18px + var(--space-2));
			border-radius: var(--radius-lg);
			background: var(--surface-2);
			font-size: var(--text-lg);
		}
		input:focus-visible {
			box-shadow: inset 0 0 0 2px var(--accent);
		}
		ul {
			flex: 1;
			max-height: none;
			padding: 0 0 var(--space-4);
		}
		.close {
			display: grid;
		}
		/* Results as a phone's list: an icon, the name, and what it is under it. */
		li {
			display: grid;
			grid-template-columns: auto minmax(0, 1fr);
			gap: 2px var(--space-4);
			align-content: center;
			min-height: 56px;
			padding: var(--space-2) var(--space-4);
			border-bottom: var(--border-width) solid var(--row-divider);
			border-radius: 0;
		}
		li > :global(svg) {
			grid-row: 1;
			align-self: center;
		}
		.title {
			font-size: var(--text-lg);
		}
		.hint {
			grid-column: 2;
			overflow: hidden;
			font-size: var(--text-sm);
			text-overflow: ellipsis;
			white-space: nowrap;
		}
		/* No keys on a phone. */
		.keys {
			display: none;
		}
		/* What Enter would run is marked only once something is typed. */
		ul:not(.typed) li[aria-selected='true'] {
			box-shadow: none;
			background: none;
		}
		li:active {
			background: var(--surface-2);
		}
		.empty {
			border-bottom: none;
		}
	}
</style>
