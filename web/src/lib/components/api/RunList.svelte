<script lang="ts">
	// What was done with a person's tokens, by a bot of theirs or by their rules, a run at a
	// time, each with its undo.
	import { resolve } from '$app/paths';
	import { api, call, type Schemas } from '../../api/client';
	import { showFailure } from '../../signInAgain';
	import { relative } from '../../time';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';

	interface Props {
		/** One of the person's bots; without one, what was done with their own tokens. */
		botId?: string;
		/** What their rules did instead. */
		rules?: boolean;
		/** What to say when there is nothing. */
		empty: string;
	}

	let { botId, rules = false, empty }: Props = $props();
	let runs = $state<Schemas['AgentRun'][] | null>(null);
	let next = $state<string>();
	let busy = $state<string | null>(null);
	let confirming = $state<string | null>(null);
	/** The newest that isn't undone: after it there is nothing to undo along with it. */
	const newest = $derived(runs?.find((r) => !r.undoneAt)?.id);

	const page = (after?: string) =>
		call(
			api.GET('/me/agent-runs', {
				params: {
					query: {
						...(botId ? { botId } : {}),
						...(rules ? { rules } : {}),
						...(after ? { after } : {})
					}
				}
			})
		);

	$effect(() => {
		let current = true;
		page().then(
			(p) => {
				if (current) ({ items: runs, next } = { next: undefined, ...p });
			},
			(err) => showFailure(err)
		);
		return () => (current = false);
	});

	async function more() {
		busy = 'more';
		try {
			const p = await page(next);
			const there = new Set(runs?.map((r) => r.id));
			runs = [...(runs ?? []), ...p.items.filter((r) => !there.has(r.id))];
			next = p.next;
		} catch (err) {
			showFailure(err);
		} finally {
			busy = null;
		}
	}

	async function undoSince(run: Schemas['AgentRun']) {
		if (confirming !== run.id) {
			confirming = run.id;
			return;
		}
		confirming = null;
		busy = run.id;
		let kept = 0;
		try {
			for (let left = true; left;) {
				const done = await call(
					api.POST('/me/agent-runs/{runId}/undo-since', { params: { path: { runId: run.id } } })
				);
				kept += done.kept;
				left = done.more;
			}
			toasts.show(kept ? 'Undone, but for what is listed' : 'Undone');
		} catch (err) {
			showFailure(err);
		}
		try {
			({ items: runs, next } = { next: undefined, ...(await page()) });
		} catch (err) {
			showFailure(err);
		} finally {
			busy = null;
		}
	}

	async function undo(run: Schemas['AgentRun']) {
		busy = run.id;
		try {
			const done = await call(
				api.POST('/me/agent-runs/{runId}/undo', { params: { path: { runId: run.id } } })
			);
			runs = (runs ?? []).map((r) => (r.id === done.id ? done : r));
			toasts.show(done.kept.length ? 'Undone, but for what is listed' : 'Undone');
		} catch (err) {
			showFailure(err);
		} finally {
			busy = null;
		}
	}

	const things = (n: number) => `${n} other ${n === 1 ? 'thing' : 'things'}`;
</script>

{#snippet note(ws: string, id: string, name: string)}
	<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() plus a query -->
	<a class="link" href={`${resolve('/(app)/notes')}?ws=${ws}&note=${id}`}>{name}</a>
{/snippet}

{#if runs?.length}
	<ul class="runs" aria-label="What was done">
		{#each runs as r (r.id)}
			<li>
				<div class="grow">
					<span>{r.name} <span class="when">{relative(r.lastAt)}</span></span>
					<p class="sub">
						{#each r.notes as n, i (n.id)}{i ? ', ' : ''}{n.made ? 'Made ' : ''}{@render note(
								n.notebookId,
								n.id,
								n.name
							)}{/each}{r.notes.length && r.more ? ' and ' : ''}{r.more ? things(r.more) : ''}
					</p>
					{#if r.kept.length}
						<p class="sub">Not undone:</p>
						<ul class="kept">
							{#each r.kept as k, i (i)}
								<li>{k.name || 'Something you no longer see'}: {k.why}</li>
							{/each}
						</ul>
					{/if}
				</div>
				{#if r.undoneAt}
					<span class="when">Undone</span>
				{:else}
					{#if r.id !== newest}
						<Button
							size="sm"
							title="Undo this and all that is above it"
							aria-label={`${confirming === r.id ? 'Confirm undo of' : 'Undo'} everything since ${r.name} ${relative(r.lastAt)}`}
							disabled={busy !== null}
							onclick={() => undoSince(r)}
							>{confirming === r.id ? 'Confirm' : 'Undo everything since'}</Button
						>
					{/if}
					<Button
						size="sm"
						title="Put back all it changed here, but for what someone has changed since"
						aria-label={`Undo what ${r.name} did ${relative(r.lastAt)}`}
						disabled={busy !== null}
						onclick={() => undo(r)}>Undo</Button
					>
				{/if}
			</li>
		{/each}
	</ul>
	{#if next}
		<Button size="sm" disabled={busy !== null} onclick={more}>Show more</Button>
	{/if}
	<p class="hint">
		Undo puts back all that was changed in one go, but for what someone has changed since. Undo
		everything since does that for one and all above it. You can do it for 30 days.
	</p>
{:else if runs}
	<p class="hint">{empty}</p>
{/if}

<style>
	.runs,
	.kept {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
		font-size: var(--text-sm);
	}
	.runs > li {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		justify-content: flex-end;
		gap: var(--space-2) var(--space-3);
	}
	.kept {
		gap: 0;
		padding-left: var(--space-3);
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	.grow {
		flex: 1 1 14rem;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.sub,
	.when {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
</style>
