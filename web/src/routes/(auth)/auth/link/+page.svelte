<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { api, call, messageOf } from '#lib/api/client.js';
	import Button from '#lib/components/Button.svelte';
	import { takeNext } from '#lib/next.js';
	import { session } from '#lib/session.svelte.js';
	import { deviceOwner, setOwner, tookAskedLink } from '#lib/owner.js';
	import { local } from '#lib/sync/db.js';

	const token = page.url.searchParams.get('token') ?? '';
	let at = $state.raw<
		| { is: 'signing in' }
		| { is: 'failed'; why: string }
		/**
		 * It is for another account than the one signed in here, which has so many
		 * changes that this device has yet to send.
		 */
		| { is: 'switching'; from: string; to: string; unsent: number }
		/**
		 * This browser did not ask for a link: someone may have sent it to sign the
		 * person in as themselves, or a mail scanner opened it.
		 */
		| { is: 'confirming'; email: string }
		/** They are in. This Preston requires a second step, and the days to set one up end then. */
		| { is: 'second step due'; by: string }
	>({ is: 'signing in' });
	const failed = (err: unknown) => (at = { is: 'failed', why: messageOf(err) });
	const focusNow = (el: HTMLElement) => el.focus();

	async function signIn() {
		const was = session.user?.id;
		at = { is: 'signing in' };
		try {
			// A copy here from before the device knew whose it was is the
			// account signed in now's.
			if (was && !deviceOwner()) setOwner(was);
			const answer = await call(api.POST('/auth/magic-link/verify', { body: { token } }));
			if ('methods' in answer) {
				// A second step first, on a page of its own (a reload there keeps it).
				await goto(resolve('/(auth)/auth/step'), { replaceState: true });
				return;
			}
			const user = answer;
			if (was && was !== user.id) {
				// Someone else's: the app starts again from nothing, and deletes
				// their copy of everything on this device before it does.
				location.replace(takeNext());
				return;
			}
			session.signedIn(user);
			// Where this Preston requires a second step, the days to set one up are
			// counted here, at each sign-in by email link, until there is one.
			const step = await call(api.GET('/me/second-step')).catch(() => null);
			if (step?.dueAt && !step.pastDue) {
				at = { is: 'second step due', by: step.dueAt };
				return;
			}
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- takeNext gives a checked same-site path
			await goto(takeNext(), { replaceState: true });
		} catch (err) {
			failed(err);
		}
	}

	async function setUpNow() {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() plus a query
		await goto(`${resolve('/(app)/settings/security')}?add=app`, { replaceState: true });
	}

	async function later() {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- takeNext gives a checked same-site path
		await goto(takeNext(), { replaceState: true });
	}

	const waits = (n: number) =>
		`${n === 1 ? '1 change not sent yet goes' : `${n} changes not sent yet go`} to their Recovered text here, which only they see when they sign in.`;

	const daysLeft = (at: string) =>
		Math.max(1, Math.ceil((Date.parse(at) - Date.now()) / 86_400_000));

	// The token is spent by a request, not by opening the link, so mail
	// scanners that prefetch links cannot use it up. A browser signed in to
	// another account asks first: a link someone sends must not quietly
	// sign a person in as them.
	$effect(() => {
		session
			.load()
			.then(async () => {
				const signedIn = session.user?.email;
				const asked = tookAskedLink();
				if (!signedIn && !asked) {
					const { email } = await call(api.POST('/auth/magic-link/peek', { body: { token } }));
					at = { is: 'confirming', email };
					return;
				}
				if (signedIn) {
					const { email } = await call(api.POST('/auth/magic-link/peek', { body: { token } }));
					if (email !== signedIn) {
						const unsent = await local.outbox.count().catch(() => 0);
						at = { is: 'switching', from: signedIn, to: email, unsent };
						return;
					}
				}
				await signIn();
			})
			.catch(failed);
	});
</script>

<svelte:head><title>Signing in · Preston</title></svelte:head>

<div class="stack">
	{#if at.is === 'failed'}
		<h1>That link did not work</h1>
		<p class="error" role="alert">{at.why}</p>
		<a class="link" href={resolve('/(auth)/login')}>Back to sign in</a>
	{:else if at.is === 'switching'}
		<h1>Switch accounts?</h1>
		<p class="lead">
			This link signs in to <strong>{at.to}</strong>. This browser is signed in to
			<strong>{at.from}</strong>.
		</p>
		<p>
			Switching removes the notebooks of {at.from} from this device, as signing out does.
			{#if at.unsent}{waits(at.unsent)}{/if}
		</p>
		<Button variant="primary" onclick={signIn}>Sign in to {at.to}</Button>
		<a class="link" href={resolve('/(app)')}>Stay signed in to {at.from}</a>
	{:else if at.is === 'confirming'}
		<h1>Sign in to Preston?</h1>
		<p class="lead">This link signs in to <strong>{at.email}</strong>.</p>
		<Button variant="primary" onclick={signIn}>Sign in to {at.email}</Button>
	{:else if at.is === 'second step due'}
		<h1 tabindex="-1" {@attach focusNow}>Set up a second step</h1>
		<p>
			This Preston asks for a second step after the email link: a code from an authenticator app, a
			security key or a passkey.
		</p>
		<p class="due">
			{daysLeft(at.by) === 1 ? '1 day' : `${daysLeft(at.by)} days`} left to set one up. After that you
			can't sign in by email link without one.
		</p>
		<Button variant="primary" onclick={setUpNow}>Set one up now</Button>
		<Button onclick={later}>Later</Button>
		<p class="hint">
			{#if session.organization}
				Signing in with a passkey or your organization's button doesn't ask: either counts already.
			{:else}
				Signing in with a passkey doesn't ask: a passkey counts already.
			{/if}
		</p>
	{:else}
		<h1>Signing you in…</h1>
	{/if}
</div>

<style>
	.due {
		padding: calc(var(--space-2) - 1px) calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--palette-amber);
		border-radius: var(--radius-md);
		background: var(--palette-amber-soft);
	}
	.hint {
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
	.link {
		color: var(--accent-text);
		font-weight: 550;
	}
</style>
