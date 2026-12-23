<script lang="ts">
	import { settingsLibrary } from '#lib/settingsLibrary.svelte.js';
	// The library's themes load apart, so Settings stays small for everyone else.
	const ws = $derived(settingsLibrary());
</script>

<svelte:head><title>Notebook themes · Preston</title></svelte:head>

{#if ws?.isPersonal}
	<section>
		<h2>Notebook themes</h2>
		<p class="hint">
			A shared notebook can offer themes to everyone in it. My Notebook has none; your own themes
			are in Appearance.
		</p>
	</section>
{:else if ws}
	{#await import('#lib/components/themes/LibraryThemes.svelte') then { default: LibraryThemes }}
		<LibraryThemes ws={ws.id} />
	{/await}
{/if}
