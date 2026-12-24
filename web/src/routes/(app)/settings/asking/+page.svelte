<script lang="ts">
	import { part } from '#lib/part.js';
</script>

<svelte:head><title>Ask your notes · Preston</title></svelte:head>

{#await part(() => import('#lib/components/ask/AskSettings.svelte')) then { default: AskSettings }}
	<AskSettings />
{/await}
