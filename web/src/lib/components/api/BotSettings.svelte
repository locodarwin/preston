<script lang="ts">
	// One bot, opened in Settings, Bots: its picture and name, the places its person ticks,
	// its tokens, what it did, and ending it.
	import { tick } from 'svelte';
	import { api, call, type Schemas } from '../../api/client';
	import type { Place } from '../../agentPlaces';
	import { session } from '../../session.svelte';
	import { showFailure } from '../../signInAgain';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import ProfilePicture from '../ProfilePicture.svelte';
	import TextInput from '../TextInput.svelte';
	import PlacePicker from './PlacePicker.svelte';
	import RunList from './RunList.svelte';
	import ShownOnce from './ShownOnce.svelte';
	import TokenList from './TokenList.svelte';

	interface Props {
		bot: Schemas['Bot'];
		/** The bot as it is now, or null when it is deleted. */
		onchange: (bot: Schemas['Bot'] | null) => void;
	}

	let { bot, onchange }: Props = $props();
	const path = $derived({ params: { path: { botId: bot.id } } });

	let name = $derived(bot.name);
	let places = $derived<Place[]>(bot.places);
	const key = (list: Place[]) =>
		list
			.map((p) => `${p.notebookId} ${p.place} ${p.subnotebookId ?? ''}`)
			.sort()
			.join();
	const moved = $derived(key(places) !== key(bot.places));

	let tokenName = $state('');
	let access = $state<'read' | 'write'>('write');
	let days = $state('90');
	let secret = $state<{ name: string; value: string } | null>(null);
	let shown = $state<ReturnType<typeof ShownOnce>>();
	let busy = $state(false);
	let confirming = $state(false);

	/** Does something that answers with the bot, and says so. */
	async function run(what: () => Promise<void>) {
		busy = true;
		try {
			await what();
		} catch (err) {
			showFailure(err);
		} finally {
			busy = false;
		}
	}

	const change = (body: { name?: string; places?: Place[] }, said: string) =>
		run(async () => {
			onchange(await call(api.PATCH('/me/bots/{botId}', { ...path, body })));
			toasts.show(said);
		});

	async function savePicture(png: Blob) {
		const body = new FormData();
		body.append('file', png, 'picture.png');
		const res = await fetch(`/api/v1/me/bots/${bot.id}/avatar`, { method: 'PUT', body });
		if (!res.ok)
			throw new Error(
				(await res.json().catch(() => ({}))).message ?? 'The picture could not be saved.'
			);
		onchange(await res.json());
		toasts.show('Picture saved');
	}

	async function removePicture() {
		onchange(await call(api.DELETE('/me/bots/{botId}/avatar', path)));
		toasts.show('Picture removed');
	}

	const makeToken = () =>
		run(async () => {
			const made = await call(
				api.POST('/me/bots/{botId}/tokens', {
					...path,
					body: {
						name: tokenName,
						canWrite: access === 'write',
						...(days === 'never' ? {} : { expiresInDays: Number(days) })
					}
				})
			);
			secret = { name: made.token.name, value: made.secret };
			tokenName = '';
			onchange({ ...bot, tokens: [made.token, ...bot.tokens] });
			await tick();
			shown?.focus();
		});

	const revoke = (t: Schemas['ApiToken']) =>
		run(async () => {
			await call(
				api.DELETE('/me/bots/{botId}/tokens/{tokenId}', {
					params: { path: { botId: bot.id, tokenId: t.id } }
				})
			);
			onchange({ ...bot, tokens: bot.tokens.filter((x) => x.id !== t.id) });
			toasts.show(`Revoked ${t.name}`);
		});

	function remove() {
		if (!confirming) {
			confirming = true;
			return;
		}
		void run(async () => {
			await call(api.DELETE('/me/bots/{botId}', path));
			toasts.show(`Deleted ${bot.name}`);
			onchange(null);
		});
	}

	const notebookName = (id: string) =>
		session.notebooks.find((w) => w.id === id)?.name ?? 'A notebook you left';
</script>

<div class="bot" role="group" aria-label={`Settings of ${bot.name}`}>
	<ProfilePicture
		name={bot.name}
		picture={bot.avatar}
		label={`Picture of ${bot.name}`}
		save={savePicture}
		remove={removePicture}
	/>
	<form
		class="row"
		onsubmit={(e) => {
			e.preventDefault();
			void change({ name }, 'Name saved');
		}}
	>
		<div class="grow"><TextInput label="Name" maxlength={60} required bind:value={name} /></div>
		<Button type="submit" disabled={busy || !name.trim() || name === bot.name}>Save</Button>
	</form>

	<div class="part">
		<h3>Where it may work</h3>
		<p class="hint">
			Nothing is ticked at first. It sees and changes only what you tick, and never more than you
			can yourself. What it puts in Unfiled goes in yours.
		</p>
		<PlacePicker notebooks={session.notebooks} bind:value={places} />
		<div>
			<Button disabled={busy || !moved} onclick={() => change({ places }, 'Places saved')}
				>Save places</Button
			>
		</div>
	</div>

	<div class="part">
		<h3>Its tokens</h3>
		<form
			class="part"
			onsubmit={(e) => {
				e.preventDefault();
				void makeToken();
			}}
		>
			<TextInput
				label="Name of the token"
				maxlength={80}
				required
				placeholder="Where it runs"
				bind:value={tokenName}
			/>
			<div class="row">
				<label class="field">
					<span>What it can do</span>
					<select bind:value={access}>
						<option value="write">Read and write</option>
						<option value="read">Read only</option>
					</select>
				</label>
				<label class="field">
					<span>Expires</span>
					<select bind:value={days}>
						<option value="30">In 30 days</option>
						<option value="90">In 90 days</option>
						<option value="365">In a year</option>
						<option value="never">Never</option>
					</select>
				</label>
				<Button type="submit" disabled={busy || !tokenName.trim()}>Make a token</Button>
			</div>
		</form>
		{#if secret}
			<ShownOnce
				bind:this={shown}
				title={`The new token, ${secret.name}`}
				note="This is the only time Preston shows it, so copy it now, and give it to the agent with the address below."
				value={secret.value}
				ondone={() => (secret = null)}
			/>
		{/if}
		<TokenList tokens={bot.tokens} {notebookName} onrevoke={revoke} empty="It has no tokens." />
	</div>

	<div class="part">
		<h3>What it did</h3>
		<RunList botId={bot.id} empty="Nothing yet." />
	</div>

	<div class="part">
		<h3>Delete it</h3>
		<p class="hint">Its tokens stop working. What it did stays, under its name.</p>
		<div>
			<Button variant="danger" disabled={busy} onclick={remove}
				>{confirming ? `Confirm: delete ${bot.name}` : `Delete ${bot.name}`}</Button
			>
		</div>
	</div>
</div>

<style>
	.bot {
		display: grid;
		gap: var(--space-5);
		max-width: 36rem;
		padding: var(--space-3) 0 var(--space-4);
	}
	.part {
		display: grid;
		gap: var(--space-2);
	}
	h3 {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: 600;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: var(--space-2);
	}
	.grow {
		flex: 1;
		min-width: 0;
	}
	.field {
		display: grid;
		gap: var(--space-1);
	}
	.field > span {
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--text-secondary);
	}
	select {
		height: calc(34px * var(--control-scale));
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-md);
		background: var(--surface-0);
	}
</style>
