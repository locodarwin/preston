<script lang="ts">
	import { tick } from 'svelte';
	import { part } from '#lib/part.js';
	import { resolve } from '$app/paths';
	import { api, call, type Schemas } from '#lib/api/client.js';
	import Button from '#lib/components/Button.svelte';
	import ShownOnce from '#lib/components/api/ShownOnce.svelte';
	import TokenList from '#lib/components/api/TokenList.svelte';
	import TokenReach from '#lib/components/api/TokenReach.svelte';
	import { ALL, reachBody, type Place } from '#lib/agentPlaces.js';
	import { session } from '#lib/session.svelte.js';
	import { showFailure } from '#lib/signInAgain.js';
	import { toasts } from '#lib/toasts.svelte.js';

	let tokens = $state<Schemas['ApiToken'][]>([]);
	let secret = $state<{ name: string; value: string } | null>(null);
	let busy = $state(false);
	let shown = $state<ReturnType<typeof ShownOnce>>();
	let nameField = $state<HTMLInputElement>();

	let name = $state('');
	let access = $state<'read' | 'write'>('read');
	// The notebook in view, to begin with; null for all of them.
	let reach = $derived<Place[] | null>(
		session.notebook ? [{ notebookId: session.notebook.id, place: ALL }] : null
	);
	let days = $state('90');
	let changing = $state<Schemas['ApiToken'] | null>(null);
	const ChangeReach = $derived(
		changing
			? part(
					() => import('#lib/components/api/ChangeReach.svelte'),
					() => (changing = null)
				).then((m) => m.default)
			: null
	);

	const addresses = part(() => import('#lib/components/api/Addresses.svelte')).then(
		(m) => m.default
	);
	const runList = part(() => import('#lib/components/api/RunList.svelte')).then((m) => m.default);

	const notebookName = (id: string) =>
		session.notebooks.find((w) => w.id === id)?.name ?? 'A notebook you left';

	async function load() {
		tokens = await call(api.GET('/me/tokens'));
	}

	$effect(() => {
		load().catch((err) => showFailure(err));
	});

	async function create(e: SubmitEvent) {
		e.preventDefault();
		busy = true;
		try {
			const made = await call(
				api.POST('/me/tokens', {
					body: {
						name,
						canWrite: access === 'write',
						...(reach === null ? {} : reachBody(reach)),
						...(days === 'never' ? {} : { expiresInDays: Number(days) })
					}
				})
			);
			secret = { name: made.token.name, value: made.secret };
			name = '';
			await tick();
			shown?.focus();
			await load();
		} catch (err) {
			showFailure(err);
		} finally {
			busy = false;
		}
	}

	async function setReach(t: Schemas['ApiToken'], value: Place[] | null) {
		try {
			await call(
				api.PATCH('/me/tokens/{tokenId}', {
					params: { path: { tokenId: t.id } },
					body: reachBody(value)
				})
			);
			toasts.show(`Changed what ${t.name} reaches`);
			await load();
		} catch (err) {
			showFailure(err);
		}
	}

	async function revoke(t: Schemas['ApiToken']) {
		try {
			await call(api.DELETE('/me/tokens/{tokenId}', { params: { path: { tokenId: t.id } } }));
			toasts.show(`Revoked ${t.name}`);
			await load();
		} catch (err) {
			showFailure(err);
		}
	}
</script>

<svelte:head><title>API tokens · Preston</title></svelte:head>

<section>
	<h2>API tokens</h2>
	<p class="hint">
		A token lets a script or an agent use Preston as you. It can read and change your work, and can
		never do more than you can in the places it reaches. It cannot sign in, manage your account or
		other tokens, or use admin powers. The
		<a class="link" href={resolve('/api/docs')}>API reference</a> lists what it can do.
	</p>
	<form class="new" onsubmit={create}>
		<label class="field">
			<span>Name</span>
			<input
				bind:this={nameField}
				bind:value={name}
				maxlength="80"
				required
				placeholder="What will use it"
			/>
		</label>
		<fieldset class="field">
			<legend>What it can do</legend>
			<label><input type="radio" bind:group={access} value="read" /> Read only</label>
			<label><input type="radio" bind:group={access} value="write" /> Read and write</label>
		</fieldset>
		<TokenReach bind:value={reach} notebooks={session.notebooks} legend="Where" />
		<label class="field">
			<span>Expires</span>
			<select bind:value={days}>
				<option value="30">In 30 days</option>
				<option value="90">In 90 days</option>
				<option value="365">In a year</option>
				<option value="never">Never</option>
			</select>
		</label>
		<div>
			<Button
				type="submit"
				variant="primary"
				disabled={busy || !name.trim() || (reach !== null && !reach.length)}>Make a token</Button
			>
		</div>
	</form>
	{#if secret}
		<ShownOnce
			bind:this={shown}
			title={`Your new token, ${secret.name}`}
			note="This is the only time Preston shows it, so copy it now. Preston keeps only a fingerprint of it, so nobody can read it back. Send it as Authorization: Bearer, followed by the token."
			value={secret.value}
			ondone={() => {
				secret = null;
				nameField?.focus();
			}}
		/>
	{/if}
</section>

{#await addresses then Addresses}<Addresses />{/await}

<section>
	<h2>Your tokens</h2>
	<TokenList {tokens} {notebookName} onrevoke={revoke} onreach={(t) => (changing = t)} />
	{#if changing && ChangeReach}
		{#await ChangeReach then Dialog}
			{@const t = changing}
			<Dialog
				token={t}
				notebooks={session.notebooks}
				onsave={(value) => setReach(t, value)}
				onclose={() => (changing = null)}
			/>
		{/await}
	{/if}
	<p class="hint">
		Changes made with a token count as yours. For an agent with a name of its own, make a
		<a class="link" href={resolve('/(app)/settings/bots')}>bot</a>. Change picks what a token
		reaches without a new secret. Making, changing and revoking a token are listed in Recent
		activity, in Settings, Security.
		{#if !session.local}
			Making a token asks for a recent sign-in, and Preston emails you about it.{/if}
	</p>
</section>

<section>
	<h2>What was done with them</h2>
	{#await runList then RunList}
		<RunList empty="Nothing yet. What a token changes shows here, and can be undone." />
	{/await}
</section>

<style>
	.new {
		display: grid;
		gap: var(--space-3);
		max-width: 32rem;
	}
	.field {
		display: grid;
		gap: var(--space-1);
		padding: 0;
		border: none;
		font-size: var(--text-sm);
	}
	.field > span,
	legend {
		padding: 0;
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--text-secondary);
	}
	.field > label {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 28px);
	}
	.field > input,
	select {
		width: 100%;
		height: calc(34px * var(--control-scale));
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-md);
		background: var(--surface-0);
	}
</style>
