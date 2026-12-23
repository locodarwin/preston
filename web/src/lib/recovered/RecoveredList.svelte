<script lang="ts">
	// The recovered text on this device: what each was, where it belonged,
	// when it was written and why it is here, to copy, save or
	// delete. Nothing here is sent anywhere.
	import { liveQuery } from 'dexie';
	import { copyText } from '../clipboard';
	import Button from '../components/Button.svelte';
	import EmptyState from '../components/EmptyState.svelte';
	import { session } from '../session.svelte';
	import { relative } from '../time';
	import { toasts } from '../toasts.svelte';
	import { recoveredDB, recoveredFor, textOf, type Recovered } from './store';

	let { user }: { user: string } = $props();

	const KINDS: Record<Recovered['kind'], string> = {
		project: 'Project',
		series: 'Series',
		section: 'Section',
		page: 'Page',
		comment: 'Comment on a page',
		drawing: 'Drawing on a page',
		template: 'Page template',
		jot: 'Jot',
		word: 'Word for the dictionary'
	};

	let items = $state.raw<Recovered[] | null>(null);
	let error = $state('');
	$effect(() => {
		const who = user;
		// Any not read when it was kept (the app was closing, say) is read now.
		void import('./read')
			.then((m) => m.readFresh(who))
			.catch((err) => console.warn('Preston: recovered text could not be read:', err));
		const sub = liveQuery(() => recoveredFor(who)).subscribe({
			next: (all) => (items = all),
			error: () => (error = "This device's storage could not be read.")
		});
		return () => sub.unsubscribe();
	});

	const nameOf = (r: Recovered) => r.name || KINDS[r.kind];
	const about = (r: Recovered) => {
		const library =
			session.libraries.length > 1 ? session.libraries.find((l) => l.id === r.ws)?.name : '';
		return [r.name ? KINDS[r.kind] : '', r.where, library, relative(r.at)]
			.filter(Boolean)
			.join(' · ');
	};

	async function copy(r: Recovered) {
		if (await copyText(textOf(r))) toasts.show('Copied');
		else toasts.error('The browser did not let Preston copy. Select the text to copy it.');
	}

	function save(r: Recovered) {
		const url = URL.createObjectURL(new Blob([textOf(r) + '\n'], { type: 'text/plain' }));
		const a = document.createElement('a');
		a.href = url;
		a.download = `${
			nameOf(r)
				// eslint-disable-next-line no-control-regex -- what a file name can't hold
				.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
				.trim()
				.slice(0, 80) || 'Recovered text'
		}.txt`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	}

	let list = $state<HTMLElement>();
	async function remove(r: Recovered) {
		await recoveredDB.texts.delete(r.n!);
		// The button that had focus goes with it.
		(list ?? document.getElementById('main'))?.focus();
		toasts.show(`Deleted the recovered text of "${nameOf(r)}"`, {
			onundo: () => void recoveredDB.texts.put(r)
		});
	}
</script>

{#if error}
	<EmptyState title="Recovered text can't be shown" hint={error} />
{:else if items && items.length === 0}
	<EmptyState
		title="No recovered text"
		hint="If something you wrote on this device can't be saved in its place, it is kept here."
	/>
{:else if items}
	<p class="hint">
		Writing from this device that could not be saved in its place, so it is not in your library. It
		is kept only on this device until you delete it.
	</p>
	<ul aria-label="Recovered text" tabindex="-1" bind:this={list}>
		{#each items as r (r.n)}
			<li>
				<article aria-labelledby="recovered-{r.n}">
					<h2 id="recovered-{r.n}">{nameOf(r)}</h2>
					<p class="about">{about(r)}</p>
					<p class="why">{r.why}</p>
					{#if r.parts.length}
						<!-- It scrolls, so the keyboard has to reach it. -->
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<div class="text" role="group" aria-label="Text of {nameOf(r)}" tabindex="0">
							{textOf(r)}
						</div>
						<div class="actions">
							<Button size="sm" aria-label="Copy {nameOf(r)}" onclick={() => void copy(r)}
								>Copy</Button
							>
							<Button size="sm" aria-label="Save {nameOf(r)} as text" onclick={() => save(r)}
								>Save as text</Button
							>
							<Button
								size="sm"
								variant="ghost"
								aria-label="Delete the recovered text of {nameOf(r)}"
								onclick={() => void remove(r)}>Delete</Button
							>
						</div>
					{:else}
						<p class="about">This text has not been read yet. Reload the page to try again.</p>
					{/if}
				</article>
			</li>
		{/each}
	</ul>
{/if}

<style>
	.hint {
		padding: var(--space-3) var(--space-4) 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	ul {
		display: grid;
		gap: var(--space-4);
		max-width: 760px;
		margin: 0;
		padding: var(--space-4);
		list-style: none;
	}
	ul:focus {
		outline: none;
	}
	article {
		display: grid;
		gap: var(--space-2);
		min-width: 0;
		padding: var(--space-4);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface-1);
	}
	h2 {
		font-size: var(--text-md);
		overflow-wrap: anywhere;
	}
	.about {
		color: var(--text-secondary);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	.why {
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	.text {
		max-height: 40vh;
		padding: var(--space-3);
		overflow-y: auto;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-0);
		font-family: var(--font-page);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
</style>
