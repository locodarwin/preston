<script module lang="ts">
	/** The tag whose page takes the focus as it opens, for a change has just led to it. */
	let arriving = '';
</script>

<script lang="ts">
	// One tag: what it is in, the tags in it, the notes that have it or one of those, and
	// what can be done with it on all of them at once, the templates that have it too.
	import FileText from '@lucide/svelte/icons/file-text';
	import Tag from '@lucide/svelte/icons/tag';
	import { tick } from 'svelte';
	import { Growing } from '../../growing.svelte';
	import { noteHref, noteTitle, tagHref, whereIs } from '../../notes';
	import { engine } from '../../sync/engine.svelte';
	import { doPlan, howMany, mayTag, type TagPlan } from '../../sync/tags';
	import { isInside, sameTag, tagKey } from '../../tags';
	import { inTree } from '../../tagWords';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import EmptyState from '../EmptyState.svelte';
	import NameIcon from '../NameIcon.svelte';
	import TagChange from './TagChange.svelte';

	interface Props {
		ws: string;
		tag: string;
		/** Goes to another tag's page in place of this one. */
		go: (tag: string) => unknown;
	}
	let { ws, tag, go }: Props = $props();

	const replica = $derived(engine.replica(ws)!);
	const tags = $derived(replica.tags());
	const here = $derived(tags.get(tagKey(tag)));
	/** As the notes write it, whatever the address does. */
	const name = $derived(here?.tag ?? tag);
	const above = $derived(
		name
			.split('/')
			.slice(0, -1)
			.map((part, i, parts) => ({ part, tag: [...parts.slice(0, i), part].join('/') }))
	);
	const inside = $derived(
		inTree([...tags.values()].filter((t) => t !== here && isInside(t.tag, name)))
	);
	const notes = $derived(
		replica
			.taggedNotes()
			.filter((n) => n.tags.some((t) => isInside(t, name)))
			.map((note) => ({
				note,
				title: noteTitle(note),
				// Which of those inside it has brought it here.
				by: note.tags.filter((t) => isInside(t, name) && !sameTag(t, name))
			}))
			.sort((a, b) => a.title.localeCompare(b.title, 'en-US', { numeric: true }))
	);
	const growing = new Growing(() => notes.length);
	const templates = $derived(
		replica
			.templates()
			.filter((t) => t.tags.some((x) => isInside(x, name)))
			.map((t) => t.name)
	);

	/** Whether a change of it would change anything. */
	const may = $derived(templates.length > 0 || notes.some((n) => mayTag(ws, n.note)));

	let heading = $state<HTMLElement>();
	$effect(() => {
		if (!heading || arriving !== tagKey(tag)) return;
		arriving = '';
		heading.focus();
	});
	async function goOn(to: string) {
		arriving = tagKey(to);
		await go(to);
		// The address may have had those capitals already, and then nothing opened.
		if (arriving !== tagKey(to)) return;
		arriving = '';
		heading?.focus();
	}
	/** What had the focus went: a dialog's opener, or the Undo of a message. */
	const refocus = () =>
		void tick().then(() => {
			const now = document.activeElement;
			if (!now || now === document.body || !now.isConnected) heading?.focus();
		});

	let asking = $state<'rename' | 'merge' | 'off' | null>(null);
	function run(plan: TagPlan) {
		asking = null;
		const step = doPlan(ws, plan);
		const what = !plan.to
			? `Took #${plan.from} off`
			: plan.merges
				? `Merged #${plan.from} into #${plan.to} on`
				: `Renamed #${plan.from} to #${plan.to} on`;
		const said = (refused = 0) => {
			const kept = plan.kept + refused;
			const left = kept ? `. ${howMany(kept)} ${kept === 1 ? 'was' : 'were'} left as before` : '';
			return `${what} ${howMany(step.changed - refused, plan.templates.size)}${left}`;
		};
		const id = toasts.show(said(), {
			onundo: () => void step.undo().then((ok) => (ok && plan.to ? back(plan) : refocus()))
		});
		// One that was locked on another device meanwhile is refused as it is sent, when this
		// page may be gone: it is heard for as long as the message is there.
		void step.done.then(() => {
			let told = 0;
			const stop = $effect.root(() => {
				$effect(() => {
					if (!toasts.items.some((t) => t.id === id)) return stop();
					const refused = step.refused();
					if (refused === told) return;
					told = refused;
					if (refused === step.changed && !plan.templates.size) toasts.dismiss(id);
					else toasts.change(id, said(refused));
				});
			});
		});
		if (plan.to) void goOn(plan.to);
		// Its button may have gone with the last note it was for.
		else void tick().then(() => heading?.focus());
	}
	/** After an undo, from the page it went to: only if that is still the one shown. */
	const back = (plan: TagPlan) => {
		if (location.pathname === tagHref(plan.to)) void goOn(plan.from);
	};
</script>

<header class="page">
	<h1 tabindex="-1" bind:this={heading}>#{name}</h1>
</header>
<div class="top">
	<!-- eslint-disable svelte/no-navigation-without-resolve -- tagHref resolves it -->
	<nav aria-label="Where this tag is">
		<a href={tagHref()}>Tags</a>
		{#each above as a (a.tag)}
			<span aria-hidden="true">/</span>
			<a href={tagHref(a.tag)}>{a.part}</a>
		{/each}
		<span aria-hidden="true">/</span>
		<span aria-current="page">{name.split('/').at(-1)}</span>
	</nav>
	{#if may}
		<div class="do">
			<Button size="sm" onclick={() => (asking = 'rename')}>Rename…</Button>
			{#if tags.size > inside.length + 1}
				<Button size="sm" onclick={() => (asking = 'merge')}>Merge into…</Button>
			{/if}
			<Button size="sm" onclick={() => (asking = 'off')}>Take off all notes…</Button>
		</div>
	{/if}
</div>
{#if inside.length}
	<section class="inside" aria-label="Tags in it">
		<ul>
			{#each inside as t (t.key)}
				<li>
					<a href={tagHref(t.tag)}
						><Tag size={12} />{t.tag.split('/').slice(name.split('/').length).join('/')}<span
							class="count"
							>{t.notes.toLocaleString('en-US')}<span class="visually-hidden"
								>{t.notes === 1 ? ' note' : ' notes'}</span
							></span
						></a
					>
				</li>
			{/each}
		</ul>
	</section>
{/if}
{#if templates.length}
	<p class="starts">
		New notes start with it from {templates.length === 1 ? 'the template' : 'the templates'}
		{new Intl.ListFormat('en-US').format(templates)}.
	</p>
{/if}
{#if notes.length}
	<h2>{howMany(notes.length)}</h2>
	<ul class="notes" aria-label={`Notes with #${name}`}>
		{#each notes.slice(0, growing.limit) as n (n.note.id)}
			<li>
				<a href={noteHref(n.note)}>
					<NameIcon icon={n.note.icon} usual={FileText} />
					<span class="title">{n.title}</span>
					{#if n.by.length}<span class="by">{n.by.map((t) => `#${t}`).join(' ')}</span>{/if}
					<span class="where">{whereIs(replica, n.note)}</span>
				</a>
			</li>
		{/each}
	</ul>
	<div use:growing.more></div>
{:else}
	<EmptyState
		title={`No note has #${name}`}
		hint="A tag is there while a note or a template has it."
	/>
{/if}
<!-- eslint-enable svelte/no-navigation-without-resolve -->

{#if asking}
	<TagChange {ws} tag={name} how={asking} onclose={() => (asking = null)} onchange={run} />
{/if}

<style>
	h1 {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2) var(--space-4);
		padding: var(--space-3) var(--space-5);
	}
	nav {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1);
		min-width: 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	nav a {
		display: inline-flex;
		align-items: center;
		min-height: max(var(--tap-min), 24px);
		color: var(--accent-text);
	}
	nav a:hover {
		text-decoration: underline;
	}
	.do {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.inside {
		padding: 0 var(--space-5) var(--space-3);
	}
	.inside ul {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		max-height: 30vh;
		overflow-y: auto;
	}
	.inside a {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-height: max(var(--tap-min), 24px);
		padding: 0 var(--space-2);
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 550;
		overflow-wrap: anywhere;
	}
	.inside a:hover {
		color: var(--text-primary);
	}
	.count {
		margin-left: var(--space-1);
		font-weight: 400;
	}
	.starts {
		margin: 0;
		padding: 0 var(--space-5) var(--space-3);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	h2 {
		margin: 0;
		padding: var(--space-2) var(--space-5);
		border-bottom: var(--border-width) solid var(--row-divider);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 600;
	}
	.notes a {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: max(var(--tap-min), var(--row-height));
		padding: var(--pad-y) var(--space-5);
		border-bottom: var(--border-width) solid var(--row-divider);
	}
	.notes a:hover {
		background: var(--row-hover-bg);
	}
	.notes a:focus-visible {
		outline-offset: -2px;
	}
	.notes a > :global(svg) {
		flex: none;
		color: var(--text-secondary);
	}
	.title {
		flex: 1;
		min-width: 0;
		font-weight: 550;
		overflow-wrap: anywhere;
	}
	.by,
	.where {
		color: var(--text-secondary);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	.by {
		font-size: var(--text-xs);
	}
	@media (max-width: 720px) {
		.top,
		.inside,
		.starts,
		h2,
		.notes a {
			padding-right: var(--space-4);
			padding-left: var(--space-4);
		}
		.do > :global(.button) {
			height: var(--touch-target);
			font-size: var(--text-md);
		}
		.notes a {
			display: grid;
			grid-template-columns: auto minmax(0, 1fr);
			gap: 0 var(--space-3);
			padding-top: var(--space-2);
			padding-bottom: var(--space-2);
		}
		.by,
		.where {
			grid-column: 2;
		}
	}
</style>
