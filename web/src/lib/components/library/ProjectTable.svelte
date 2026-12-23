<script lang="ts">
	// Projects as a list: title, type, status, length, and when each was last
	// edited. On a phone each row stacks, without the column headings.
	import { resolve } from '$app/paths';
	import { TYPE_NAMES } from '../../book/names';
	import { wordsLabel } from '../../book/words';
	import { menu, projectActions } from '../../contextMenu.svelte';
	import type { Project } from '../../sync/entities';
	import { relative } from '../../time';
	import { TYPE_ICONS } from '../../book/icons';
	import StatusChip from './StatusChip.svelte';

	interface Props {
		ws: string;
		projects: Project[];
		label: string;
		wordsIn: (projectId: string) => number;
		editedAt: (projectId: string) => string;
		/** The series each is in, for a list of them all. */
		seriesOf?: (project: Project) => string;
	}

	let { ws, projects, label, wordsIn, editedAt, seriesOf }: Props = $props();
</script>

<table aria-label={label}>
	<thead>
		<tr>
			<th scope="col">Title</th>
			{#if seriesOf}<th scope="col">Series</th>{/if}
			<th scope="col">Type</th>
			<th scope="col">Status</th>
			<th scope="col">Length</th>
			<th scope="col">Edited</th>
		</tr>
	</thead>
	<tbody>
		{#each projects as p (p.id)}
			{@const Icon = TYPE_ICONS[p.type]}
			<tr use:menu={projectActions(ws, p.id)} data-project={p.id}>
				<th scope="row">
					<a href={resolve('/(app)/projects/[id]', { id: p.id })}
						><Icon size={16} /><span>{p.name}</span></a
					>
				</th>
				{#if seriesOf}<td class="series">{seriesOf(p)}</td>{/if}
				<td>{TYPE_NAMES[p.type]}</td>
				<td class="chip"><StatusChip status={p.status} /></td>
				<td class="tabular">{wordsLabel(wordsIn(p.id))}</td>
				<td class="edited">{relative(editedAt(p.id))}</td>
			</tr>
		{/each}
	</tbody>
</table>

<style>
	table {
		width: 100%;
		border-collapse: collapse;
	}
	th,
	td {
		height: calc(44px * var(--control-scale));
		padding: 0 var(--space-3);
		border-bottom: var(--border-width) solid var(--row-divider);
		text-align: left;
	}
	thead th {
		height: calc(36px * var(--control-scale));
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 550;
	}
	tbody tr {
		position: relative;
	}
	tbody tr:hover {
		background: var(--row-hover-bg);
	}
	tbody th {
		font-weight: 600;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		overflow-wrap: anywhere;
	}
	/* The whole row opens the project; the link is what has focus. */
	a::after {
		content: '';
		position: absolute;
		inset: 0;
	}
	a:focus-visible {
		outline: none;
		box-shadow: none;
	}
	a:focus-visible::after {
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	a > :global(svg) {
		flex: none;
		color: var(--text-muted);
	}
	td {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	@media (max-width: 720px) {
		thead {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
		table,
		tbody {
			display: block;
		}
		tr {
			display: flex;
			flex-wrap: wrap;
			align-items: center;
			gap: var(--space-1) var(--space-3);
			padding: var(--space-3) 0;
			border-bottom: var(--border-width) solid var(--row-divider);
		}
		tbody th {
			flex: 1 0 100%;
		}
		th,
		td {
			height: auto;
			padding: 0;
			border: none;
		}
		.series:empty {
			display: none;
		}
	}
</style>
