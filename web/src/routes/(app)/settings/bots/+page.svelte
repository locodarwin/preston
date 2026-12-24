<script lang="ts">
	import { resolve } from '$app/paths';
	import { api, call, type Schemas } from '#lib/api/client.js';
	import { reachOf } from '#lib/agentPlaces.js';
	import Avatar from '#lib/components/Avatar.svelte';
	import Button from '#lib/components/Button.svelte';
	import TextInput from '#lib/components/TextInput.svelte';
	import Addresses from '#lib/components/api/Addresses.svelte';
	import { part } from '#lib/part.js';
	import { session } from '#lib/session.svelte.js';
	import { showFailure } from '#lib/signInAgain.js';
	import { toasts } from '#lib/toasts.svelte.js';

	type Bot = Schemas['Bot'];

	let bots = $state<Bot[] | null>(null);
	let open = $state<string | null>(null);
	let name = $state('');
	const Opened = $derived(
		open
			? part(
					() => import('#lib/components/api/BotSettings.svelte'),
					() => (open = null)
				).then((m) => m.default)
			: null
	);
	let busy = $state(false);

	const notebookName = (id: string) =>
		session.notebooks.find((w) => w.id === id)?.name ?? 'A notebook you left';

	$effect(() => {
		call(api.GET('/me/bots')).then(
			(list) => (bots = list),
			(err) => showFailure(err)
		);
	});

	async function make(e: SubmitEvent) {
		e.preventDefault();
		busy = true;
		try {
			const made = await call(api.POST('/me/bots', { body: { name } }));
			bots = [...(bots ?? []), made];
			open = made.id;
			name = '';
		} catch (err) {
			showFailure(err);
		} finally {
			busy = false;
		}
	}

	async function turn(b: Bot) {
		busy = true;
		try {
			const now = await call(
				api.PATCH('/me/bots/{botId}', {
					params: { path: { botId: b.id } },
					body: { off: !b.off }
				})
			);
			changed(b.id, now);
			toasts.show(now.off ? `${now.name} is off` : `${now.name} is on`);
		} catch (err) {
			showFailure(err);
		} finally {
			busy = false;
		}
	}

	function changed(id: string, bot: Bot | null) {
		bots = (bots ?? []).flatMap((b) => (b.id !== id ? [b] : bot ? [bot] : []));
	}
</script>

<svelte:head><title>Bots · Preston</title></svelte:head>

<section>
	<h2>Bots</h2>
	<p class="hint">
		A bot is an agent with a name, a picture and tokens of its own. What it writes, moves and
		comments on shows under its name. To set one up, make it, tick where it may work, make a token,
		and give the agent the token and the address below. For a script that works as you, make an
		<a class="link" href={resolve('/(app)/settings/tokens')}>API token</a> instead.
	</p>
	<form class="new" onsubmit={make}>
		<div class="grow">
			<TextInput label="Name of a new bot" maxlength={60} required bind:value={name} />
		</div>
		<Button type="submit" variant="primary" disabled={busy || !name.trim()}>Make a bot</Button>
	</form>
	{#if bots?.length}
		<ul class="bots" aria-label="Bots">
			{#each bots as b (b.id)}
				<li>
					<div class="head">
						<Avatar name={b.name} src={b.avatar} size={32} />
						<span class="grow">
							{b.name}
							<span class="sub"
								>{b.off ? 'Off' : 'On'} · {reachOf(b.places, notebookName).text} · {b.tokens
									.length === 1
									? '1 token'
									: `${b.tokens.length} tokens`}</span
							>
						</span>
						<Button
							size="sm"
							title={b.off ? 'Let its tokens work again' : 'Stop all its tokens working, at once'}
							aria-label={b.off ? `Switch on ${b.name}` : `Switch off ${b.name}`}
							disabled={busy}
							onclick={() => turn(b)}>{b.off ? 'Switch on' : 'Switch off'}</Button
						>
						<Button
							size="sm"
							aria-expanded={open === b.id}
							aria-label={`Set up ${b.name}`}
							onclick={() => (open = open === b.id ? null : b.id)}
							>{open === b.id ? 'Close' : 'Set up'}</Button
						>
					</div>
					{#if open === b.id && Opened}
						{#await Opened then BotSettings}
							<BotSettings bot={b} onchange={(now) => changed(b.id, now)} />
						{/await}
					{/if}
				</li>
			{/each}
		</ul>
	{:else if bots}
		<p class="hint">You have no bots.</p>
	{/if}
</section>

<Addresses />

<style>
	.new,
	.head {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}
	.new {
		align-items: end;
		max-width: 32rem;
	}
	.grow {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.bots {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.sub {
		display: block;
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	@media (max-width: 720px) {
		.head {
			flex-wrap: wrap;
		}
		.head .grow {
			flex-basis: 60%;
		}
	}
</style>
