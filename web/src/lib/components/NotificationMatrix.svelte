<script lang="ts">
	import { session } from '../session.svelte';
	import type { Schemas } from '../api/client';
	import Checkbox from './Checkbox.svelte';

	type Kinds = Schemas['NotificationPreferences']['kinds'];
	type Kind = keyof Kinds;
	type Channel = keyof Schemas['NotificationChannels'];

	interface Props {
		kinds: Kinds;
		onchange: (kind: Kind, channel: Channel, on: boolean) => void;
	}

	let { kinds, onchange }: Props = $props();

	const rows: { kind: Kind; name: string; about: string }[] = [
		{ kind: 'mention', name: 'Mentions', about: 'Someone mentions you in a comment' },
		{
			kind: 'page_comment',
			name: 'Comments on notes',
			about: 'In threads on notes you wrote in'
		},
		{
			kind: 'invite_accepted',
			name: 'Accepted invites',
			about: 'Someone joins through your invite'
		}
	];
	// On this computer nothing leaves it.
	const channels: { channel: Channel; name: string }[] = session.local
		? [{ channel: 'app', name: 'In the app' }]
		: [
				{ channel: 'app', name: 'In the app' },
				{ channel: 'email', name: 'Email' }
			];
	// The in-app list is the record of mentions, so they always show there.
	const why = (kind: Kind, channel: Channel, name: string) =>
		channel === 'app' && kind === 'mention' ? `${name} always show in the app.` : undefined;
</script>

<table>
	<thead>
		<tr>
			<th scope="col">Notification</th>
			{#each channels as c (c.channel)}<th scope="col">{c.name}</th>{/each}
		</tr>
	</thead>
	<tbody>
		{#each rows as r (r.kind)}
			<tr>
				<th scope="row">{r.name}<span class="about">{r.about}</span></th>
				{#each channels as c (c.channel)}
					{@const reason = why(r.kind, c.channel, r.name)}
					<td>
						<Checkbox
							label="{r.name}: {c.name.toLowerCase()}"
							hideLabel
							checked={kinds[r.kind][c.channel]}
							disabled={reason !== undefined}
							title={reason}
							onchange={(on) => onchange(r.kind, c.channel, on)}
						/>
					</td>
				{/each}
			</tr>
		{/each}
	</tbody>
</table>

<style>
	table {
		width: 100%;
		border-collapse: collapse;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		font-size: var(--text-sm);
	}
	th,
	td {
		padding: var(--space-2) var(--space-3);
		text-align: center;
		vertical-align: middle;
	}
	thead th {
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--text-secondary);
	}
	thead th:first-child,
	tbody th {
		text-align: left;
	}
	tbody th {
		font-weight: 550;
	}
	tbody tr {
		border-top: var(--border-width) solid var(--border);
	}
	.about {
		display: block;
		font-size: var(--text-xs);
		font-weight: 400;
		color: var(--text-secondary);
	}
	td :global(.checkbox) {
		justify-content: center;
	}
	@media (max-width: 720px) {
		th,
		td {
			padding: var(--space-2);
		}
	}
</style>
