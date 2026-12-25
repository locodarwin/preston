<script lang="ts">
	import { settingsNotebook } from '#lib/settingsNotebook.svelte.js';
	import { api, call, messageOf, type Role, type Schemas } from '#lib/api/client.js';
	import Button from '#lib/components/Button.svelte';
	import Avatar from '#lib/components/Avatar.svelte';
	import CopyLine from '#lib/components/api/CopyLine.svelte';
	import RoleSelect from '#lib/components/RoleSelect.svelte';
	import TextInput from '#lib/components/TextInput.svelte';
	import {
		assignableRoles,
		canInvite,
		canRemove,
		canViewMembers,
		invitableRoles
	} from '#lib/roles.js';
	import { session } from '#lib/session.svelte.js';
	import { showFailure } from '#lib/signInAgain.js';
	import { relative } from '#lib/time.js';
	import { toasts } from '#lib/toasts.svelte.js';

	const ws = $derived(settingsNotebook());
	const me = $derived(session.user);
	const role = $derived<Role>(ws?.role ?? 'guest');

	let members = $state<Schemas['Member'][]>([]);
	let invites = $state<Schemas['Invite'][]>([]);

	let inviteEmail = $state('');
	let inviteRole = $state<Role>('member');
	/** The invitation just made whose link is to be handed over: a server that sends no email. */
	let made = $state<{ ws: string; id: string; email: string; link: string } | null>(null);

	/** What someone invited will see and may do there, for whoever invites them. */
	const theySee = $derived.by(() => {
		if (inviteRole === 'guest')
			return 'A guest sees nothing here until you share a subnotebook with them: choose Share with guests in its menu. There they can read and change its notes, and see what those said before.';
		const more = {
			member: '',
			admin: ' They can also invite and remove people.',
			owner: ' They can do everything you can, and can delete the notebook.'
		}[inviteRole];
		return `They see every subnotebook in ${ws?.name} that isn’t private, can change its notes, and can see what those said before.${more} Nobody else sees your Unfiled.`;
	});

	async function load() {
		if (!ws || ws.isPersonal) {
			members = [];
			invites = [];
			return;
		}
		const path = { params: { path: { notebookId: ws.id } } };
		members = canViewMembers(role)
			? await call(api.GET('/notebooks/{notebookId}/members', path))
			: [];
		invites =
			canInvite(role) && !session.local
				? await call(api.GET('/notebooks/{notebookId}/invites', path))
				: [];
	}

	$effect(() => {
		load().catch((err) => toasts.error(messageOf(err)));
	});

	/** Does a change, then shows the list as it stands; false if refused. */
	async function act(work: () => Promise<unknown>, done?: string) {
		try {
			await work();
		} catch (err) {
			// Changing a role, removing someone and inviting an owner or admin need a
			// recent sign-in, which this offers.
			showFailure(err);
			return false;
		}
		if (done) toasts.show(done);
		try {
			await session.loadNotebooks();
			await load();
		} catch (err) {
			toasts.error(messageOf(err));
		}
		return true;
	}

	const wsPath = () => ({ params: { path: { notebookId: ws!.id } } });

	function invite(e: SubmitEvent) {
		e.preventDefault();
		const to = ws!.id;
		act(
			async () => {
				const sent = await call(
					api.POST('/notebooks/{notebookId}/invites', {
						...wsPath(),
						body: { email: inviteEmail, role: inviteRole }
					})
				);
				made = sent.link ? { ws: to, id: sent.id, email: sent.email, link: sent.link } : null;
				inviteEmail = '';
			},
			session.noEmail ? 'Invitation made. Its link is below' : 'Invitation sent'
		);
	}

	function cancelInvite(id: string) {
		act(async () => {
			await call(
				api.DELETE('/notebooks/{notebookId}/invites/{inviteId}', {
					params: { path: { notebookId: ws!.id, inviteId: id } }
				})
			);
			if (made?.id === id) made = null;
		}, 'Invitation canceled');
	}

	async function changeRole(userId: string, to: Role, select: HTMLSelectElement) {
		const done = await act(() =>
			call(
				api.PATCH('/notebooks/{notebookId}/members/{userId}', {
					params: { path: { notebookId: ws!.id, userId } },
					body: { role: to }
				})
			)
		);
		// Refused, the member is as they were, so the select goes back.
		const now = members.find((m) => m.userId === userId);
		if (!done && now && select.isConnected) select.value = now.role;
	}

	function removeMember(userId: string) {
		act(
			() =>
				call(
					api.DELETE('/notebooks/{notebookId}/members/{userId}', {
						params: { path: { notebookId: ws!.id, userId } }
					})
				),
			'Member removed'
		);
	}
</script>

<svelte:head><title>People · Preston</title></svelte:head>

{#if ws}
	{#if ws.isPersonal}
		<section>
			<h2>People in {ws.name}</h2>
			<p class="hint">
				{ws.name} is just for you. To share notes with other people, make a shared notebook from the notebook
				menu.
			</p>
		</section>
	{:else if !canViewMembers(role)}
		<section>
			<h2>People in {ws.name}</h2>
			<p class="hint">
				As a guest you see the people you share subnotebooks with, not the member list.
			</p>
		</section>
	{:else}
		<section>
			<h2>Members of {ws.name}</h2>
			<ul class="rows" aria-label="Members">
				{#each members as m (m.userId)}
					{@const options = session.local ? [] : assignableRoles(role, m.role)}
					<li>
						<Avatar name={m.name} src={m.avatar} size={28} />
						<span class="grow">
							{m.name}
							{#if m.userId === me?.id}<span class="badge">You</span>{/if}
							<span class="sub">{m.email} · joined {relative(m.joinedAt)}</span>
						</span>
						{#if options.length}
							<RoleSelect
								label={`Role for ${m.name}`}
								value={m.role}
								roles={options}
								onchange={(to, select) => void changeRole(m.userId, to, select)}
							/>
						{:else}
							<span class="sub">{m.role}</span>
						{/if}
						{#if m.userId !== me?.id && canRemove(role, m.role) && !session.local}
							<Button size="sm" variant="danger" onclick={() => removeMember(m.userId)}
								>Remove</Button
							>
						{/if}
					</li>
				{/each}
			</ul>
		</section>

		{#if canInvite(role) && !session.local}
			<section>
				<h2>Invite people</h2>
				<form class="inline-form" onsubmit={invite}>
					<div class="grow">
						<TextInput label="Email" type="email" required bind:value={inviteEmail} />
					</div>
					<RoleSelect
						label="Role for the invitation"
						bind:value={inviteRole}
						roles={invitableRoles(role)}
					/>
					<Button type="submit" variant="primary"
						>{session.noEmail ? 'Make an invitation' : 'Send invitation'}</Button
					>
				</form>
				<p class="hint">{theySee}</p>
				{#if made?.ws === ws.id}
					<CopyLine label="Link for {made.email}" value={made.link} />
					<p class="hint">
						Send this link to {made.email} yourself. They make their account with it and are in
						{ws.name} at once. It works once, for 7 days, for anyone who has it, and isn’t shown again:
						if it gets lost, cancel the invitation and make another.
					</p>
				{:else if session.noEmail}
					<p class="hint">
						This Preston sends no email. You get a link here to hand to them yourself.
					</p>
				{/if}
				{#if invites.length}
					<ul class="rows" aria-label="Open invitations">
						{#each invites as inv (inv.id)}
							<li>
								<span class="grow">
									{inv.email}
									<span class="sub">{inv.role} · expires {relative(inv.expiresAt)}</span>
								</span>
								<Button size="sm" variant="ghost" onclick={() => cancelInvite(inv.id)}
									>Cancel</Button
								>
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		{/if}
	{/if}
{/if}
