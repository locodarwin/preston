<script lang="ts">
	// Settings, Voice to text: from which notebooks voice notes may be sent to the server that
	// turns them into text. Off until the person turns it on, and in plain words what leaves this Preston then, and where to.
	import { resolve } from '$app/paths';
	import { api, call, messageOf } from '../../api/client';
	import { about } from '../../recording/about.svelte';
	import { helpHref } from '../../help/links';
	import { preferences } from '../../preferences.svelte';
	import { session } from '../../session.svelte';
	import { toasts } from '../../toasts.svelte';
	import Checkbox from '../Checkbox.svelte';

	let error = $state('');
	$effect(() => {
		void about.load().catch((err) => (error = messageOf(err)));
	});

	const now = $derived(about.now);
	const known = $derived(new Map(now.notebooks.map((n) => [n.id, n])));
	const mine = $derived(session.notebooks.filter((w) => known.get(w.id)?.mine));
	const others = $derived(
		session.notebooks.filter((w) => known.get(w.id) && !known.get(w.id)!.mine)
	);

	/** Turns one on or off. The box goes back when it could not be. */
	async function turn(ws: string | null, on: boolean) {
		const body = { on, to: now.to };
		try {
			await call(
				ws
					? api.PUT('/notebooks/{notebookId}/asking', {
							params: { path: { notebookId: ws } },
							body
						})
					: api.PUT('/asking/own', { body })
			);
		} catch (err) {
			toasts.error(messageOf(err));
		}
		await about.load().catch(() => {});
	}
</script>

<section>
	<h2>Voice to text</h2>
	{#if error}
		<p class="hint" role="alert">{error}</p>
	{:else if !about.known}
		<p class="hint">Loading…</p>
	{:else if !now.to}
		<p class="hint">
			This Preston has no server that turns voice notes into text, so none are sent anywhere.
			{#if session.user?.isInstanceAdmin}
				<a href={resolve('/(app)/settings/admin/voice')}>Set one up in Admin</a>.
			{:else}
				Its admin can set one up.
			{/if}
		</p>
	{:else}
		<p class="hint">
			This Preston has voice notes turned into text by a server at <strong>{now.to}</strong>. The
			recording goes there, without its name or anything else of the note. What happens to it there
			is up to whoever runs it.
		</p>
		<p class="hint">
			Nothing is sent from a notebook that is not turned on here, whoever presses it. Turned on,
			everyone in the notebook can use it, each with the notes they can see.
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- helpHref resolves it -->
			<a href={helpHref({ topic: 'voice-to-text' })}>More in Help</a>
		</p>
	{/if}
</section>

{#if now.to}
	<section>
		<h2>Your notebooks</h2>
		<ul class="rows">
			{#each mine as w (w.id)}
				<li>
					<Checkbox
						label={`Send voice notes in ${w.name} to ${now.to}`}
						bind:checked={() => !!known.get(w.id)?.on, (on) => void turn(w.id, on)}
					/>
				</li>
			{/each}
		</ul>
	</section>
	<section>
		<h2>What only you see</h2>
		<ul class="rows">
			<li>
				<div class="grow">
					<Checkbox
						label={`Send those in my Unfiled and my private subnotebooks to ${now.to}`}
						bind:checked={() => now.own, (on) => void turn(null, on)}
					/>
					<span class="sub">Only from notebooks that are turned on too.</span>
				</div>
			</li>
		</ul>
	</section>
	<section>
		<h2>By themselves</h2>
		<Checkbox
			label="Turn my voice notes into text by themselves"
			bind:checked={() => preferences.current.voiceText, (on) => preferences.set({ voiceText: on })}
		/>
		<p class="hint">
			Each one you record in a notebook that is turned on is sent as soon as it is on the server.
			Off, only those are where you press Turn into text on the player.
		</p>
	</section>
	{#if others.length}
		<section>
			<h2>Notebooks of others</h2>
			<p class="hint">Their owners decide.</p>
			<ul class="rows">
				{#each others as w (w.id)}
					<li>
						<span class="grow">{w.name}</span>
						<span class="sub">{known.get(w.id)?.on ? 'On' : 'Off'}</span>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
{/if}

<style>
	a {
		color: var(--accent-text);
		text-decoration: underline;
	}
</style>
