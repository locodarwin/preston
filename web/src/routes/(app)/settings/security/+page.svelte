<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import KeyRound from '@lucide/svelte/icons/key-round';
	import { api, call, messageOf, type Schemas } from '#lib/api/client.js';
	import { browserSupportsPasskeys } from '#lib/api/passkeySupport.js';
	import Button from '#lib/components/Button.svelte';
	import SecurityLog from '#lib/components/SecurityLog.svelte';
	import { pagePart } from '#lib/pagePart.js';
	import { deviceName } from '#lib/device.js';
	import { session } from '#lib/session.svelte.js';
	import type { Agreed } from '#lib/signout.js';
	import { loadSignout } from '#lib/arriving.js';
	import { relative } from '#lib/time.js';
	import { toasts } from '#lib/toasts.svelte.js';
	import { showFailure } from '#lib/signInAgain.js';

	let passkeys = $state<Schemas['Passkey'][]>([]);
	let sessions = $state<Schemas['Session'][]>([]);
	let events = $state<Schemas['SecurityEvent'][]>([]);
	let more = $state(false);
	let older = $state(false);
	let confirming = $state<string | null>(null);
	let busy = $state(false);
	const canAdd = $derived(session.passkeys && browserSupportsPasskeys());

	async function load() {
		let page: Schemas['SecurityEventPage'];
		const recent = call(api.GET('/me/security-events', { params: { query: { limit: 20 } } }));
		// On this computer there are no passkeys or other devices: only what was done.
		if (session.local) page = await recent;
		else
			[passkeys, sessions, page] = await Promise.all([
				call(api.GET('/me/passkeys')),
				call(api.GET('/me/sessions')),
				recent
			]);
		events = page.events;
		more = page.more;
	}

	async function showOlder() {
		older = true;
		try {
			const page = await call(
				api.GET('/me/security-events', {
					params: { query: { limit: 20, before: events.at(-1)?.id } }
				})
			);
			events = [...events, ...page.events];
			more = page.more;
		} catch (err) {
			toasts.error(messageOf(err));
		} finally {
			older = false;
		}
	}

	$effect(() => {
		load().catch((err) => toasts.error(messageOf(err)));
	});

	async function add() {
		busy = true;
		try {
			const { registerPasskey } = await import('#lib/api/passkeys.js');
			await registerPasskey(deviceName(navigator.userAgent));
			toasts.show('Passkey added');
			await load();
		} catch (err) {
			showFailure(err);
		} finally {
			busy = false;
		}
	}

	async function rename(id: string, current: string) {
		const name = prompt('Name this passkey', current)?.trim();
		if (!name || name === current) return;
		try {
			await call(
				api.PATCH('/me/passkeys/{passkeyId}', {
					params: { path: { passkeyId: id } },
					body: { name }
				})
			);
			await load();
		} catch (err) {
			toasts.error(messageOf(err));
		}
	}

	// Removing a passkey cannot be undone, so it takes a second click.
	async function remove(id: string) {
		if (confirming !== id) {
			confirming = id;
			return;
		}
		confirming = null;
		try {
			await call(api.DELETE('/me/passkeys/{passkeyId}', { params: { path: { passkeyId: id } } }));
			toasts.show('Passkey removed');
			await load();
		} catch (err) {
			showFailure(err);
		}
	}

	async function revoke(s: Schemas['Session'], agreed?: Agreed) {
		try {
			if (
				s.current &&
				(await (await loadSignout()).warnOfUnsent((ids) => void revoke(s, ids), { agreed }))
			)
				return;
			const end = () =>
				call(api.DELETE('/me/sessions/{sessionId}', { params: { path: { sessionId: s.id } } }));
			if (s.current) {
				await (await loadSignout()).signOutHere(agreed, end);
				await goto(resolve('/(auth)/login'), { replaceState: true });
				return;
			}
			await end();
			toasts.show(`Signed out of ${deviceName(s.userAgent)}`);
			await load();
		} catch (err) {
			toasts.error(messageOf(err));
		}
	}
</script>

<svelte:head><title>Security · Preston</title></svelte:head>

{#if session.local}
	<section>
		<h2>Recent activity</h2>
		<p class="hint">
			What changed how Preston can be used on this computer, for the past year: API tokens made,
			changed and revoked, and each time the app was opened. If you didn't make a token listed here,
			revoke it in API tokens.
		</p>
		<SecurityLog {events} {more} busy={older} onmore={showOlder} />
	</section>
{:else}
	{#await pagePart(() => import('#lib/components/security/SecondStep.svelte')) then { default: SecondStep }}
		<SecondStep
			adding={page.url.searchParams.get('add') === 'app'}
			onchange={() => load().catch((err) => toasts.error(messageOf(err)))}
		/>
	{/await}

	<section class="half">
		<h2>Passkeys</h2>
		<p class="hint">
			Passkeys sign you in with your fingerprint, face or screen lock.
			{#if session.noEmail}
				This Preston sends no email, so keep one, or an authenticator app: without either, whoever
				runs it has to give you a sign-in link.
			{:else}
				Email links work too, so removing a passkey doesn't lock you out. A passkey also works as
				the second step after an email link.
			{/if}
		</p>
		{#if passkeys.length}
			<ul class="rows" aria-label="Passkeys">
				{#each passkeys as key (key.id)}
					<li>
						<KeyRound size={16} />
						<span class="grow">
							{key.name}
							<span class="sub">
								Added {relative(key.createdAt)}{key.lastUsedAt
									? ` · last used ${relative(key.lastUsedAt)}`
									: ''}
							</span>
						</span>
						<Button
							title="Rename this passkey"
							size="sm"
							variant="ghost"
							onclick={() => rename(key.id, key.name)}>Rename</Button
						>
						<Button size="sm" variant="danger" onclick={() => remove(key.id)}>
							{confirming === key.id ? 'Confirm remove' : 'Remove'}
						</Button>
					</li>
				{/each}
			</ul>
		{/if}
		{#if canAdd}
			<div><Button onclick={add} disabled={busy}><KeyRound size={16} />Add a passkey</Button></div>
		{:else if !session.passkeys}
			<p class="hint">
				Passkeys are off at this address. They need Preston to be reached over HTTPS at a domain
				name.
			</p>
		{/if}
	</section>

	<section class="half">
		<h2>Signed-in devices</h2>
		<ul class="rows" aria-label="Signed-in devices">
			{#each sessions as s (s.id)}
				<li>
					<span class="grow">
						{deviceName(s.userAgent)}
						{#if s.current}<span class="badge">This device</span>{/if}
						<span class="sub"
							>Signed in {relative(s.createdAt)} · active {relative(s.lastSeenAt)}{s.ip
								? ` · ${s.ip}`
								: ''}</span
						>
					</span>
					<Button size="sm" variant={s.current ? 'secondary' : 'danger'} onclick={() => revoke(s)}>
						Sign out
					</Button>
				</li>
			{/each}
		</ul>
	</section>

	{#await pagePart(() => import('#lib/components/security/LockSettings.svelte')) then { default: LockSettings }}
		<LockSettings />
	{/await}

	<section>
		<h2>Recent activity</h2>
		<p class="hint">
			Sign-ins and changes to how you sign in, for the past year. A sign-in from a browser you have
			not used before is also emailed to you. If something here was not you, sign that device out
			above.
		</p>
		<SecurityLog {events} {more} busy={older} onmore={showOlder} />
	</section>
{/if}
