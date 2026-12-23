<script lang="ts">
	// Where to move folders and files: Notebook Files and its folders, and
	// each subnotebook's files and theirs; on a subnotebook's Files tab, that
	// subnotebook's alone. A folder can't go inside itself.
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import type { FilesPlace, Item } from '../../sync/files';
	import Button from '../Button.svelte';
	import FolderIcon from './FolderIcon.svelte';
	import Modal from './Modal.svelte';

	interface Props {
		ws: string;
		items: Item[];
		/** The subnotebook whose Files tab this is: moves there stay in it. */
		subnotebookId: string | null;
		onclose: () => void;
		onmove: (to: FilesPlace) => void;
	}

	let { ws, items, subnotebookId, onclose, onmove }: Props = $props();
	const uid = $props.id();
	const replica = $derived(engine.replica(ws));
	const guest = $derived(session.notebook?.role === 'guest');
	const moved = $derived(new Set(items.filter((i) => i.kind === 'folder').map((i) => i.id)));

	interface Spot {
		key: string;
		name: string;
		depth: number;
		subnotebook: boolean;
		to: FilesPlace;
	}

	const spots = $derived.by((): Spot[] => {
		const r = replica;
		if (!r) return [];
		const out: Spot[] = [];
		const walk = (p: string | null, folder: string | null, depth: number) => {
			for (const f of r.folders(p, folder)) {
				if (moved.has(f.id)) continue;
				out.push({
					key: f.id,
					name: f.name,
					depth,
					subnotebook: false,
					to: { subnotebookId: p, folderId: f.id }
				});
				walk(p, f.id, depth + 1);
			}
		};
		const subnotebook = (id: string, name: string, depth: number) => {
			out.push({
				key: `p.${id}`,
				name,
				depth,
				subnotebook: true,
				to: { subnotebookId: id, folderId: null }
			});
			walk(id, null, depth + 1);
		};
		const own = subnotebookId ? r.subnotebook(subnotebookId) : undefined;
		if (own) {
			subnotebook(own.id, own.name, 0);
			return out;
		}
		if (!guest) {
			out.push({
				key: 'top',
				name: 'Notebook Files',
				depth: 0,
				subnotebook: false,
				to: { subnotebookId: null, folderId: null }
			});
			walk(null, null, 1);
		}
		for (const p of r.subnotebooks())
			if (p.id !== subnotebookId) subnotebook(p.id, p.name, guest ? 0 : 1);
		return out;
	});

	let chosen = $state('');
	const spot = $derived(spots.find((s) => s.key === chosen));
	const what = $derived(
		items.length === 1
			? ((items[0].kind === 'file'
					? replica?.file(items[0].id)?.name
					: replica?.folder(items[0].id)?.name) ?? 'it')
			: `${items.length} items`
	);
</script>

<Modal title={`Move ${what}`} wide {onclose} onsubmit={() => spot && onmove(spot.to)}>
	<fieldset class="spots">
		<legend class="visually-hidden">Where to</legend>
		{#each spots as s (s.key)}
			<label class="spot" class:on={s.key === chosen} style:--depth={s.depth}>
				<input type="radio" name="{uid}-to" value={s.key} bind:group={chosen} />
				<FolderIcon subnotebook={s.subnotebook} />
				<span>{s.name}</span>
			</label>
		{/each}
	</fieldset>
	{#snippet foot()}
		<Button onclick={onclose}>Cancel</Button>
		<Button type="submit" variant="primary" disabled={!spot}>Move here</Button>
	{/snippet}
</Modal>

<style>
	.spots {
		display: grid;
		max-height: 50vh;
		margin: 0;
		padding: 0;
		overflow-y: auto;
		border: none;
	}
	.spot {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 34px);
		padding: 0 var(--space-2) 0 calc(var(--space-2) + var(--depth) * 18px);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.spot:hover {
		background: var(--surface-2);
	}
	.spot.on {
		background: var(--accent-soft);
		font-weight: 600;
	}
</style>
