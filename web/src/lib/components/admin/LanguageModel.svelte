<script lang="ts">
	// Settings, Admin, Language model: where the models are that answer questions, say what
	// notes mean and turn speech into text, their names and keys. A key is never sent back here.
	import { resolve } from '$app/paths';
	import { announce } from '../../announce.svelte';
	import { api, ApiError, call, messageOf, type Schemas } from '../../api/client';
	import { showFailure } from '../../signInAgain';
	import { toasts } from '../../toasts.svelte';
	import { uuid } from '../../uuid';
	import Button from '../Button.svelte';

	type Which = 'answers' | 'meaning' | 'speech';
	const PARTS: { which: Which; title: string; hint: string; model: string; address: string }[] = [
		{
			which: 'answers',
			title: 'For answers',
			hint: 'Answers questions from notes, and sums up long ones.',
			model: 'llama3.2',
			address: 'http://192.168.1.20:11434/v1'
		},
		{
			which: 'meaning',
			title: 'For meaning',
			hint: 'Finds notes by what they mean. This is another kind of model, for embeddings. It often runs at the same address.',
			model: 'nomic-embed-text',
			address: 'http://192.168.1.20:11434/v1'
		},
		{
			which: 'speech',
			title: 'For speech',
			hint: 'Turns voice notes into text. This is a server of its own kind, for the common transcriptions API, as servers for Whisper have. If it knows no names of models, write whisper-1.',
			model: 'whisper-1',
			address: 'http://192.168.1.20:8000/v1'
		}
	];
	const id = `model-${uuid()}`;

	let saved = $state<Schemas['AskingState'] | null>(null);
	const empty = () => ({ address: '', model: '', key: '' });
	let typed = $state({ answers: empty(), meaning: empty(), speech: empty() });
	let tried = $state<Partial<Record<Which, Schemas['AskingTried']>>>({});
	let busy = $state<'' | 'try' | 'save'>('');
	let error = $state('');

	function fill(s: Schemas['AskingState']) {
		saved = s;
		for (const { which } of PARTS)
			typed[which] = { address: s[which].address, model: s[which].model, key: '' };
	}
	$effect(() => {
		void call(api.GET('/admin/asking'))
			.then(fill)
			.catch((err) => (error = messageOf(err)));
	});

	async function work(what: 'try' | 'save', run: () => Promise<void>) {
		error = '';
		tried = {};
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
			announce(PARTS.map((p) => tried[p.which]?.message ?? '').join(' '));
		});
	const save = (e: SubmitEvent) => {
		e.preventDefault();
		void work('save', async () => {
			fill(await call(api.PUT('/admin/asking', { body: $state.snapshot(typed) })));
			toasts.show('Saved');
		});
	};
	const isSet = $derived(PARTS.some((p) => typed[p.which].address.trim()));
</script>

<section aria-labelledby="{id}-title">
	<h2 id="{id}-title">Language model</h2>
	<p class="hint">
		Preston has none of its own. Give it the address of one that speaks the common chat completions
		and embeddings API: a program on your own computer or network, or a service. Until then nobody's
		notes are sent anywhere. After it, each person turns it on for their own notebooks in
		<a href={resolve('/(app)/settings/asking')}>Ask your notes</a>, and is told where they go. When
		you change to another computer, they turn it on again.
	</p>
	{#if saved}
		<form onsubmit={save}>
			{#each PARTS as p (p.which)}
				{@const is = saved[p.which]}
				<fieldset disabled={is.fixed}>
					<legend>{p.title}</legend>
					<p class="hint">
						{p.hint}
						{#if is.fixed}It is set where this server is started, so it can't be changed here.{/if}
					</p>
					<div class="fields">
						<label class="wide">
							<span>Address</span>
							<input
								bind:value={typed[p.which].address}
								inputmode="url"
								autocomplete="off"
								spellcheck="false"
								placeholder={p.address}
							/>
						</label>
						<label>
							<span>Name of the model</span>
							<input
								bind:value={typed[p.which].model}
								autocomplete="off"
								spellcheck="false"
								placeholder={p.model}
								required={!!typed[p.which].address.trim()}
							/>
						</label>
						<label>
							<span>Key, if it needs one</span>
							<input
								bind:value={typed[p.which].key}
								type="password"
								autocomplete="new-password"
								placeholder={is.keySaved ? 'Saved; leave empty to keep it' : ''}
							/>
						</label>
					</div>
					{#if is.problem}<p class="problem">{is.problem}</p>{/if}
					{#if tried[p.which]}
						<p class:problem={!tried[p.which]!.ok} class:ok={tried[p.which]!.ok}>
							{tried[p.which]!.message}
						</p>
					{/if}
				</fieldset>
			{/each}
			{#if saved.meaning.address}
				<p class="hint">
					{saved.read === 1 ? '1 note has' : `${saved.read.toLocaleString('en-US')} notes have`} been
					read for what they mean.
					{#if saved.trouble}Reading stopped for now: {saved.trouble}{/if}
				</p>
			{/if}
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
	legend {
		padding: 0 var(--space-1);
		font-weight: 600;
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
