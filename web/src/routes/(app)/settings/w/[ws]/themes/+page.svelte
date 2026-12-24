<script lang="ts">
	import { settingsNotebook } from '#lib/settingsNotebook.svelte.js';
	import { part } from '#lib/part.js';
	// The notebook's themes load apart, so Settings stays small for everyone else.
	const ws = $derived(settingsNotebook());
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
	{#await part(() => import('#lib/components/themes/NotebookThemes.svelte')) then { default: NotebookThemes }}
		<NotebookThemes ws={ws.id} />
	{/await}
{/if}
