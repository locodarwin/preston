<script lang="ts">
	// Where a phone sends what is shared to Preston (lib/shared.ts). It opens as a quick
	// note over Unfiled, where it is kept, and this address goes, so that going back or
	// loading again doesn't make it twice.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { quickNotes } from '#lib/quickNote.svelte.js';
	import { givenIn } from '#lib/shared.js';

	onMount(async () => {
		const given = givenIn(page.url.searchParams);
		await goto(resolve('/(app)/unfiled'), { replaceState: true });
		if (given) quickNotes.asked = given;
	});
</script>

<svelte:head><title>Preston</title></svelte:head>
