<script lang="ts">
	// Saves the book as a draft, or changes the name and note of one there is.
	import { draftById, freezeBook, nextDraftName, renameDraft, setDraftNote } from '../../drafts';
	import { messageOf } from '../../api/client';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import TextInput from '../TextInput.svelte';

	const ws = session.library?.id ?? '';
	// Read once, as it opens: what is typed stays whatever syncs meanwhile.
	const form = ui.draft;
	const had = 'id' in form ? draftById(ws, form.id) : undefined;
	const projectId = had?.projectId ?? ('projectId' in form ? form.projectId : '');
	const book = engine.replica(ws)?.anyProject(projectId)?.name ?? '';
	let name = $state(had?.name ?? nextDraftName(ws, projectId));
	let note = $state(had?.note ?? '');
	let busy = $state(false);
	let problem = $state('');

	async function save() {
		const named = name.trim();
		const noted = note.trim();
		if (!named || busy) return;
		busy = true;
		problem = '';
		try {
			if (had) {
				if (named !== had.name) await renameDraft(ws, had.id, named);
				if (noted !== had.note) await setDraftNote(ws, had.id, noted);
			} else {
				await freezeBook(ws, projectId, { name: named, note: noted });
				toasts.show(`Saved ${named}`);
			}
			// Closed meanwhile, something else may be open by now.
			if (ui.overlay === 'draft' && ui.draft === form) ui.close();
		} catch (err) {
			problem = messageOf(err);
			busy = false;
		}
	}
</script>

<Modal
	title={had ? 'Edit draft' : 'Save draft'}
	top
	onclose={() => ui.close()}
	onsubmit={() => void save()}
>
	{#if !had}
		<p>
			Keeps {book || 'the book'} as it is now, under a name. What is in a draft never changes, and you
			can go back to it later.
		</p>
	{/if}
	<TextInput label="Name" bind:value={name} required maxlength={200} />
	<label class="area">
		<span>Note (optional)</span>
		<textarea rows="3" maxlength="10000" bind:value={note}></textarea>
	</label>
	{#if problem}<p class="problem" role="alert">{problem}</p>{/if}
	{#snippet foot()}
		<Button onclick={() => ui.close()}>Cancel</Button>
		<Button type="submit" variant="primary" disabled={!name.trim() || busy}
			>{had ? 'Save' : 'Save draft'}</Button
		>
	{/snippet}
</Modal>

<style>
	.area {
		display: grid;
		gap: var(--space-1);
	}
	.area span {
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	textarea {
		padding: var(--space-2) calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
		resize: vertical;
	}
	p.problem {
		color: var(--danger);
	}
</style>
