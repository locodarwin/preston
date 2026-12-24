<script lang="ts">
	// Settings, Security: a PIN for Preston on this device (lock.svelte.ts).
	import { announce } from '../../announce.svelte';
	import { isPin, minutesOf } from '../../lock';
	import { lock } from '../../lock.svelte';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import Checkbox from '../Checkbox.svelte';
	import HelpLink from '../help/HelpLink.svelte';
	import TextInput from '../TextInput.svelte';

	lock.look();
	const kept = $derived(lock.kept);
	let setting = $state(false);
	let pin = $state('');
	let again = $state('');
	let error = $state('');
	let minutes = $state(String(lock.kept?.minutes ?? 5));
	let byItself = $state(lock.kept?.minutes !== null);
	let checks = $state(false);
	let hasKey = $state(!!lock.kept?.key);
	void import('../../lockCheck').then(async (m) => (checks = await m.canCheck()));

	function save(e: SubmitEvent) {
		e.preventDefault();
		error = '';
		const after = byItself ? minutesOf(minutes) : null;
		if (!isPin(pin)) error = 'Use 4 to 12 digits.';
		else if (pin !== again) error = 'The two PINs are not the same.';
		else if (byItself && after === null) error = 'Give a whole number of minutes, 1 or more.';
		if (error) return;
		const isNew = !kept;
		if (!lock.setPin(pin, after)) {
			error = "This browser keeps nothing for Preston, so it can't be locked.";
			return;
		}
		hasKey = false;
		pin = again = '';
		setting = false;
		toasts.show(isNew ? 'Preston can be locked on this device' : 'PIN changed');
	}

	/** The time, once there is a PIN, holds as soon as it is given. */
	function setTime() {
		if (!kept) return;
		const after = byItself ? minutesOf(minutes) : null;
		error = byItself && after === null ? 'Give a whole number of minutes, 1 or more.' : '';
		if (error) return;
		lock.change({ minutes: after });
		announce(after ? `Locks after ${after} minutes` : 'Locks only when you lock it');
	}

	async function setCheck(on: boolean) {
		const key = on ? await (await import('../../lockCheck')).makeKey() : null;
		if (on && !key) toasts.error('This device did not allow it.');
		else lock.change({ key: key ?? undefined });
		hasKey = !!lock.kept?.key;
	}
</script>

<section class="half" id="lock">
	<h2>Lock on this device</h2>
	<p class="hint">
		A PIN covers Preston on this device when you leave it. It hides your notes from someone who
		picks the device up. It doesn't encrypt them.
		<HelpLink topic="locking">More in Help</HelpLink>
	</p>
	{#snippet time()}
		<Checkbox label="Lock by itself when unused" bind:checked={byItself} onchange={setTime} />
		{#if byItself}
			<TextInput
				label="Minutes without use"
				type="number"
				inputmode="numeric"
				min="1"
				step="1"
				bind:value={() => minutes, (v) => (minutes = String(v ?? ''))}
				onchange={setTime}
			/>
		{/if}
	{/snippet}
	{#if kept && !setting}
		{@render time()}
		{#if checks}
			<Checkbox
				label="Unlock with this device's fingerprint, face or screen lock too"
				bind:checked={hasKey}
				onchange={(on) => void setCheck(on)}
			/>
		{/if}
		{#if error}<p class="error" role="alert">{error}</p>{/if}
		<div class="do">
			<Button onclick={() => lock.now()}>Lock now</Button>
			<Button onclick={() => (setting = true)}>Change the PIN</Button>
			<Button variant="ghost" onclick={() => (lock.remove(), toasts.show('Lock turned off'))}
				>Turn off</Button
			>
		</div>
	{:else if setting}
		<form onsubmit={save}>
			<TextInput
				label={kept ? 'New PIN' : 'PIN'}
				type="password"
				inputmode="numeric"
				autocomplete="off"
				maxlength={12}
				bind:value={pin}
			/>
			<TextInput
				label="The same PIN again"
				type="password"
				inputmode="numeric"
				autocomplete="off"
				maxlength={12}
				bind:value={again}
			/>
			{#if !kept}{@render time()}{/if}
			{#if error}<p class="error" role="alert">{error}</p>{/if}
			<div class="do">
				<Button variant="primary" type="submit">{kept ? 'Change the PIN' : 'Turn on'}</Button>
				<Button onclick={() => ((setting = false), (error = ''))}>Cancel</Button>
			</div>
		</form>
	{:else}
		<div><Button onclick={() => (setting = true)}>Set a PIN</Button></div>
	{/if}
</section>

<style>
	form {
		display: grid;
		gap: var(--space-3);
		max-width: 280px;
	}
	section > :global(.field) {
		max-width: 280px;
	}
	.do {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
	}
	.error {
		margin: 0;
		color: var(--danger);
	}
</style>
