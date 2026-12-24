<script lang="ts">
	import { resolve } from '$app/paths';
	import { api, call, type Schemas } from '#lib/api/client.js';
	import Button from '#lib/components/Button.svelte';
	import { part } from '#lib/part.js';
	import { session } from '#lib/session.svelte.js';
	import { showFailure } from '#lib/signInAgain.js';
	import { toasts } from '#lib/toasts.svelte.js';

	type Rule = Schemas['Rule'];
	type Said = Schemas['RuleSaid'];
	interface Named {
		id: string;
		name: string;
	}

	let rules = $state<Rule[] | null>(null);
	let notebookId = $derived(session.notebook?.id ?? session.notebooks[0]?.id ?? '');
	let event = $state<Said['event']>('tag');
	let eventValue = $state('');
	let action = $state<Said['action']>('move');
	let actionValue = $state('');
	let places = $state<Named[]>([]);
	let templates = $state<Named[]>([]);
	let seen = $state<{ notes: Schemas['AgentRunNote'][]; more: number } | null>(null);
	let confirming = $state<string | null>(null);
	let busy = $state(false);
	const runList = part(() => import('#lib/components/api/RunList.svelte')).then((m) => m.default);

	const tag = (s: string) => s.trim().replace(/^#/, '');
	const said = $derived<Said>({
		notebookId,
		event,
		...(event === 'unfiled' ? {} : { eventValue: event === 'tag' ? tag(eventValue) : eventValue }),
		action,
		...(action === 'tag'
			? { actionValue: tag(actionValue) }
			: action === 'move'
				? { actionValue }
				: {})
	});
	// What takes no value.
	const bare = ['unfiled', 'unfile', 'pin'];
	const whole = $derived(
		!!notebookId &&
			(bare.includes(event) || !!said.eventValue) &&
			(bare.includes(action) || !!said.actionValue)
	);

	/** All of a kind of thing in a notebook that has a name, by it. */
	async function named(kind: 'subnotebooks' | 'note-templates', ws: string): Promise<Named[]> {
		const list: Named[] = [];
		let after: string | undefined;
		do {
			const options = {
				params: { path: { notebookId: ws }, query: { limit: 200, ...(after ? { after } : {}) } }
			};
			const page =
				kind === 'subnotebooks'
					? await call(api.GET('/notebooks/{notebookId}/subnotebooks', options))
					: await call(api.GET('/notebooks/{notebookId}/note-templates', options));
			for (const s of page.items) list.push({ id: s.id, name: s.name });
			after = page.next ?? undefined;
		} while (after);
		return list.sort((a, b) => a.name.localeCompare(b.name));
	}

	$effect(() => {
		call(api.GET('/me/rules')).then(
			(list) => (rules = list),
			(err) => showFailure(err)
		);
	});

	$effect(() => {
		const ws = notebookId;
		if (!ws) return;
		const guest = session.notebooks.find((w) => w.id === ws)?.role === 'guest';
		let current = true;
		Promise.all([named('subnotebooks', ws), guest ? [] : named('note-templates', ws)]).then(
			([p, t]) => {
				if (!current) return;
				places = p;
				templates = t;
			},
			(err) => showFailure(err)
		);
		return () => (current = false);
	});

	// What was looked at is of the rule as it was then.
	$effect(() => {
		void said;
		seen = null;
	});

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

	const look = () =>
		run(async () => {
			seen = await call(api.POST('/me/rules/preview', { body: said }));
		});

	const make = (e: SubmitEvent) => {
		e.preventDefault();
		return run(async () => {
			const made = await call(api.POST('/me/rules', { body: said }));
			rules = [...(rules ?? []), made];
			eventValue = actionValue = '';
			toasts.show('The rule is on');
		});
	};

	const turn = (r: Rule) =>
		run(async () => {
			const now = await call(
				api.PATCH('/me/rules/{ruleId}', {
					params: { path: { ruleId: r.id } },
					body: { enabled: !r.enabled }
				})
			);
			rules = (rules ?? []).map((x) => (x.id === now.id ? now : x));
		});

	function remove(r: Rule) {
		if (confirming !== r.id) {
			confirming = r.id;
			return;
		}
		confirming = null;
		void run(async () => {
			await call(api.DELETE('/me/rules/{ruleId}', { params: { path: { ruleId: r.id } } }));
			rules = (rules ?? []).filter((x) => x.id !== r.id);
			toasts.show('Rule deleted');
		});
	}

	const GONE = '(gone)';
	function words(r: Rule): string {
		const about = r.eventName || GONE;
		const to = r.actionName || GONE;
		const when =
			r.event === 'tag'
				? `gets the tag ${about}`
				: r.event === 'place'
					? `comes to ${about}`
					: r.event === 'unfiled'
						? 'comes to Unfiled'
						: `is made from ${about}`;
		const then =
			r.action === 'move'
				? `move it to ${to}`
				: r.action === 'unfile'
					? 'move it to Unfiled'
					: r.action === 'tag'
						? `tag it ${to}`
						: 'pin it';
		return `When a note ${when}, ${then}`;
	}
	const idle = (r: Rule) =>
		(!r.eventName && r.event !== 'unfiled') ||
		(!r.actionName && r.action !== 'pin' && r.action !== 'unfile');
	const notebookName = (id: string) => session.notebooks.find((w) => w.id === id)?.name ?? '';
	const others = (n: number) => `${n} more`;
</script>

<svelte:head><title>Rules · Preston</title></svelte:head>

<section>
	<h2>Rules</h2>
	<p class="hint">
		A rule does something with a note by itself, such as moving one tagged recipe to Recipes. Your
		rules act on what you and your bots do, from the moment you make them, and not on what others
		do.
	</p>
	<form class="new" onsubmit={make}>
		<label class="field">
			<span>In</span>
			<select
				bind:value={
					() => notebookId,
					(v) => {
						notebookId = v;
						if (event !== 'tag') eventValue = '';
						if (action !== 'tag') actionValue = '';
					}
				}
			>
				{#each session.notebooks as w (w.id)}<option value={w.id}>{w.name}</option>{/each}
			</select>
		</label>
		<div class="pair">
			<label class="field">
				<span>When a note</span>
				<select bind:value={() => event, (v) => ((event = v), (eventValue = ''))}>
					<option value="tag">gets a tag</option>
					<option value="place">comes to a subnotebook</option>
					<option value="unfiled">comes to Unfiled</option>
					<option value="template">is made from a template</option>
				</select>
			</label>
			{#if event === 'tag'}
				<label class="field">
					<span>The tag</span>
					<input
						bind:value={eventValue}
						maxlength="100"
						placeholder="recipe"
						autocapitalize="off"
					/>
				</label>
			{:else if event !== 'unfiled'}
				<label class="field">
					<span>{event === 'place' ? 'The subnotebook' : 'The template'}</span>
					<select bind:value={eventValue}>
						<option value="" disabled>Choose one</option>
						{#each event === 'place' ? places : templates as p (p.id)}
							<option value={p.id}>{p.name}</option>
						{/each}
					</select>
				</label>
			{/if}
		</div>
		<div class="pair">
			<label class="field">
				<span>Then</span>
				<select bind:value={() => action, (v) => ((action = v), (actionValue = ''))}>
					<option value="move">move it to a subnotebook</option>
					<option value="unfile">move it to Unfiled</option>
					<option value="tag">tag it</option>
					<option value="pin">pin it</option>
				</select>
			</label>
			{#if action === 'move'}
				<label class="field">
					<span>To</span>
					<select bind:value={actionValue}>
						<option value="" disabled>Choose one</option>
						{#each places as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
					</select>
				</label>
			{:else if action === 'tag'}
				<label class="field">
					<span>With</span>
					<input
						bind:value={actionValue}
						maxlength="100"
						placeholder="recipe"
						autocapitalize="off"
					/>
				</label>
			{/if}
		</div>
		<div class="buttons">
			<Button type="submit" variant="primary" disabled={busy || !whole}>Make the rule</Button>
			<Button disabled={busy || !whole} onclick={look}>See which notes</Button>
		</div>
		<div role="status">
			{#if seen}
				{#if seen.notes.length}
					<p class="hint">
						Of the notes you have now, it would change these. The rule leaves them as they are, and
						acts on those that come after.
					</p>
					<ul class="seen">
						{#each seen.notes as n (n.id)}
							<li>
								<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() plus a query -->
								<a class="link" href={`${resolve('/(app)/notes')}?ws=${n.notebookId}&note=${n.id}`}
									>{n.name}</a
								>
							</li>
						{/each}
						{#if seen.more}<li>{others(seen.more)}</li>{/if}
					</ul>
				{:else}
					<p class="hint">Of the notes you have now, it would change none.</p>
				{/if}
			{/if}
		</div>
	</form>
</section>

<section>
	<h2>Your rules</h2>
	{#if rules?.length}
		<ul class="rules" aria-label="Rules">
			{#each rules as r (r.id)}
				<li>
					<span class="grow">
						{words(r)}
						<span class="sub"
							>{r.enabled ? 'On' : 'Off'} · {notebookName(r.notebookId)}{#if idle(r)}
								· does nothing, since what it names is gone{/if}</span
						>
					</span>
					<Button
						size="sm"
						disabled={busy}
						aria-label={`${r.enabled ? 'Switch off' : 'Switch on'}: ${words(r)}`}
						onclick={() => turn(r)}>{r.enabled ? 'Switch off' : 'Switch on'}</Button
					>
					<Button
						size="sm"
						variant="danger"
						disabled={busy}
						aria-label={`${confirming === r.id ? 'Confirm delete' : 'Delete'}: ${words(r)}`}
						onclick={() => remove(r)}>{confirming === r.id ? 'Confirm delete' : 'Delete'}</Button
					>
				</li>
			{/each}
		</ul>
	{:else if rules}
		<p class="hint">You have no rules.</p>
	{/if}
</section>

<section>
	<h2>What they did</h2>
	{#await runList then RunList}
		<RunList rules empty="Nothing yet. What a rule changes shows here, and can be undone." />
	{/await}
</section>

<style>
	.new {
		display: grid;
		gap: var(--space-3);
		max-width: 36rem;
	}
	.pair {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-3);
	}
	.field {
		display: grid;
		gap: var(--space-1);
		min-width: 0;
		font-size: var(--text-sm);
	}
	.field > span {
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--text-secondary);
	}
	input,
	select {
		width: 100%;
		height: calc(34px * var(--control-scale));
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-md);
		background: var(--surface-0);
	}
	.buttons {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.seen {
		margin: var(--space-1) 0 0;
		padding-left: var(--space-4);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	.rules {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.rules li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}
	.grow {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.sub {
		display: block;
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	@media (max-width: 720px) {
		.pair {
			grid-template-columns: 1fr;
		}
		.rules li {
			flex-wrap: wrap;
		}
		.rules .grow {
			flex-basis: 100%;
		}
	}
</style>
