<script lang="ts">
	// What links to a note: the notes holding a link to it, worked out on the
	// device from what they say, so it shows offline too.
	import FileText from '@lucide/svelte/icons/file-text';
	import { engine } from '../../sync/engine.svelte';
	import { noteHref, noteTitle } from '../../notes';

	interface Props {
		ws: string;
		/** The note linked to. */
		id: string;
		/** Just the list, under a heading from elsewhere (a panel's). */
		bare?: boolean;
	}

	let { ws, id, bare = false }: Props = $props();
	const replica = $derived(engine.replica(ws));
	const from = $derived(replica?.linkedFrom(id) ?? []);

	// Where the note is named without a link is looked for once the end of it is near.
	let isNear = $state(false);
	function near(node: HTMLElement) {
		if (typeof IntersectionObserver === 'undefined') return void (isNear = true);
		const seen = new IntersectionObserver((all) => {
			if (all.some((e) => e.isIntersecting)) isNear = true;
		});
		seen.observe(node);
		return { destroy: () => seen.disconnect() };
	}
</script>

{#snippet list()}
	<ul>
		{#each from as p (p.id)}
			<li>
				<FileText size={14} aria-hidden="true" />
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it -->
				<a href={noteHref(p)}>{noteTitle(p)}</a>
			</li>
		{/each}
	</ul>
{/snippet}

{#if from.length}
	{#if bare}
		{@render list()}
	{:else}
		<section class="linked" aria-labelledby={`linked-${id}`}>
			<h2 id={`linked-${id}`}>Linked from</h2>
			{@render list()}
		</section>
	{/if}
{/if}
{#if !bare}
	<div use:near></div>
	{#if isNear}
		{#await import('./Unlinked.svelte') then { default: Unlinked }}
			{#key id}<Unlinked {ws} {id} />{/key}
		{:catch}
			<!-- It is not on this device yet. -->
		{/await}
	{/if}
{/if}

<style>
	.linked {
		display: grid;
		gap: var(--space-2);
	}
	h2 {
		font-size: var(--text-sm);
		font-weight: 600;
		color: var(--text-secondary);
	}
	ul {
		display: grid;
		gap: var(--space-1);
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 24px);
		color: var(--text-secondary);
	}
	a {
		color: var(--accent-text);
		text-decoration: underline;
	}
	/* On a phone, under a note: a list of rows, each opening what links here. */
	@media (max-width: 720px) {
		.linked {
			gap: var(--space-1);
			margin-top: var(--space-6);
		}
		.linked ul {
			gap: 0;
			border-top: var(--border-width) solid var(--border);
		}
		.linked li {
			position: relative;
			gap: var(--space-3);
			min-height: 56px;
			border-bottom: var(--border-width) solid var(--border);
		}
		.linked a {
			flex: 1;
			align-self: stretch;
			display: flex;
			align-items: center;
			min-width: 0;
			padding-right: var(--space-6);
			color: var(--text-primary);
			font-size: var(--text-lg);
			text-decoration: none;
		}
		/* A chevron: it opens. */
		.linked li::after {
			content: '';
			position: absolute;
			right: var(--space-2);
			width: 8px;
			height: 8px;
			border-top: 2px solid var(--text-muted);
			border-right: 2px solid var(--text-muted);
			transform: rotate(45deg);
			pointer-events: none;
		}
	}
</style>
