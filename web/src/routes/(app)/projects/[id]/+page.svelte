<script lang="ts">
	// A project: its pages, at the one open (?page=<id>), and its files
	// (?tab=files). On a phone the list and what is open take the screen in turn.
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { MediaQuery } from 'svelte/reactivity';
	import Button from '#lib/components/Button.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import MoreButton from '#lib/components/MoreButton.svelte';
	import PlaceHead from '#lib/components/PlaceHead.svelte';
	import ProjectTabs from '#lib/components/ProjectTabs.svelte';
	import { projectActions } from '#lib/contextMenu.svelte.js';
	import { archiveProject } from '#lib/menus.js';
	import { pagePart } from '#lib/pagePart.js';
	import { mayEdit, mayRun } from '#lib/projectRole.js';
	import { session } from '#lib/session.svelte.js';
	import { restoreProject } from '#lib/sync/restoreProject.js';
	import { engine } from '#lib/sync/engine.svelte.js';

	const phone = new MediaQuery('max-width: 720px');
	const ws = $derived(session.library?.id ?? '');
	const project = $derived(engine.replica(ws)?.anyProject(page.params.id ?? ''));
	const tab = $derived(page.url.searchParams.get('tab') === 'files' ? 'files' : 'pages');
	const asked = $derived(page.url.searchParams.get('page'));
	const template = $derived(page.url.searchParams.get('template'));
	/** Nobody else is in My Notebook. Who is in a private project only the server knows. */
	const only = $derived.by(() => {
		if (session.local || !project) return '';
		return session.library?.isPersonal ? 'Only you' : project.private ? 'Private' : '';
	});
	/** A page open on a phone has the screen, with its own way back to the list. */
	const reading = $derived(phone.current && tab === 'pages' && !!(asked || template));

	/** Goes elsewhere in the project, by its address. */
	function go(to: Record<string, string | null>, replace = false) {
		const u = new URL(page.url.href);
		for (const [key, value] of Object.entries(to))
			if (value) u.searchParams.set(key, value);
			else u.searchParams.delete(key);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same page, new query
		return goto(u, { reset: false, replace });
	}
</script>

<svelte:head><title>{project?.name ?? 'Subnotebook'} · Preston</title></svelte:head>

{#snippet tabs()}<ProjectTabs label="Parts of this subnotebook" current={tab} />{/snippet}

{#if project && project.deletedAt}
	<EmptyState page title="This subnotebook is in the trash" hint="Restore it to open it again." />
	{#if mayRun(ws, project.id)}
		<p class="restore">
			<Button onclick={() => void restoreProject(ws, project.id)}>Restore</Button>
		</p>
	{/if}
{:else if project}
	<div class="project" data-screen>
		{#if !reading}
			<PlaceHead
				title={project.name}
				phone={phone.current}
				{only}
				menuOf={projectActions(ws, project.id)}
				{tabs}
			>
				{#snippet tools()}
					<MoreButton
						class="more"
						label="More for this subnotebook"
						menu={projectActions(ws, project.id)}
						omit={['open', 'up', 'down']}
					/>
				{/snippet}
			</PlaceHead>
		{/if}
		{#if project.archivedAt}
			<p class="notice" role="status">
				This subnotebook is archived.
				{#if mayEdit(ws, project.id)}<Button
						size="sm"
						onclick={() => void archiveProject(ws, project, false)}>Take it out</Button
					>{/if}
			</p>
		{/if}
		<div class="body">
			{#if tab === 'files'}
				{#await pagePart(() => import('#lib/components/files/Files.svelte')) then { default: Files }}
					<div class="files">
						<Files
							{ws}
							projectId={project.id}
							folder={page.url.searchParams.get('folder')}
							file={page.url.searchParams.get('file')}
							heading="h2"
							go={(to) => go({ tab: 'files', ...to })}
						/>
					</div>
				{/await}
			{:else}
				{#await pagePart(() => import('#lib/components/notes/Notes.svelte')) then { default: Notes }}
					{#key project.id}
						<Notes {ws} projectId={project.id} pageId={asked} {template} {go} />
					{/key}
				{/await}
			{/if}
		</div>
	</div>
{:else if engine.hasCopy(ws)}
	<EmptyState
		page
		title="Subnotebook not found"
		hint="It may have been deleted, or not be shared with you."
	/>
{/if}

<style>
	/* One screen tall, less what the layout puts over it. */
	.project {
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
	/* The pages and the files fill it. */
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
