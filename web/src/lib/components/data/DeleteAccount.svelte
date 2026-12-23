<script lang="ts">
	import { tick } from 'svelte';
	import Button from '../Button.svelte';
	import TextInput from '../TextInput.svelte';

	interface Props {
		/** What of the person's in shared notebooks goes too, once it is known. */
		losing?: { unfiled: number; subnotebooks: string[] } | null;
		/** Called when they start, to find that out. */
		onopen?: () => void;
		/** The address to type; deleting is offered once it matches. */
		email: string;
		busy?: boolean;
		ondelete?: (typed: string) => void;
	}

	let { losing = null, onopen, email, busy = false, ondelete }: Props = $props();
	let open = $state(false);
	let typed = $state('');
	let form = $state<HTMLFormElement>();
	const matches = $derived(typed.trim().toLowerCase() === email.toLowerCase());

	async function start() {
		open = true;
		onopen?.();
		await tick();
		form?.querySelector('input')?.focus();
	}

	function submit(e: SubmitEvent) {
		e.preventDefault();
		if (matches && !busy) ondelete?.(typed.trim());
	}
</script>

<div class="danger">
	<p>
		Deleting your account deletes My Notebook and every shared notebook where you are the only
		member, with everything in them. In notebooks you share, what you wrote stays, credited to
		"Deleted user", except the notes in your Unfiled there: those are only yours, so they are
		deleted. It cannot be undone; backups the server keeps may hold your data until they expire.
	</p>
	{#if !open}
		<div><Button variant="danger" onclick={start}>Delete my account…</Button></div>
	{:else}
		<p role="status">
			{#if losing?.unfiled}
				{losing.unfiled === 1
					? '1 note in your Unfiled in shared notebooks is deleted too.'
					: `${losing.unfiled.toLocaleString('en-US')} notes in your Unfiled in shared notebooks are deleted too.`}
				To keep them, move them to a subnotebook first.
			{/if}
			{#if losing?.subnotebooks.length}
				So {losing.subnotebooks.length === 1 ? 'is' : 'are'} your private {losing.subnotebooks
					.length === 1
					? 'subnotebook'
					: 'subnotebooks'}
				{losing.subnotebooks.map((name) => `"${name}"`).join(', ')}, which no editor can take over.
			{/if}
		</p>
		<form class="confirm" bind:this={form} onsubmit={submit}>
			<TextInput
				label="Type your email address, {email}, to confirm"
				autocomplete="off"
				spellcheck={false}
				bind:value={typed}
			/>
			<div class="buttons">
				<Button type="submit" variant="danger" disabled={!matches || busy}>
					Delete my account for good
				</Button>
				<Button variant="ghost" onclick={() => ((open = false), (typed = ''))}>Keep it</Button>
			</div>
		</form>
	{/if}
</div>

<style>
	.danger {
		display: grid;
		gap: var(--space-3);
		padding: calc(var(--space-4) - 1px);
		border: var(--border-width) solid var(--danger);
		border-radius: var(--radius-lg);
	}
	p {
		margin: 0;
		font-size: var(--text-sm);
	}
	.confirm {
		display: grid;
		gap: var(--space-3);
		max-width: 28rem;
	}
	.buttons {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
</style>
