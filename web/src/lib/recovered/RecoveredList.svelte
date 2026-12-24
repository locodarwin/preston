<script lang="ts">
	// The recovered text on this device: what each was, where it belonged,
	// when it was written and why it is here, to copy, save or
	// delete. Nothing here is sent anywhere.
	import { copyText } from '../clipboard';
	import Button from '../components/Button.svelte';
	import EmptyState from '../components/EmptyState.svelte';
	import { letGoOf, pictureAddress, saveBlob } from '../pictureAddress';
	import { session } from '../session.svelte';
	import { follow } from '../sync/follow';
	import { relative } from '../time';
	import { toasts } from '../toasts.svelte';
	import { recoveredDB, recoveredFor, textOf, type Recovered, type RecoveredFile } from './store';

	let { user }: { user: string } = $props();

	const KINDS: Record<Recovered['kind'], string> = {
		subnotebook: 'Subnotebook',
		note: 'Note',
		comment: 'Comment on a note',
		drawing: 'Drawing in a note',
		template: 'Template',
		word: 'Word for the dictionary',
		search: 'Saved search',
		file: 'File that was not uploaded'
	};

	let items = $state.raw<Recovered[] | null>(null);
	let error = $state('');
	/** Those kept that were to be read into words, and could not be. */
	let unread = $state(false);
	$effect(() => {
		const who = user;
		let reading = false;
		// Any not read when it was kept (the app was closing, say) is read now. One that is
		// kept while this list is open is read by whoever keeps it, or here.
		const read = async () => {
			if (reading) return;
			reading = true;
			try {
				await (await import('./read')).readFresh(who);
				unread = false;
			} catch (err) {
				console.warn('Preston: recovered text could not be read:', err);
				unread = true;
			}
			reading = false;
		};
		return follow(
			() => recoveredFor(who),
			(all) => {
				items = all;
				if (all.some((r) => r.fresh)) void read();
			},
			() => (error = "This device's storage could not be read.")
		);
	});

	const nameOf = (r: Recovered) => r.name || KINDS[r.kind];
	const about = (r: Recovered) => {
		const notebook =
			session.notebooks.length > 1 ? session.notebooks.find((l) => l.id === r.ws)?.name : '';
		return [r.name ? KINDS[r.kind] : '', r.where, notebook, relative(r.at)]
			.filter(Boolean)
			.join(' · ');
	};

	async function copy(r: Recovered) {
		if (await copyText(textOf(r))) toasts.show('Copied');
		else toasts.error('The browser did not let Preston copy. Select the text to copy it.');
	}

	function save(r: Recovered) {
		const name =
			nameOf(r)
				// eslint-disable-next-line no-control-regex -- what a file name can't hold
				.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
				.trim()
				.slice(0, 80) || 'Recovered text';
		saveBlob(new Blob([textOf(r) + '\n']), `${name}.txt`);
	}

	const blobOf = (f: RecoveredFile) =>
		f.bytes instanceof Blob ? f.bytes : new Blob([f.bytes], { type: f.mime });
	/** Shows a picture that is kept here. */
	function picture(img: HTMLImageElement, f: RecoveredFile) {
		let url: string | undefined;
		let stale = false;
		pictureAddress(blobOf(f)).then(
			(made) => {
				if (stale) return letGoOf(made);
				img.src = url = made;
			},
			(err) => console.warn('Preston: a recovered picture could not be read:', err)
		);
		return {
			destroy: () => {
				stale = true;
				letGoOf(url);
			}
		};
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
		Writing from this device that could not be saved in its place, so it is not in your notebook. It
		is kept only on this device until you delete it.
	</p>
	<ul aria-label="Recovered text" tabindex="-1" bind:this={list}>
		{#each items as r (r.n)}
			<li>
				<article aria-labelledby="recovered-{r.n}">
					<h2 id="recovered-{r.n}">{nameOf(r)}</h2>
					<p class="about">{about(r)}</p>
					<p class="why">{r.why}</p>
					{#if r.file?.mime.startsWith('image/')}
						<img class="picture" alt={r.file.name} use:picture={r.file} />
					{/if}
					{#if r.parts.length}
						<!-- It scrolls, so the keyboard has to reach it. -->
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<div class="text" role="group" aria-label="Text of {nameOf(r)}" tabindex="0">
							{textOf(r)}
						</div>
					{/if}
					{#if r.parts.length || r.file}
						<div class="actions">
							{#if r.parts.length}
								<Button size="sm" aria-label="Copy {nameOf(r)}" onclick={() => void copy(r)}
									>Copy</Button
								>
								<Button size="sm" aria-label="Save {nameOf(r)} as text" onclick={() => save(r)}
									>Save as text</Button
								>
							{/if}
							{#if r.file}
								{@const file = r.file}
								<Button
									size="sm"
									aria-label="Save the file {file.name}"
									onclick={() => saveBlob(blobOf(file), file.name)}>Save the file</Button
								>
							{/if}
							<Button
								size="sm"
								variant="ghost"
								aria-label="Delete the recovered text of {nameOf(r)}"
								onclick={() => void remove(r)}>Delete</Button
							>
						</div>
					{:else}
						<p class="about">
							{unread
								? 'This text could not be read yet. Reload the page to try again.'
								: 'Reading this text…'}
						</p>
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
	.picture {
		max-width: 100%;
		max-height: 320px;
		justify-self: start;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-sm);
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
		font-family: var(--font-note);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
</style>
