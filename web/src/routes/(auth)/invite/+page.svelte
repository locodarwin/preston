<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { announce } from '#lib/announce.svelte.js';
	import KeyRound from '@lucide/svelte/icons/key-round';
	import { api, ApiError, call, messageOf, type Schemas } from '#lib/api/client.js';
	import { browserSupportsWebAuthn, registerPasskey } from '#lib/api/passkeys.js';
	import Button from '#lib/components/Button.svelte';
	import TextInput from '#lib/components/TextInput.svelte';
	import { deviceName } from '#lib/device.js';
	import { session } from '#lib/session.svelte.js';

	const token = page.url.searchParams.get('token') ?? '';
	let preview = $state<Schemas['InvitePreview'] | null>(null);
	let name = $state('');
	let error = $state('');
	let busy = $state(false);
	let joinedNeedsSignIn = $state(false);
	/** The organization's button, when the new account signs in with it only. */
	let orgButton = $state('');
	/** They are in, with a new account, and have yet to choose how they sign in next time. */
	let isNew = $state(false);
	/** The address has an account, which has to be signed in to first. */
	let hasAccount = $state(false);
	const canPasskey = $derived(session.passkeys && browserSupportsWebAuthn());
	/** What it is to: all that someone invited to a subnotebook is told. */
	const place = $derived(preview?.subnotebookName ?? preview?.notebookName ?? '');
	// Joining replaces the form; focus moves to what replaced it.
	const focusNow = (el: HTMLElement) => el.focus();

	// Whoever is signed in, against whom the invitation is for. A member's or
	// guest's invitation joins whoever opens it signed in; anything more
	// (an admin's) only the address it went to.
	const me = $derived(session.user);
	const sameAddress = $derived(
		!!me && !!preview && me.email.toLowerCase() === preview.email.toLowerCase()
	);
	const alreadyIn = $derived(
		!!me &&
			!!preview &&
			!preview.subnotebookName &&
			session.notebooks.some((w) => w.id === preview?.notebookId)
	);
	const onlyThem = $derived(!!preview && preview.role !== 'member' && preview.role !== 'guest');

	$effect(() => {
		// The notebooks too, to know whether whoever is signed in is in this one.
		const signedIn = session
			.load()
			.then(() => (session.user ? session.loadNotebooks().catch(() => {}) : undefined));
		Promise.all([signedIn, call(api.POST('/invites/preview', { body: { token } }))])
			.then(([, p]) => (preview = p))
			.catch((err) => (error = messageOf(err)));
	});

	async function accept(e?: SubmitEvent) {
		e?.preventDefault();
		error = '';
		busy = true;
		try {
			const result = await call(
				api.POST('/invites/accept', { body: { token, name: name || undefined } })
			);
			session.select(result.notebookId);
			// No email link will bring them back in, so this is the time for a passkey.
			if (result.signedIn && !me && session.noEmail) isNew = true;
			else if (result.signedIn) await goto(resolve('/(app)'), { replaceState: true });
			else {
				orgButton = result.organizationButton ?? '';
				joinedNeedsSignIn = true;
			}
		} catch (err) {
			hasAccount = err instanceof ApiError && err.code === 'sign_in_first';
			error = messageOf(err);
		} finally {
			busy = false;
		}
	}

	async function open() {
		if (!preview) return;
		session.select(preview.notebookId);
		await goto(resolve('/(app)'), { replaceState: true });
	}

	async function toApp() {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved
		await goto(`${resolve('/(app)/settings/security')}?add=app`, { replaceState: true });
	}

	async function addPasskey() {
		error = '';
		busy = true;
		try {
			await registerPasskey(deviceName(navigator.userAgent));
			await open();
		} catch (err) {
			error = messageOf(err);
		} finally {
			busy = false;
		}
	}

	// Signing out here deletes what this device holds, as signing out does
	// anywhere. Edits not sent yet exist nowhere else, and Preston isn't running
	// on this page to send them, so with any waiting it sends the person to
	// Preston first rather than losing them.
	async function signOutToJoin() {
		if (!preview) return;
		error = '';
		busy = true;
		try {
			const { signOutHere, waitingHere, whatWaits } = await import('#lib/signout.js');
			const waits = await waitingHere();
			if (waits.ids.size) {
				error = `This device has ${whatWaits(waits)}, which signing out would delete. Open Preston so ${waits.ids.size === 1 ? 'it goes' : 'they go'}, then come back to this link.`;
				return;
			}
			await signOutHere();
			announce(`Signed out. Join as ${preview.email}.`);
		} catch (err) {
			error = messageOf(err);
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head><title>Invitation · Preston</title></svelte:head>

{#if isNew}
	<div class="stack">
		<h1 tabindex="-1" {@attach focusNow}>You're in</h1>
		{#if canPasskey}
			<p class="lead">
				Add a passkey now: it signs you in with your fingerprint, face or screen lock. This Preston
				sends no email, so without one you can't sign in again by yourself.
			</p>
			<Button variant="primary" onclick={addPasskey} disabled={busy}>
				<KeyRound size={16} />Add a passkey
			</Button>
		{:else}
			<p class="lead">
				This Preston sends no email, so set up an authenticator app now, in Settings, Security. It
				is how you sign in again.
			</p>
			<Button variant="primary" onclick={toApp}>Set up an authenticator app</Button>
		{/if}
		<Button title="Do it later, in Settings, Security" variant="ghost" onclick={open}>
			Skip for now
		</Button>
		{#if error}<p class="error" role="alert">{error}</p>{/if}
	</div>
{:else if joinedNeedsSignIn}
	<div class="stack">
		<h1 tabindex="-1" {@attach focusNow}>You're in</h1>
		{#if orgButton}
			<p class="lead">
				You joined {place}. Addresses at your organization sign in with it: choose
				{orgButton} on the sign-in page to get started.
			</p>
			<a class="link" href={resolve('/(auth)/login')}>{orgButton}</a>
		{:else}
			<p class="lead">
				You joined {place}. Sign in as {preview?.email} to get started.
			</p>
			<a class="link" href={resolve('/(auth)/login')}>Sign in</a>
		{/if}
	</div>
{:else if preview}
	{@const role = preview.subnotebookRole ?? preview.role}
	<h1>Join {place}</h1>
	<p class="lead">
		{preview.invitedByName} invited {preview.email} to the
		{preview.subnotebookName ? 'subnotebook' : 'notebook'}
		<strong>{place}</strong> as {'aeio'.includes(role[0]) ? 'an' : 'a'}
		{role}.
	</p>
	{#if me && alreadyIn}
		<div class="stack">
			{#if sameAddress}
				<p class="lead">You're in {preview.notebookName} already.</p>
				<Button variant="primary" onclick={open}>Open {preview.notebookName}</Button>
			{:else}
				<p class="lead">
					You're signed in as {me.name} ({me.email}), who is in {preview.notebookName} already. To accept
					it as {preview.email}, sign out first.
				</p>
				<div class="row">
					<Button variant="primary" disabled={busy} onclick={signOutToJoin}>Sign out first</Button>
					<Button onclick={open}>Open {preview.notebookName}</Button>
				</div>
			{/if}
		</div>
	{:else if me && !sameAddress}
		<div class="stack">
			<p class="lead">
				This invitation was sent to {preview.email}{onlyThem
					? `, to help run ${preview.notebookName}, so only ${preview.email} can accept it`
					: ''}. You're signed in as {me.name} ({me.email}). To accept it as {preview.email}, sign
				out first{onlyThem ? '' : `, or join as ${me.name}`}.
			</p>
			<div class="row">
				<Button variant="primary" disabled={busy} onclick={signOutToJoin}>Sign out first</Button>
				{#if !onlyThem}
					<Button disabled={busy} onclick={() => accept()}>Join as {me.name}</Button>
				{/if}
			</div>
		</div>
	{:else}
		<form onsubmit={accept}>
			{#if me}
				<p class="lead">You will join as {me.name} ({me.email}).</p>
			{:else}
				<TextInput
					label="Your name"
					autocomplete="name"
					bind:value={name}
					placeholder="If you are new to Preston"
				/>
			{/if}
			<Button type="submit" variant="primary" disabled={busy}>Join {place}</Button>
		</form>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	{#if hasAccount}
		<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved -->
		<a
			class="link"
			href="{resolve('/(auth)/login')}?next={encodeURIComponent(
				page.url.pathname + page.url.search
			)}">Sign in</a
		>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{/if}
{:else if error}
	<div class="stack">
		<h1>This invitation can't be used</h1>
		<p class="error" role="alert">{error}</p>
	</div>
{:else}
	<h1>Loading invitation…</h1>
{/if}

<style>
	.link {
		color: var(--accent-text);
		font-weight: 550;
	}
	/* Addresses are long words; they wrap rather than widen the card. */
	.lead {
		overflow-wrap: anywhere;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
</style>
