<script lang="ts">
	// Settings, Admin, Voice to text: where the server is that turns speech into text, its model
	// and key. The key is never sent back here.
	import { resolve } from '$app/paths';
	import { announce } from '../../announce.svelte';
	import { api, ApiError, call, messageOf, type Schemas } from '../../api/client';
	import { showFailure } from '../../signInAgain';
	import { toasts } from '../../toasts.svelte';
	import { uuid } from '../../uuid';
	import Button from '../Button.svelte';

	const id = `speech-${uuid()}`;

	let saved = $state<Schemas['AskingModelState'] | null>(null);
	let typed = $state({ address: '', model: '', key: '' });
	let tried = $state<Schemas['AskingTried'] | null>(null);
	let busy = $state<'' | 'try' | 'save'>('');
	let error = $state('');

	function fill(s: Schemas['AskingModelState']) {
		saved = s;
		typed = { address: s.address, model: s.model, key: '' };
	}
	$effect(() => {
		void call(api.GET('/admin/asking'))
			.then(fill)
			.catch((err) => (error = messageOf(err)));
	});

	async function work(what: 'try' | 'save', run: () => Promise<void>) {
		error = '';
		tried = null;
		busy = what;
		try {
			await run();
		} catch (err) {
			error = messageOf(err);
			if (err instanceof ApiError && err.code === 'sign_in_again') showFailure(err);
		} finally {
			busy = '';
		}
	}
	const tryIt = () =>
		work('try', async () => {
			tried = await call(api.POST('/admin/asking/try', { body: $state.snapshot(typed) }));
			announce(tried.message);
		});
	const save = (e: SubmitEvent) => {
		e.preventDefault();
		void work('save', async () => {
			fill(await call(api.PUT('/admin/asking', { body: $state.snapshot(typed) })));
			toasts.show('Saved');
		});
	};
	const isSet = $derived(!!typed.address.trim());
</script>

<section aria-labelledby="{id}-title">
	<h2 id="{id}-title">Voice to text</h2>
	<p class="hint">
		Preston turns no speech into text of its own. Give it the address of a server with the common
		transcriptions API, as servers for Whisper have: on your own computer or network, or a service.
		Until then no voice note is sent anywhere. After it, each person turns it on for their own
		notebooks in <a href={resolve('/(app)/settings/voice')}>Settings, Voice to text</a>, and is told
		where they go. When you change to another computer, they turn it on again.
	</p>
	{#if saved}
		<form onsubmit={save}>
			<fieldset disabled={saved.fixed}>
				{#if saved.fixed}
					<p class="hint">It is set where this server is started, so it can't be changed here.</p>
				{/if}
				<div class="fields">
					<label class="wide">
						<span>Address</span>
						<input
							bind:value={typed.address}
							inputmode="url"
							autocomplete="off"
							spellcheck="false"
							placeholder="http://192.168.1.20:8000/v1"
						/>
					</label>
					<label>
						<span>Name of the model</span>
						<input
							bind:value={typed.model}
							autocomplete="off"
							spellcheck="false"
							placeholder="whisper-1"
							required={!!typed.address.trim()}
						/>
					</label>
					<label>
						<span>Key, if it needs one</span>
						<input
							bind:value={typed.key}
							type="password"
							autocomplete="new-password"
							placeholder={saved.keySaved ? 'Saved; leave empty to keep it' : ''}
						/>
					</label>
				</div>
				{#if saved.problem}<p class="problem">{saved.problem}</p>{/if}
				{#if tried}
					<p class:problem={!tried.ok} class:ok={tried.ok}>
						{tried.message}
					</p>
				{/if}
			</fieldset>
			{#if error}<p class="problem" role="alert">{error}</p>{/if}
			<div class="actions">
				<Button disabled={!!busy || !isSet} onclick={tryIt}
					>{busy === 'try' ? 'Trying…' : 'Try it'}</Button
				>
				<Button type="submit" variant="primary" disabled={!!busy}>Save</Button>
			</div>
		</form>
	{:else if error}
		<p class="problem" role="alert">{error}</p>
	{:else}
		<p class="hint">Loading…</p>
	{/if}
</section>

<style>
	a {
		color: var(--accent-text);
		text-decoration: underline;
	}
	form,
	fieldset {
		display: grid;
		gap: var(--space-3);
	}
	fieldset {
		min-width: 0;
		margin: 0;
		padding: var(--space-3) var(--space-4) var(--space-4);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
	}
	.fields {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
		gap: var(--space-3) var(--space-4);
	}
	.wide {
		grid-column: 1 / -1;
	}
	label {
		display: grid;
		gap: var(--space-1);
	}
	label span {
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	input {
		min-width: 0;
		height: max(var(--tap-min), calc(34px * var(--control-scale)));
		padding: 0 calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	input::placeholder {
		color: var(--input-placeholder);
	}
	input:focus-visible {
		border-color: var(--accent);
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}
	.problem,
	.ok {
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	.problem {
		color: var(--danger);
	}
	.ok {
		color: var(--accent-text);
	}
</style>
