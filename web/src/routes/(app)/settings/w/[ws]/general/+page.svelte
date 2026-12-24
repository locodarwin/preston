<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api, call, messageOf, type Role, type Schemas } from '#lib/api/client.js';
	import Button from '#lib/components/Button.svelte';
	import TextInput from '#lib/components/TextInput.svelte';
	import { canDelete, canRename, canViewMembers } from '#lib/roles.js';
	import { session } from '#lib/session.svelte.js';
	import { settingsNotebook } from '#lib/settingsNotebook.svelte.js';
	import { sendTyping } from '#lib/sync/sendTyping.js';
	import { showFailure } from '#lib/signInAgain.js';
	import { toasts } from '#lib/toasts.svelte.js';
	import { ui } from '#lib/ui.svelte.js';

	const ws = $derived(settingsNotebook());
	const me = $derived(session.user);
	const role = $derived<Role>(ws?.role ?? 'guest');

	let members = $state<Schemas['Member'][]>([]);
	// The server keeps one owner in every notebook; don't offer what it refuses.
	const soleOwner = $derived(
		role === 'owner' && members.filter((m) => m.role === 'owner').length === 1
	);
	let name = $state('');
	let confirmDelete = $state(false);

	async function load() {
		members =
			ws && !ws.isPersonal && canViewMembers(role)
				? await call(
						api.GET('/notebooks/{notebookId}/members', {
							params: { path: { notebookId: ws.id } }
						})
					)
				: [];
	}

	$effect(() => {
		name = ws?.name ?? '';
		confirmDelete = false;
		load().catch((err) => toasts.error(messageOf(err)));
	});

	const wsPath = () => ({ params: { path: { notebookId: ws!.id } } });

	async function rename(e: SubmitEvent) {
		e.preventDefault();
		try {
			await call(api.PATCH('/notebooks/{notebookId}', { ...wsPath(), body: { name } }));
			toasts.show('Renamed');
			await session.loadNotebooks();
		} catch (err) {
			toasts.error(messageOf(err));
		}
	}

	/** Leaving or deleting: the notebook is gone from this person's list, so Settings starts over. */
	async function end(work: () => Promise<unknown>, done: string) {
		try {
			await work();
			toasts.show(done);
			await session.loadNotebooks();
			await goto(resolve('/(app)/settings'), { replaceState: true });
		} catch (err) {
			// Deleting a notebook needs a recent sign-in, which this offers.
			showFailure(err);
		}
	}

	function leave() {
		const gone = ws!.name;
		void end(async () => {
			// The server takes nothing more for it from this person once they have left.
			await sendTyping();
			await call(
				api.DELETE('/notebooks/{notebookId}/members/{userId}', {
					params: { path: { notebookId: ws!.id, userId: me!.id } }
				})
			);
		}, `You left ${gone}`);
	}

	function deleteNotebook() {
		if (!confirmDelete) {
			confirmDelete = true;
			return;
		}
		const gone = ws!.name;
		void end(() => call(api.DELETE('/notebooks/{notebookId}', wsPath())), `${gone} deleted`);
	}
</script>

<svelte:head><title>General · Preston</title></svelte:head>

{#if ws}
	<section class="half">
		<h2>{ws.name}</h2>
		{#if ws.isPersonal}
			<p class="hint">
				{session.local
					? 'Everything in this notebook is kept on this computer.'
					: `${ws.name} is just for you. To share notes with other people, make a shared notebook from the notebook menu.`}
			</p>
		{/if}
		{#if canRename(role)}
			<form class="inline-form" onsubmit={rename}>
				<div class="grow"><TextInput label="Notebook name" required bind:value={name} /></div>
				<Button title="Rename this notebook" type="submit" disabled={name === ws.name}
					>Rename</Button
				>
			</form>
		{/if}
	</section>

	<section class="half">
		<h2>Tidy up</h2>
		<p class="hint">Find links that lead nowhere, missing files and empty notes.</p>
		<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved, with the notebook after it -->
		<p class="to">
			<a href={`${resolve('/(app)/tidy')}?ws=${ws.id}`}>Tidy {ws.name}</a>
			<a href={`${resolve('/(app)/files/space')}?ws=${ws.id}`}>See what takes up room</a>
		</p>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</section>

	<section class="half">
		<h2>Import and export</h2>
		<p class="hint">
			An export has the notes as Markdown files that any program can read, with their pictures and
			files. It can be imported into any notebook, in this Preston or another.
		</p>
		<p class="to">
			<Button onclick={() => ui.exportFrom({ ws: ws.id, name: ws.name })}>Export {ws.name}</Button>
			<Button onclick={() => ui.importInto({ ws: ws.id, name: ws.name })}>Import</Button>
		</p>
	</section>

	{#if !ws.isPersonal}
		<section class="half">
			<h2>Your membership</h2>
			<p class="hint">
				{role === 'guest'
					? 'You are a guest in this notebook.'
					: `You are ${role === 'owner' || role === 'admin' ? 'an' : 'a'} ${role} of this notebook.`}
				{#if soleOwner}
					You are its only owner, so make someone else an owner in People before you leave.
				{:else}
					If you leave, your Unfiled there comes with you, to My Notebook.
				{/if}
			</p>
			{#if !soleOwner}
				<div>
					<Button variant="ghost" onclick={leave}>Leave {ws.name}</Button>
				</div>
			{/if}
		</section>

		{#if canDelete(role)}
			<section>
				<h2>Delete notebook</h2>
				<p class="hint">Deleting removes the notebook for everyone in it.</p>
				<div>
					<Button variant="danger" onclick={deleteNotebook}>
						{confirmDelete ? `Yes, delete ${ws.name}` : `Delete ${ws.name}`}
					</Button>
				</div>
			</section>
		{/if}
	{/if}
{/if}

<style>
	.to {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2) var(--space-4);
		margin: 0;
	}
	.to a {
		display: inline-flex;
		align-items: center;
		color: var(--accent-text);
	}
	.to a:hover {
		text-decoration: underline;
	}
</style>
