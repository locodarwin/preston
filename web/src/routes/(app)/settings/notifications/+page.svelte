<script lang="ts">
	import { api, call, messageOf, type Schemas } from '#lib/api/client.js';
	import Button from '#lib/components/Button.svelte';
	import Checkbox from '#lib/components/Checkbox.svelte';
	import NotificationMatrix from '#lib/components/NotificationMatrix.svelte';
	import HelpLink from '#lib/components/help/HelpLink.svelte';
	import { preferences } from '#lib/preferences.svelte.js';
	import { session } from '#lib/session.svelte.js';
	import { toasts } from '#lib/toasts.svelte.js';

	type Settings = Schemas['NotificationSettings'];

	let settings = $state<Settings | null>(null);
	let status = $state('');
	let sending = $state(false);
	const detected = (() => {
		try {
			return Intl.DateTimeFormat().resolvedOptions().timeZone;
		} catch {
			return '';
		}
	})();

	// The app sends this device's zone at start, which may land after the
	// settings load; the signed-in user has it as soon as it does.
	const zone = $derived(session.user?.timezone ?? settings?.timezone ?? '');

	$effect(() => {
		call(api.GET('/me/settings/notifications'))
			.then((s) => {
				settings = s;
				// Another device may have changed them: the notebook menu follows.
				if (s.notebooks) session.setNotifications(s.notebooks);
			})
			.catch((err) => toasts.error(messageOf(err)));
	});

	// Saves run one after another, each sending the preferences as they
	// stand then, so quick clicks never overwrite each other.
	let queue: Promise<unknown> = Promise.resolve();
	// Saves not yet done: the status waits for the last of them, so it never
	// speaks for a change still on its way. Each sends everything, so the
	// last one's outcome is the one that counts.
	let unsaved = 0;
	function save() {
		status = 'Saving…';
		unsaved++;
		queue = queue.then(async () => {
			let ok = false;
			try {
				if (!settings) return;
				const saved = await call(
					api.PUT('/me/settings/notifications', {
						body: { kinds: settings.kinds, notebooks: settings.notebooks }
					})
				);
				settings.timezone = saved.timezone;
				if (saved.notebooks) session.setNotifications(saved.notebooks);
				ok = true;
			} catch (err) {
				toasts.error(messageOf(err));
			} finally {
				if (--unsaved === 0) status = ok ? 'Saved' : '';
			}
		});
	}

	// How much each notebook may tell the person: no entry is Everything.
	type Level = 'everything' | 'app' | 'off';
	const LEVELS: { value: Level; label: string }[] = [
		{ value: 'everything', label: 'Everything' },
		{ value: 'app', label: 'In the app only' },
		{ value: 'off', label: 'Nothing' }
	];
	const levelOf = (id: string): Level => settings?.notebooks?.[id] ?? 'everything';
	function setLevel(id: string, level: Level) {
		if (!settings) return;
		const next = { ...settings.notebooks };
		if (level === 'everything') delete next[id];
		else next[id] = level;
		settings.notebooks = next;
		save();
	}

	async function testEmail() {
		sending = true;
		try {
			await call(api.POST('/me/settings/notifications/test-email'));
			toasts.show('Test email sent');
		} catch (err) {
			toasts.error(messageOf(err));
		} finally {
			sending = false;
		}
	}
</script>

<svelte:head><title>Notifications · Preston</title></svelte:head>

{#if settings}
	<section>
		<h2>What reaches you</h2>
		<p class="hint">
			Choose where each kind of notification goes. You are never told about your own changes.
		</p>
		<p>
			<HelpLink topic="notifications">How notifications work</HelpLink>
		</p>
		<NotificationMatrix
			kinds={settings.kinds}
			onchange={(kind, channel, on) => {
				settings!.kinds[kind][channel] = on;
				save();
			}}
		/>
		<p class="hint">Mentions always show in the app, where the list is their record.</p>
		<p class="status" role="status">{status}</p>
	</section>

	{#if !session.local}
		<section class="half">
			<h2>Time zone</h2>
			<p>
				Times in emails are in <strong>{zone}</strong>{#if detected && detected === zone}, detected
					on this device{/if}.
			</p>
			{#if detected && detected !== zone}
				<p class="hint">
					This device is set to {detected}. Preston switches to it the next time the app starts with
					a connection.
				</p>
			{/if}
		</section>

		<section class="half">
			<h2>Email</h2>
			{#if !settings.email}
				<p class="hint">
					Email is not set up on this server, so emails go to the server's log instead of an inbox.
				</p>
			{/if}
			<div>
				<Button onclick={testEmail} disabled={sending}>Send a test email</Button>
			</div>
		</section>
	{/if}

	<section class="half" aria-labelledby="list-heading">
		<h2 id="list-heading">The notification list</h2>
		<Checkbox
			label="Hide read notifications"
			checked={preferences.current.hideRead}
			onchange={(on) => preferences.set({ hideRead: on })}
		/>
		<p class="hint">
			A notification you open stays in the list while you are on its page, and leaves when you go
			somewhere else. Nothing is deleted: turn this off to see them again.
		</p>
	</section>

	{#if settings.notebooks && session.notebooks.length}
		<section aria-labelledby="by-notebook-heading">
			<h2 id="by-notebook-heading">By notebook</h2>
			<p class="hint">
				What each notebook may send you. Everything follows your choices above. Nobody else sees
				what you choose here.
			</p>
			<ul class="notebooks">
				{#each session.notebooks as ws (ws.id)}
					{@const level = levelOf(ws.id)}
					<li class:quiet={level === 'off'}>
						<span class="mark" aria-hidden="true">{ws.name.slice(0, 1).toUpperCase()}</span>
						<span class="ws-name">{ws.name}</span>
						<select
							aria-label="Notifications from {ws.name}"
							value={level}
							onchange={(e) => setLevel(ws.id, e.currentTarget.value as Level)}
						>
							{#each LEVELS as l (l.value)}<option value={l.value}>{l.label}</option>{/each}
						</select>
					</li>
				{/each}
			</ul>
			<p class="hint">
				In the app only keeps them in the bell's list, with no email. Nothing sends nothing at all.
			</p>
		</section>
	{/if}
{:else}
	<p class="hint">Loading…</p>
{/if}

<style>
	.status {
		min-height: 1.5em;
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
	select {
		height: 32px;
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-strong);
		border-radius: var(--radius-md);
		background: var(--surface-0);
	}
	.notebooks {
		margin: 0;
		padding: 0;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		list-style: none;
	}
	.notebooks li {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2) var(--space-3);
		align-items: center;
		padding: var(--space-2) var(--space-3);
	}
	.notebooks li + li {
		border-top: var(--border-width) solid var(--border);
	}
	.mark {
		display: grid;
		flex: none;
		place-items: center;
		width: 22px;
		height: 22px;
		border-radius: var(--radius-sm);
		background: var(--surface-3);
		color: var(--text-primary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	.ws-name {
		flex: 1 1 10em;
		min-width: 0;
		overflow-wrap: anywhere;
		font-weight: 500;
	}
	.quiet .ws-name {
		color: var(--text-secondary);
	}
	.notebooks select {
		min-width: 11em;
	}
</style>
