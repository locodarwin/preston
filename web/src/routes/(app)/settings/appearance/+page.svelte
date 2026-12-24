<script lang="ts">
	import AppearanceControls from '#lib/components/AppearanceControls.svelte';
	import { part } from '#lib/part.js';
	// The theme manager loads apart, so Settings stays small for everyone else.
</script>

<svelte:head><title>Appearance · Preston</title></svelte:head>

<section>
	<h2>Appearance</h2>
	<AppearanceControls />
</section>

{#await part(() => import('#lib/components/themes/ThemeManager.svelte')) then { default: ThemeManager }}
	<ThemeManager />
{/await}
