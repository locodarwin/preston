<script lang="ts">
	import RecoveredList from '#lib/recovered/RecoveredList.svelte';
	import { session } from '#lib/session.svelte.js';
</script>

<svelte:head><title>Recovered text · Preston</title></svelte:head>

<header class="page"><h1>Recovered text</h1></header>
{#if session.user}<RecoveredList user={session.user.id} />{/if}
