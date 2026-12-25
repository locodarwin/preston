<script lang="ts">
	import { part } from '#lib/part.js';
</script>

<svelte:head><title>Voice to text · Preston</title></svelte:head>

{#await part(() => import('#lib/components/settings/VoiceToText.svelte')) then { default: VoiceToText }}
	<VoiceToText />
{/await}
