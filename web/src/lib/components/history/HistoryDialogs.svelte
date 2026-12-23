<script lang="ts">
	// What is asked before the whole book is restored from a draft, and before
	// a draft that was never sent is thrown away.
	import { discardDraft, type Draft } from '../../drafts';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import { failureOf, type BookHistory } from './history.svelte';
	import { moment } from './when';

	interface Props {
		history: BookHistory;
		/** The draft asked about, and what is to be done with it. */
		asking: { what: 'restore' | 'discard'; draft: Draft };
		onclose: () => void;
	}
	let { history, asking, onclose }: Props = $props();
	const draft = $derived(asking.draft);

	// Each takes what it is about before it waits: another draft may be asked about by the time it is done.
	async function restore() {
		const asked = asking;
		if ((await history.restoreBook(asked.draft)) && asking === asked) onclose();
	}
	async function discard() {
		const from = history;
		const { id } = asking.draft;
		onclose();
		try {
			await discardDraft(from.ws, id);
			if (from.draft === id) {
				from.draft = null;
				from.view = null;
			}
		} catch (err) {
			toasts.error(failureOf(err, "The draft can't be discarded while you're offline.").message);
		}
	}
</script>

{#if asking.what === 'restore'}
	<Modal
		title="Restore {draft.name}?"
		{onclose}
		onsubmit={() => !history.busy && !history.offline && void restore()}
	>
		<p>
			Every part, chapter and scene becomes as it was on {moment(draft.madeAt)}: its text, its title
			and its place in the book.
		</p>
		<p>What was added since then moves to the trash.</p>
		<p>
			The book as it is now is kept as a draft first, named Before restoring “{draft.name}”, so you
			can undo this. The compendium and the notes don't change.
		</p>
		{#if history.offline}
			<p role="alert">Restoring the book needs a connection.</p>
		{/if}
		{#snippet foot()}
			<Button onclick={onclose}>Cancel</Button>
			<Button type="submit" variant="primary" disabled={history.busy || history.offline}
				>{history.busy ? 'Restoring…' : 'Restore the book'}</Button
			>
		{/snippet}
	</Modal>
{:else}
	<Modal title="Discard {draft.name}?" {onclose} onsubmit={() => void discard()}>
		<p>
			This draft is only on this device. Discarding it deletes it for good. The book itself doesn't
			change.
		</p>
		{#snippet foot()}
			<Button onclick={onclose}>Keep it</Button>
			<Button type="submit" variant="danger">Discard</Button>
		{/snippet}
	</Modal>
{/if}
