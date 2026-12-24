<script lang="ts">
	// What covers Preston while it is locked (lock.svelte.ts). The page stays as it was
	// behind it, out of sight and out of reach.
	import Lock from '@lucide/svelte/icons/lock';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { messageOf } from '../../api/client';
	import { lock } from '../../lock.svelte';
	import { signOutHere } from '../../signout';
	import Button from '../Button.svelte';
	import TextInput from '../TextInput.svelte';

	let dialog = $state<HTMLDialogElement>();
	let pin = $state('');
	let said = $state('');
	let forgot = $state(false);
	let busy = $state(false);

	const focus = () => dialog?.querySelector('input')?.focus();
	$effect(() => {
		dialog?.showModal();
		focus();
		const title = document.title;
		document.title = 'Preston';
		// Keys are for the lock, and for nothing behind it.
		const mine = (e: KeyboardEvent) => {
			if (e.key === 'Escape') e.preventDefault();
			e.stopImmediatePropagation();
		};
		addEventListener('keydown', mine, true);
		return () => {
			removeEventListener('keydown', mine, true);
			if (document.title === 'Preston') document.title = title;
		};
	});

	function open(e: SubmitEvent) {
		e.preventDefault();
		const ms = lock.wait();
		if (ms) said = `Too many wrong PINs. Try again in ${Math.ceil(ms / 1000)} seconds.`;
		else if (!lock.open(pin)) said = 'That is not the PIN.';
		pin = '';
		focus();
	}

	async function checked() {
		said = '';
		if (!(await lock.openChecked())) said = 'This device did not confirm it was you.';
	}

	/** Ends the session here. What was not sent is kept for the person to sign in again. */
	async function signOut() {
		busy = true;
		try {
			await signOutHere();
			lock.remove();
			await goto(resolve('/(auth)/login'), { replaceState: true });
		} catch (err) {
			said = messageOf(err);
		}
		busy = false;
	}
</script>

<dialog
	class="lock-screen"
	bind:this={dialog}
	aria-labelledby="lock-title"
	oncancel={(e) => e.preventDefault()}
	onclose={() => lock.on && dialog?.showModal()}
>
	<div class="card">
		<Lock size={28} />
		<h1 id="lock-title">Preston is locked</h1>
		{#if forgot}
			<p>
				Sign out here, then sign in again. That takes the PIN away. What was not sent yet stays on
				this device and is sent once you have signed in.
			</p>
			<div class="do">
				<Button variant="primary" disabled={busy} onclick={() => void signOut()}>Sign out</Button>
				<Button onclick={() => (forgot = false)}>Back</Button>
			</div>
		{:else}
			<form onsubmit={open}>
				<TextInput
					label="PIN"
					type="password"
					inputmode="numeric"
					autocomplete="off"
					maxlength={12}
					bind:value={pin}
				/>
				<Button variant="primary" type="submit">Unlock</Button>
				{#if lock.kept?.key}
					<Button onclick={() => void checked()}>Use fingerprint or face</Button>
				{/if}
			</form>
			<Button variant="ghost" size="sm" onclick={() => ((forgot = true), (said = ''))}
				>Forgot your PIN?</Button
			>
		{/if}
		<p class="said" role="alert">{said}</p>
	</div>
</dialog>

<style>
	:global(:root[data-locked] body *:not(.lock-screen, .lock-screen *)) {
		visibility: hidden !important;
		transition: none !important;
	}
	.lock-screen {
		width: 100vw;
		max-width: none;
		height: 100dvh;
		max-height: none;
		margin: 0;
		border: none;
		background: var(--surface-1);
		color: var(--text-primary);
		visibility: visible;
	}
	.lock-screen[open] {
		display: grid;
		place-items: center;
	}
	.card {
		display: grid;
		justify-items: center;
		gap: var(--space-4);
		width: min(320px, 100%);
		text-align: center;
	}
	h1 {
		margin: 0;
		font-size: var(--text-xl);
	}
	form {
		display: grid;
		gap: var(--space-3);
		width: 100%;
		text-align: left;
	}
	form > :global(button) {
		justify-content: center;
	}
	p {
		margin: 0;
	}
	.do {
		display: flex;
		gap: var(--space-3);
	}
	.said {
		min-height: 1.5em;
		color: var(--danger);
	}
</style>
