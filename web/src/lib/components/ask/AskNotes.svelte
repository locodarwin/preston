<script lang="ts">
	// Ask your notes: a question, and an answer from the notes one may read, as it is written,
	// each part with a link to the paragraph it came from. Nothing of it is kept but by
	// pressing Keep as a note.
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { announce } from '../../announce.svelte';
	import { messageOf } from '../../api/client';
	import { about } from '../../ask/about.svelte';
	import { answer, type Place } from '../../ask/answer.svelte';
	import { documentOf, plainOf, sourceHref } from '../../ask/pieces';
	import { copyText } from '../../clipboard';
	import { noteHref } from '../../notes';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import { createNote } from '../../sync/notes';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';

	const uid = $props.id();
	const ws = $derived(session.notebook?.id ?? '');
	const replica = $derived(engine.replica(ws));

	let failed = $state('');
	let field = $state<HTMLTextAreaElement>();
	untrack(() => {
		if (ui.question !== null) {
			// Another question than the one there is an answer to.
			if (ui.question && ui.question !== answer.asked) answer.clear();
			if (ui.question) answer.question = ui.question;
		}
		about.load().catch((err) => (failed = messageOf(err)));
	});
	$effect(() => {
		field?.focus();
		untrack(() => field?.select());
	});

	const here = $derived(about.isOn(ws));
	const on = $derived(session.notebooks.filter((n) => about.isOn(n.id)));
	/** What there is to ask, by the value of its choice. */
	const places = $derived<{ id: string; name: string; place: Place }[]>([
		...(here
			? [
					{ id: ws, name: session.notebook!.name, place: { ws, subnotebook: null } },
					...(replica?.subnotebooks() ?? []).map((p) => ({
						id: p.id,
						name: `${session.notebook!.name}, ${p.name}`,
						place: { ws, subnotebook: p.id }
					}))
				]
			: []),
		...(on.length > (here ? 1 : 0)
			? [{ id: '', name: 'All my notebooks', place: { ws: null, subnotebook: null } }]
			: [])
	]);
	let picked = $state(
		untrack(() => {
			const p = answer.place;
			return p ? (p.subnotebook ?? p.ws ?? '') : (session.notebook?.id ?? '');
		})
	);
	const chosen = $derived(places.find((p) => p.id === picked) ?? places[0]);

	const { bits, sources } = $derived(answer.read);
	const done = $derived(!!answer.end || (answer.stopped && bits.length > 0));

	async function ask() {
		if (answer.busy || !chosen) return;
		if (!answer.question.trim()) return field?.focus();
		await answer.ask(chosen.place);
		if (answer.end) announce(answer.end.nothing ? NOTHING : plainOf(answer.read.bits));
	}
	const NOTHING = "Your notes don't say.";

	function keys(e: KeyboardEvent) {
		if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
		e.preventDefault();
		void ask();
	}

	let keeping = $state(false);
	/** Into Unfiled, where only they see it: it may say what others don't see. */
	async function keep() {
		if (keeping) return;
		keeping = true;
		try {
			const { writeMarkdown } = await import('../../docs/writeMarkdown');
			const body = writeMarkdown(documentOf(bits));
			const id = await createNote(ws, { subnotebookId: null, title: answer.asked, body });
			ui.close();
			toasts.show('Kept in Unfiled');
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it
			await goto(noteHref({ id }));
		} catch (err) {
			toasts.error(messageOf(err));
		} finally {
			keeping = false;
		}
	}
	async function copy() {
		if (await copyText(plainOf(bits))) toasts.show('Copied');
	}
</script>

<Modal title="Ask your notes" onclose={() => ui.close()} onsubmit={ask} wide top>
	{#if about.known && !about.now.answers}
		<p>
			This Preston has no language model that answers questions.
			{#if session.user?.isInstanceAdmin}<a href={resolve('/(app)/settings/admin/model')}
					>Set one up in Admin</a
				>.{/if}
		</p>
	{:else if about.known && !on.length}
		<p>
			The language model may not read any of your notebooks yet. <a
				href={resolve('/(app)/settings/asking')}>See what it would read, and turn it on</a
			>.
		</p>
	{:else}
		<textarea
			bind:this={field}
			bind:value={answer.question}
			rows="2"
			maxlength="1000"
			aria-label="Your question"
			placeholder="When did I last have the car serviced?"
			onkeydown={keys}></textarea>
		<div class="where">
			<label for="{uid}-in">Ask</label>
			<select id="{uid}-in" value={chosen?.id} onchange={(e) => (picked = e.currentTarget.value)}>
				{#each places as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
			</select>
		</div>
		{#if failed && !about.known}<p class="problem" role="alert">{failed}</p>{/if}
		{#if answer.busy || answer.asked}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- sourceHref resolves them -->
			<section aria-label="Answer" aria-busy={answer.busy}>
				{#if answer.end?.nothing}
					<p>{NOTHING}</p>
				{:else if bits.length}
					<div class="answer">
						{#each bits as bit, i (i)}{#if 'text' in bit}{bit.text}{:else}<a
									class="from"
									href={sourceHref(bit.source)}
									title={bit.source.name}
									aria-label="From {bit.source.name || 'Untitled'}"
									onclick={() => ui.close()}>{bit.number}</a
								>{/if}{/each}
					</div>
				{:else if answer.busy}
					<p>Reading your notes…</p>
				{/if}
				{#if answer.error}<p class="problem" role="alert">{answer.error}</p>{/if}
				{#if answer.stopped}<p>Stopped.</p>{/if}
				{#if answer.end && !answer.end.nothing && !answer.end.linked}
					<p>It names no note for this, so look for yourself before you rely on it.</p>
				{/if}
				{#if sources.length}
					<ol aria-label="Where it is from">
						{#each sources as s, i (i)}
							<li>
								<a href={sourceHref(s)} onclick={() => ui.close()}>
									<span class="number">{i + 1}</span>
									<span class="note">
										<span class="name">{s.name || 'Untitled'}</span>
										{#if s.words}<span class="words">{s.words}</span>{/if}
									</span>
								</a>
							</li>
						{/each}
					</ol>
				{/if}
				{#if done && !answer.end?.nothing}
					<div class="keep">
						<Button size="sm" onclick={copy}>Copy</Button>
						<Button size="sm" aria-disabled={keeping} onclick={keep}>Keep as a note</Button>
					</div>
				{/if}
			</section>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{/if}
		<p class="to">
			Your question and what fits it go to {about.now.to ||
				'the language model'}.{#if about.known && !about.now.own}&nbsp;Your Unfiled and private
				subnotebooks are left out, as <a href={resolve('/(app)/settings/asking')}>Settings</a> says.{/if}
		</p>
	{/if}
	{#snippet foot()}
		<Button onclick={() => ui.close()}>Close</Button>
		{#if answer.busy}
			<Button onclick={() => answer.stop()}>Stop</Button>
		{:else}
			<Button type="submit" variant="primary" aria-disabled={!chosen || !answer.question.trim()}
				>Ask</Button
			>
		{/if}
	{/snippet}
</Modal>

<style>
	textarea {
		width: 100%;
		min-width: 0;
		padding: var(--space-2) var(--space-3);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--input-bg);
		color: var(--input-text);
		font: inherit;
		resize: vertical;
	}
	.where {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	select {
		min-width: 0;
		min-height: max(var(--tap-min), calc(28px * var(--control-scale)));
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--border-strong);
		border-radius: var(--radius-md);
		background: var(--surface-1);
		color: var(--text-primary);
		font-size: var(--text-sm);
	}
	section {
		display: grid;
		gap: var(--space-3);
		padding-top: var(--space-3);
		border-top: var(--border-width) solid var(--border);
	}
	.answer {
		line-height: 1.6;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	a {
		color: var(--accent-text);
		text-decoration: underline;
	}
	.keep {
		display: flex;
		gap: var(--space-2);
	}
	/* Small, in the line. The list under it has the same as rows to press. */
	.from {
		display: inline;
		margin-left: 2px;
		padding: 1px 6px;
		border-radius: var(--radius-full);
		background: var(--accent-soft);
		color: var(--text-primary);
		font-size: var(--text-xs);
		font-weight: 600;
		text-align: center;
		text-decoration: none;
	}
	ol {
		display: grid;
		gap: 2px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li a {
		display: flex;
		gap: var(--space-3);
		min-height: var(--tap-min);
		padding: var(--space-2);
		border-radius: var(--radius-md);
		color: var(--text-secondary);
		text-decoration: none;
	}
	li a:hover {
		background: var(--surface-2);
	}
	.number {
		flex: none;
		width: 1.5em;
		font-size: var(--text-xs);
		font-weight: 600;
		line-height: 1.6;
		text-align: center;
	}
	.note {
		display: grid;
		min-width: 0;
	}
	.name {
		color: var(--text-primary);
		font-size: var(--text-sm);
		font-weight: 550;
	}
	.words {
		overflow: hidden;
		font-size: var(--text-xs);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	section > .problem,
	.problem {
		color: var(--danger);
	}
	.to {
		font-size: var(--text-xs);
	}
</style>
