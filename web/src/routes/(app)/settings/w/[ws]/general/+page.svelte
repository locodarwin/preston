<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api, call, messageOf, type Role, type Schemas } from '#lib/api/client.js';
	import Button from '#lib/components/Button.svelte';
	import TextInput from '#lib/components/TextInput.svelte';
	import { canDelete, canRename, canViewMembers } from '#lib/roles.js';
	import { session } from '#lib/session.svelte.js';
	import { settingsLibrary } from '#lib/settingsLibrary.svelte.js';
	import { sendTyping } from '#lib/sync/sendTyping.js';
	import { showFailure } from '#lib/signInAgain.js';
	import { toasts } from '#lib/toasts.svelte.js';

	const ws = $derived(settingsLibrary());
	const me = $derived(session.user);
	const role = $derived<Role>(ws?.role ?? 'guest');

	let members = $state<Schemas['Member'][]>([]);
	// The server keeps one owner in every library; don't offer what it refuses.
	const soleOwner = $derived(
		role === 'owner' && members.filter((m) => m.role === 'owner').length === 1
	);
	let name = $state('');
	let confirmDelete = $state(false);

	async function load() {
		members =
			ws && !ws.isPersonal && canViewMembers(role)
				? await call(
						api.GET('/libraries/{libraryId}/members', {
							params: { path: { libraryId: ws.id } }
						})
					)
				: [];
	}

	$effect(() => {
		name = ws?.name ?? '';
		confirmDelete = false;
		load().catch((err) => toasts.error(messageOf(err)));
	});

	const wsPath = () => ({ params: { path: { libraryId: ws!.id } } });

	async function rename(e: SubmitEvent) {
		e.preventDefault();
		try {
			await call(api.PATCH('/libraries/{libraryId}', { ...wsPath(), body: { name } }));
			toasts.show('Renamed');
			await session.loadLibraries();
		} catch (err) {
			toasts.error(messageOf(err));
		}
	}

	/** Leaving or deleting: the library is gone from this person's list, so Settings starts over. */
	async function end(work: () => Promise<unknown>, done: string) {
		try {
			await work();
			toasts.show(done);
			await session.loadLibraries();
			await goto(resolve('/(app)/settings'), { replaceState: true });
		} catch (err) {
			// Deleting a library needs a recent sign-in, which this offers.
			showFailure(err);
		}
	}

	function leave() {
		const gone = ws!.name;
		void end(async () => {
			// The server takes nothing more for it from this person once they have left.
			await sendTyping();
			await call(
				api.DELETE('/libraries/{libraryId}/members/{userId}', {
					params: { path: { libraryId: ws!.id, userId: me!.id } }
				})
			);
		}, `You left ${gone}`);
	}

	function deleteLibrary() {
		if (!confirmDelete) {
			confirmDelete = true;
			return;
		}
		const gone = ws!.name;
		void end(() => call(api.DELETE('/libraries/{libraryId}', wsPath())), `${gone} deleted`);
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
					<Button variant="danger" onclick={deleteLibrary}>
						{confirmDelete ? `Yes, delete ${ws.name}` : `Delete ${ws.name}`}
					</Button>
				</div>
			</section>
		{/if}
	{/if}
{/if}
