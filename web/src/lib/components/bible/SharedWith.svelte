<script lang="ts">
	// Which books and series use a bible. It belongs to one of them; the rest
	// use the same copy, so a change made from any of them is made for all.
	import { kindName, ownerName } from '../../pages';
	import { engine } from '../../sync/engine.svelte';
	import { useBible } from '../../sync/pages';
	import { usersOf, type Owner, type SpacePlace } from '../../sync/spaces';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';

	interface Props {
		ws: string;
		place: SpacePlace;
		onclose: () => void;
	}
	let { ws, place, onclose }: Props = $props();
	const uid = $props.id();

	const replica = $derived(engine.replica(ws));
	const same = (a: Owner, b: Owner) => a.kind === b.kind && a.id === b.id;
	const books = $derived(
		place.owner.kind === 'series' ? (replica?.seriesProjects(place.owner.id) ?? []) : []
	);
	// One in the trash still uses it, and shows again when it is restored.
	const users = $derived(
		(replica ? usersOf(replica, place.id) : []).filter(({ owner }) =>
			owner.kind === 'project' ? replica?.project(owner.id) : replica?.series(owner.id)
		)
	);
	/** Those that could use it and do not. */
	const others = $derived.by((): Owner[] => {
		if (!replica) return [];
		const uses = (o: Owner) => same(o, place.owner) || users.some((u) => same(u.owner, o));
		return [
			...replica.allSeries().map((s): Owner => ({ kind: 'series', id: s.id })),
			...replica
				.projects()
				// A book in a series has what its series has.
				.filter((p) => !p.seriesId || !uses({ kind: 'series', id: p.seriesId }))
				.map((p): Owner => ({ kind: 'project', id: p.id }))
		].filter((o) => !uses(o));
	});
	let chosen = $state('');

	async function set(owner: Owner, on: boolean) {
		if (!replica) return;
		const name = ownerName(replica, owner);
		await useBible(ws, place, owner, on);
		chosen = '';
		toasts.show(on ? `${name} now uses this compendium` : `${name} no longer uses this compendium`);
	}
	function add() {
		const owner = others.find((o) => o.id === chosen);
		if (owner) void set(owner, true);
	}
</script>

{#if replica}
	<Modal title="Books that use this compendium" wide {onclose} onsubmit={add}>
		<p>They all use the same copy. A change made from one shows in the others.</p>
		<ul>
			<li>
				<span class="name">{ownerName(replica, place.owner)}</span>
				<span class="how">Its own {kindName('bible', place.owner.kind).toLowerCase()}</span>
			</li>
			{#each books as p (p.id)}
				<li><span class="name">{p.name}</span><span class="how">In the series</span></li>
			{/each}
			{#each users as { linkId, owner } (linkId)}
				<li>
					<span class="name">{ownerName(replica, owner)}</span>
					<span class="how">{owner.kind === 'series' ? 'Series' : 'Book'}</span>
					<Button
						size="sm"
						aria-label={`Stop using it in ${ownerName(replica, owner)}`}
						onclick={() => void set(owner, false)}>Remove</Button
					>
				</li>
			{/each}
		</ul>
		{#if others.length}
			<div class="add">
				<label for="{uid}-other">Add a book or series</label>
				<select id="{uid}-other" bind:value={chosen}>
					<option value="">Choose one</option>
					{#each others as o (o.id)}
						<option value={o.id}
							>{ownerName(replica, o)}{o.kind === 'series' ? ' (series)' : ''}</option
						>
					{/each}
				</select>
				<Button type="submit" disabled={!chosen}>Add</Button>
			</div>
		{/if}
		{#snippet foot()}<Button onclick={onclose}>Close</Button>{/snippet}
	</Modal>
{/if}

<style>
	ul {
		max-height: 40vh;
		margin: 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 40px;
		border-bottom: var(--border-width) solid var(--border);
	}
	.name {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.how {
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	.add {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: var(--space-1) var(--space-2);
	}
	label {
		grid-column: 1 / -1;
		font-size: var(--text-sm);
		font-weight: 550;
	}
	select {
		min-height: max(var(--tap-min), 34px);
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--input-bg);
		color: var(--input-text);
	}
</style>
