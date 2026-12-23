<script lang="ts">
	import DatePreferences from '#lib/components/DatePreferences.svelte';
	import { preferences } from '#lib/preferences.svelte.js';
	import { session } from '#lib/session.svelte.js';
</script>

<svelte:head><title>Preferences · Preston</title></svelte:head>

{#if !session.local}
	<p class="hint">These follow you to every device you sign in on.</p>
{/if}

<section class="half">
	<h2>Dates and times</h2>
	<DatePreferences value={preferences.current} onchange={(change) => preferences.set(change)} />
</section>
