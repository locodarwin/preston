<script lang="ts">
	// A subnotebook: its notes, at the one open (?note=<id>), those as a table
	// (?tab=table), and its files (?tab=files). On a phone the list and what is open take the screen in turn.
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { MediaQuery } from 'svelte/reactivity';
	import Button from '#lib/components/Button.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import MoreButton from '#lib/components/MoreButton.svelte';
	import PlaceHead from '#lib/components/PlaceHead.svelte';
	import SubnotebookTabs from '#lib/components/SubnotebookTabs.svelte';
	import { subnotebookActions } from '#lib/contextMenu.svelte.js';
	import { isDailyHome } from '#lib/daily/where.js';
	import { dayHref } from '#lib/notes.js';
	import { noteByItself } from '#lib/noteWindow.js';
	import { pagePart } from '#lib/pagePart.js';
	import { mayEdit, mayRun } from '#lib/subnotebookRole.js';
	import { session } from '#lib/session.svelte.js';
	import { restoreSubnotebook } from '#lib/sync/restoreSubnotebook.js';
	import { engine } from '#lib/sync/engine.svelte.js';

	const phone = new MediaQuery('max-width: 720px');
	const ws = $derived(session.notebook?.id ?? '');
	const subnotebook = $derived(engine.replica(ws)?.anySubnotebook(page.params.id ?? ''));
	const tab = $derived.by(() => {
		const asked = page.url.searchParams.get('tab');
		return asked === 'files' || asked === 'table' ? asked : 'notes';
	});
	const asked = $derived(page.url.searchParams.get('note'));
	const template = $derived(page.url.searchParams.get('template'));
	/** Nobody else is in My Notebook. Who is in a private subnotebook only the server knows. */
	const only = $derived.by(() => {
		if (session.local || !subnotebook) return '';
		return session.notebook?.isPersonal ? 'Only you' : subnotebook.private ? 'Private' : '';
	});
	/** A note open on a phone has the screen, with its own way back to the list, and is what the page is about. */
	const reading = $derived(
		(phone.current && tab === 'notes' && !!(asked || template)) || noteByItself()
	);

	/**
	 * The subnotebook that this person's daily notes are in has a page of its own, but for its
	 * files. Nothing is drawn here on the way there: it would be gone as it comes.
	 */
	const daily = $derived.by(() => {
		if (!subnotebook || subnotebook.deletedAt || tab !== 'notes' || template) return null;
		if (!isDailyHome(ws, subnotebook.id)) return null;
		const day = engine.replica(ws)?.note(asked ?? '')?.day ?? null;
		// With what a notification or a link to a heading points at.
		const thread = asked && page.url.searchParams.get('thread');
		const on = thread ? `&thread=${encodeURIComponent(thread)}` : '';
		return dayHref(day, asked) + on + page.url.hash;
	});
	$effect(() => {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- dayHref resolves it
		if (daily) void goto(daily, { replace: true });
	});

	/** Goes elsewhere in the subnotebook, by its address. */
	function go(to: Record<string, string | null>, replace = false) {
		const u = new URL(page.url.href);
		for (const [key, value] of Object.entries(to))
			if (value) u.searchParams.set(key, value);
			else u.searchParams.delete(key);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same page, new query
		return goto(u, { reset: false, replace });
	}
</script>

<svelte:head><title>{subnotebook?.name ?? 'Subnotebook'} · Preston</title></svelte:head>

{#snippet tabs()}<SubnotebookTabs label="Parts of this subnotebook" current={tab} />{/snippet}

{#if subnotebook && subnotebook.deletedAt}
	<EmptyState page title="This subnotebook is in the trash" hint="Restore it to open it again." />
	{#if mayRun(ws, subnotebook.id)}
		<p class="restore">
			<Button onclick={() => void restoreSubnotebook(ws, subnotebook.id)}>Restore</Button>
		</p>
	{/if}
{:else if subnotebook && !daily}
	<div class="subnotebook" data-screen>
		{#if !reading}
			<PlaceHead
				title={subnotebook.name}
				phone={phone.current}
				{only}
				menuOf={subnotebookActions(ws, subnotebook.id)}
				{tabs}
			>
				{#snippet tools()}
					<MoreButton
						class="more"
						label="More for this subnotebook"
						menu={subnotebookActions(ws, subnotebook.id)}
						omit={['open', 'up', 'down']}
					/>
				{/snippet}
			</PlaceHead>
		{/if}
		{#if subnotebook.archivedAt}
			<p class="notice" role="status">
				This subnotebook is archived.
				{#if mayEdit(ws, subnotebook.id)}<Button
						size="sm"
						onclick={() =>
							void import('#lib/menus.js').then((m) =>
								m.archiveSubnotebook(ws, subnotebook, false)
							)}>Take it out</Button
					>{/if}
			</p>
		{/if}
		<div class="body">
			{#if tab === 'files'}
				{#await pagePart(() => import('#lib/components/files/Files.svelte')) then { default: Files }}
					<div class="files">
						<Files
							{ws}
							subnotebookId={subnotebook.id}
							folder={page.url.searchParams.get('folder')}
							file={page.url.searchParams.get('file')}
							heading="h2"
							go={(to) => go({ tab: 'files', ...to })}
						/>
					</div>
				{/await}
			{:else if tab === 'table'}
				{#await pagePart(() => import('#lib/components/notes/NoteTable.svelte')) then { default: NoteTable }}
					{#key subnotebook.id}<NoteTable {ws} subnotebookId={subnotebook.id} />{/key}
				{/await}
			{:else}
				{#await pagePart(() => import('#lib/components/notes/Notes.svelte')) then { default: Notes }}
					{#key subnotebook.id}
						<Notes
							{ws}
							subnotebookId={subnotebook.id}
							noteId={asked}
							{template}
							heading={reading ? 'h1' : 'h2'}
							{go}
						/>
					{/key}
				{/await}
			{/if}
		</div>
	</div>
{:else if !subnotebook && engine.hasCopy(ws)}
	<EmptyState
		page
		title="Subnotebook not found"
		hint="It may have been deleted, or not be shared with you."
	/>
{/if}

<style>
	/* One screen tall, less what the layout puts over it. */
	.subnotebook {
		display: flex;
		flex-direction: column;
		height: calc(100% - var(--above, 0px));
		min-height: 0;
	}
	.notice {
		display: flex;
		flex: none;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-4);
		border-bottom: var(--border-width) solid var(--border);
		background: var(--surface-2);
		font-size: var(--text-sm);
	}
	.body {
		display: flex;
		flex: 1;
		min-height: 0;
	}
	/* The notes and the files fill it. */
	.body > :global(*) {
		flex: 1;
		min-width: 0;
	}
	.files {
		overflow-y: auto;
	}
	.restore {
		display: flex;
		justify-content: center;
		margin-top: -18vh;
	}
</style>
