<script lang="ts">
	// Notifications' parts, loaded apart from the style guide so it stays
	// inside its script budget: the bell, the panel and the settings
	// matrix. Nothing here is sent.
	import NotificationBell from '#lib/components/NotificationBell.svelte';
	import NotificationMatrix from '#lib/components/NotificationMatrix.svelte';
	import NotificationPanel from '#lib/components/NotificationPanel.svelte';
	import type { Notification } from '#lib/notifications.svelte.js';

	const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
	let demoNotes = $state<Notification[]>([
		{
			id: 'n1',
			notebookId: 'w',
			kind: 'mention',
			actorId: 'u-dana',
			actorName: 'Dana Whitfield',
			title: 'Dana Whitfield mentioned you on Planting',
			body: 'Can you pick up the primer on Saturday, @Shawn? The hardware store closes at noon.',
			createdAt: ago(4),
			url: '/notes?note=x&thread=y'
		},
		{
			id: 'n2',
			notebookId: 'w',
			kind: 'note_comment',
			actorId: 'u-lee',
			actorName: 'Lee Park',
			title: 'Lee Park commented on Suppliers',
			body: 'The nursery on Elm Street has closed.',
			createdAt: ago(95),
			url: '/notes?note=x&thread=z'
		},
		{
			id: 'n3',
			notebookId: 'w',
			kind: 'invite_accepted',
			actorId: 'u-sam',
			actorName: 'Sam Ortega',
			title: 'Sam Ortega joined Household',
			body: 'Sam Ortega (sam@example.com) accepted your invitation.',
			createdAt: ago(60 * 26),
			readAt: ago(60 * 20),
			url: '/?ws=w'
		}
	]);
	const demoUnread = $derived(demoNotes.filter((n) => !n.readAt).length);
	let demoKinds = $state({
		mention: { app: true, email: true },
		note_comment: { app: true, email: false },
		invite_accepted: { app: true, email: true }
	});
</script>

<div class="wrap">
	<div class="bell-row">
		<NotificationBell unread={demoUnread} target="demo-notifications" />
	</div>
	<NotificationBell unread={demoUnread} target="demo-notifications" variant="icon" />
	<NotificationBell unread={0} target="demo-notifications" variant="icon" />
</div>
<div class="panel-demo">
	<NotificationPanel
		id="demo-notifications"
		inline
		items={demoNotes}
		unread={demoUnread}
		onopen={(n) => {
			const hit = demoNotes.find((x) => x.id === n.id);
			if (hit) hit.readAt = new Date().toISOString();
		}}
		onreadall={() => demoNotes.forEach((n) => (n.readAt ??= new Date().toISOString()))}
		onclear={(n) =>
			demoNotes.splice(
				demoNotes.findIndex((x) => x.id === n.id),
				1
			)}
		onclearall={() => demoNotes.splice(0)}
	/>
	<NotificationPanel id="demo-notifications-empty" inline items={[]} unread={0} />
</div>
<h3>Settings matrix</h3>
<NotificationMatrix
	kinds={demoKinds}
	onchange={(kind, channel, on) => (demoKinds[kind][channel] = on)}
/>

<style>
	h3 {
		font-size: var(--text-md);
	}
	.bell-row {
		width: 240px;
		padding: var(--space-2);
		border-radius: var(--radius-md);
		background: var(--surface-1);
	}
	.panel-demo {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(280px, 380px));
		gap: var(--space-4);
		align-items: start;
	}
	.wrap {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
		align-items: center;
	}
</style>
