<script lang="ts">
	// Which of the notebook's guests can see a subnotebook: loads them, and gives
	// or takes the subnotebook as each is ticked.
	import { untrack } from 'svelte';
	import { api, call, messageOf, type Schemas } from '../../api/client';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import ShareSubnotebook from '../ShareSubnotebook.svelte';

	const ws = session.notebook?.id ?? '';
	const subnotebookId = ui.sharing;
	const name = $derived(engine.replica(ws)?.subnotebook(subnotebookId)?.name ?? 'this subnotebook');
	let open = $state(true);
	let guests = $state<Schemas['SubnotebookGuest'][] | null>(null);
	let pending = $state<string | null>(null);

	async function load() {
		guests = await call(
			api.GET('/notebooks/{notebookId}/subnotebooks/{subnotebookId}/guests', {
				params: { path: { notebookId: ws, subnotebookId } }
			})
		);
	}
	$effect(() => untrack(() => void load().catch((err) => toasts.error(messageOf(err)))));
	$effect(() => {
		if (!open) untrack(() => ui.close());
	});

	async function share(guest: Schemas['SubnotebookGuest'], on: boolean) {
		const params = { path: { notebookId: ws, subnotebookId, userId: guest.userId } };
		const route = '/notebooks/{notebookId}/subnotebooks/{subnotebookId}/guests/{userId}' as const;
		pending = guest.userId;
		try {
			await call(on ? api.PUT(route, { params }) : api.DELETE(route, { params }));
			toasts.show(
				on ? `Shared ${name} with ${guest.name}` : `${name} is no longer shared with ${guest.name}`
			);
		} catch (err) {
			toasts.error(messageOf(err));
		} finally {
			pending = null;
		}
		await load().catch((err) => toasts.error(messageOf(err)));
	}
</script>

<ShareSubnotebook bind:open subnotebookName={name} {guests} {pending} onchange={share} />
