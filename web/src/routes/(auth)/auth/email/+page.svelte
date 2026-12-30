<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { ApiError, api, call, messageOf } from '#lib/api/client.js';
	import Button from '#lib/components/Button.svelte';
	import { session } from '#lib/session.svelte.js';

	const token = page.url.searchParams.get('token') ?? '';
	let at = $state.raw<
		| { is: 'checking' }
		| { is: 'failed'; why: string }
		/** The change is confirmed only by the account that asked, signed in. */
		| { is: 'signed out' }
		/** The account that asked is signed in here: nothing changes until the person confirms. */
		| { is: 'asks' | 'changing'; to: string }
		| { is: 'changed'; to: string }
	>({ is: 'checking' });
	const focusNow = (el: HTMLElement) => el.focus();
	const back = encodeURIComponent(page.url.pathname + page.url.search);

	function failed(err: unknown) {
		if (err instanceof ApiError && err.status === 401) at = { is: 'signed out' };
		else at = { is: 'failed', why: messageOf(err) };
	}

	// Opening the link changes nothing: whoever reads the new address, or a
	// mail scanner that opens links and runs their pages, only sees the
	// question. The token is spent by the button, signed in as the account
	// that asked.
	$effect(() => {
		session
			.load()
			.then(async () => {
				if (!session.user) {
					at = { is: 'signed out' };
					return;
				}
				const peek = await call(api.POST('/auth/email/peek', { body: { token } }));
				at = { is: 'asks', to: peek.email };
			})
			.catch(failed);
	});

	async function confirm() {
		if (at.is !== 'asks') return;
		at = { is: 'changing', to: at.to };
		try {
			const user = await call(api.POST('/auth/email/verify', { body: { token } }));
			at = { is: 'changed', to: user.email };
			session.setUser(user);
		} catch (err) {
			failed(err);
		}
	}
</script>

<svelte:head><title>Email address · Preston</title></svelte:head>

<div class="stack">
	{#if at.is === 'failed'}
		<h1>That link did not work</h1>
		<p class="error" role="alert">{at.why}</p>
		<a class="link" href={resolve('/(app)/settings/profile')}>Back to Settings</a>
	{:else if at.is === 'signed out'}
		<h1>Sign in to confirm</h1>
		<p class="lead">
			This link changes the email address of a Preston account. Sign in to the account that asked
			for it, and this page asks you to confirm.
		</p>
		<p>If you didn't ask for it, close this page: nothing changes.</p>
		<a class="link" href="{resolve('/(auth)/login')}?next={back}">Sign in</a>
	{:else if at.is === 'changed'}
		<h1 tabindex="-1" {@attach focusNow}>Email address changed</h1>
		<p class="lead">Your Preston account's email address is now {at.to}.</p>
		<a class="link" href={resolve('/(app)')}>Open Preston</a>
	{:else if (at.is === 'asks' || at.is === 'changing') && session.user}
		<h1>Change your email address?</h1>
		<p class="lead">
			Make <strong>{at.to}</strong> the email address of the Preston account
			<strong>{session.user.email}</strong> ({session.user.name}), signed in here.
		</p>
		<p>From then on you sign in with the new address. If you didn't ask for this, keep yours.</p>
		<div class="confirm">
			<Button variant="primary" onclick={confirm} aria-disabled={at.is === 'changing' || undefined}
				>Make {at.to} the address of {session.user.email}</Button
			>
		</div>
		<a class="link" href={resolve('/(app)/settings/profile')}>Keep {session.user.email}</a>
	{:else}
		<h1>Checking the link…</h1>
	{/if}
</div>

<style>
	/* The button names both addresses, which may be long: it wraps. */
	.confirm :global(button) {
		height: auto;
		min-height: max(var(--tap-min), calc(32px * var(--control-scale)));
		padding-block: var(--space-1);
		white-space: normal;
		text-align: start;
		overflow-wrap: anywhere;
	}
	.link {
		color: var(--accent-text);
		font-weight: 550;
	}
</style>
