<script lang="ts">
	// The subnotebooks and notes an import would make, each under what it goes into.
	import Folder from '@lucide/svelte/icons/folder';
	import FileText from '@lucide/svelte/icons/file-text';
	import Inbox from '@lucide/svelte/icons/inbox';
	import type { ImportLook } from '../../sync/exchange';
	import NameIcon from '../NameIcon.svelte';

	interface Props {
		look: ImportLook;
	}
	let { look }: Props = $props();
	const usual = { subnotebook: Folder, unfiled: Inbox, note: FileText };
	const said = { new: '', changed: 'changes', same: 'as it is' };
</script>

<ul>
	{#each look.tree as r, i (i)}
		<li class={r.kind} class:same={r.state === 'same'} style:--depth={Math.min(r.depth, 8)}>
			<NameIcon icon={r.icon} usual={usual[r.kind]} size={15} />
			<span>{r.name || 'Untitled'}</span>
			{#if said[r.state] && r.kind === 'note'}<small>{said[r.state]}</small>{/if}
		</li>
	{/each}
</ul>
{#if look.more}<p>And {look.more.toLocaleString('en-US')} more.</p>{/if}

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 28px;
		padding-left: calc(var(--depth) * 18px);
		font-size: var(--text-sm);
	}
	li > :global(svg) {
		flex: none;
		color: var(--text-secondary);
	}
	span {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.subnotebook span,
	.unfiled span {
		font-weight: 600;
	}
	.same span,
	small,
	p {
		color: var(--text-secondary);
	}
	small {
		flex: none;
		font-size: var(--text-xs);
	}
	p {
		margin: var(--space-2) 0 0;
		font-size: var(--text-sm);
	}
</style>
