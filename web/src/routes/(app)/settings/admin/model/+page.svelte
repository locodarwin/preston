<script lang="ts">
	// Settings, Admin, Language model: where it is, and trying it.
	import { session } from '#lib/session.svelte.js';
	import { part } from '#lib/part.js';
</script>

<svelte:head><title>Language model · Admin · Preston</title></svelte:head>

{#if !session.user?.isInstanceAdmin}
	<section>
		<h2>Admin</h2>
		<p class="hint">Only an admin of this Preston can see this page.</p>
	</section>
{:else}
	{#await part(() => import('#lib/components/admin/LanguageModel.svelte')) then { default: LanguageModel }}
		<LanguageModel />
	{/await}
{/if}
