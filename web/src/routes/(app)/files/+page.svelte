<script lang="ts">
	// Notebook Files: the notebook's own folders and files, and Subnotebooks,
	// a folder per subnotebook, which is that subnotebook's Files tab too. Where it
	// is and the file open are in the address: ?folder=<id> and ?file=<id>.
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { pagePart } from '#lib/pagePart.js';
	import { session } from '#lib/session.svelte.js';

	const ws = $derived(session.notebook?.id ?? '');

	function go(to: { folder?: string | null; file?: string | null }) {
		const u = new URL(page.url.href);
		for (const [key, value] of Object.entries(to)) {
			if (value) u.searchParams.set(key, value);
			else u.searchParams.delete(key);
		}
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same page, new query
		return goto(u, { reset: false });
	}
</script>

<svelte:head><title>Files · Preston</title></svelte:head>

{#if ws}
	<div class="frame" data-screen>
		{#await pagePart(() => import('#lib/components/files/Files.svelte')) then { default: Files }}
			<Files
				{ws}
				subnotebookId={null}
				folder={page.url.searchParams.get('folder')}
				file={page.url.searchParams.get('file')}
				{go}
			/>
		{/await}
	</div>
{/if}

<style>
	/* One screen tall, less what the layout puts over it. */
	.frame {
		height: calc(100% - var(--above, 0px));
		min-height: 0;
		overflow-y: auto;
	}
</style>
