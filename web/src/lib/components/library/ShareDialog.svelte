<script lang="ts">
	// Which of the library's guests can see a project: loads them, and gives
	// or takes the project as each is ticked.
	import { untrack } from 'svelte';
	import { api, call, messageOf, type Schemas } from '../../api/client';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import ShareProject from '../ShareProject.svelte';

	const ws = session.library?.id ?? '';
	const projectId = ui.sharing;
	const name = $derived(engine.replica(ws)?.project(projectId)?.name ?? 'this subnotebook');
	let open = $state(true);
	let guests = $state<Schemas['ProjectGuest'][] | null>(null);
	let pending = $state<string | null>(null);

	async function load() {
		guests = await call(
			api.GET('/libraries/{libraryId}/projects/{projectId}/guests', {
				params: { path: { libraryId: ws, projectId } }
			})
		);
	}
	$effect(() => untrack(() => void load().catch((err) => toasts.error(messageOf(err)))));
	$effect(() => {
		if (!open) untrack(() => ui.close());
	});

	async function share(guest: Schemas['ProjectGuest'], on: boolean) {
		const params = { path: { libraryId: ws, projectId, userId: guest.userId } };
		const route = '/libraries/{libraryId}/projects/{projectId}/guests/{userId}' as const;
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

<ShareProject bind:open projectName={name} {guests} {pending} onchange={share} />
