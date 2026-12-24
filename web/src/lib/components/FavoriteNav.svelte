<script lang="ts">
	// The sidebar's favorites, there only once this person has one.
	import FileText from '@lucide/svelte/icons/file-text';
	import Notebook from '@lucide/svelte/icons/notebook';
	import { page } from '$app/state';
	import { favoriteActions, menu } from '../contextMenu.svelte';
	import { subnotebookColor } from '../subnotebookColor';
	import { noteHref, subnotebookHref } from '../notes';
	import { session } from '../session.svelte';
	import { atHand, moveFavorite } from '../sync/favorites';
	import NameIcon from './NameIcon.svelte';
	import NavSection from './NavSection.svelte';

	const ws = $derived(session.notebook?.id ?? '');
	const favorites = $derived(atHand(ws));
	const at = $derived(page.url.searchParams.get('note'));
</script>

{#if favorites.length}
	<NavSection
		id="favorites"
		title="Favorites"
		items={favorites}
		addLabel=""
		onmove={(id, by) => moveFavorite(ws, id, by)}
	>
		{#snippet row(f, keys)}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- they resolve it -->
			{#if f.note}
				<a
					href={noteHref(f.note)}
					{...keys}
					use:menu={favoriteActions(ws, f.id)}
					aria-current={at === f.id ? 'page' : undefined}
					><NameIcon icon={f.note.icon} usual={FileText} /><span class="name">{f.name}</span></a
				>
			{:else if f.subnotebook}
				{@const href = subnotebookHref(f.id)}
				<a
					{href}
					{...keys}
					use:menu={favoriteActions(ws, f.id)}
					aria-current={page.url.pathname === href && !at ? 'page' : undefined}
					><NameIcon
						icon={f.subnotebook.icon}
						usual={Notebook}
						color={`var(--palette-${subnotebookColor(f.subnotebook.color)})`}
					/><span class="name">{f.name}</span></a
				>
			{/if}
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{/snippet}
	</NavSection>
{/if}
