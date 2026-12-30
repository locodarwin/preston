<script lang="ts">
	import { api, call, messageOf, type Schemas } from '#lib/api/client.js';
	import AdminStatus from '#lib/components/admin/AdminStatus.svelte';
	import { FILES_OFFERED } from '#lib/filesOffered.js';
	import UserList from '#lib/components/admin/UserList.svelte';
	import { part } from '#lib/part.js';
	import { session } from '#lib/session.svelte.js';
	import { showFailure } from '#lib/signInAgain.js';
	import { toasts } from '#lib/toasts.svelte.js';

	interface Job {
		lastOkAt?: string;
		lastError?: string;
		lastErrorAt?: string;
		newest?: string;
	}
	let status = $state<Schemas['AdminStatus'] | null>(null);
	let users = $state<Schemas['AdminUser'][]>([]);
	let invites = $state<Schemas['AdminInvite'][]>([]);
	let backingUp = $state(false);
	let exporting = $state(false);
	const admin = $derived(!!session.user?.isInstanceAdmin);

	async function load() {
		[status, users, invites] = await Promise.all([
			call(api.GET('/admin/status')),
			call(api.GET('/admin/users')),
			call(api.GET('/admin/invites'))
		]);
	}

	$effect(() => {
		if (admin) load().catch((err) => toasts.error(messageOf(err)));
	});

	/** Asks for a job that is done in the background, and reads the status until its outcome changes. */
	async function ask(
		request: () => Promise<unknown>,
		job: (s: Schemas['AdminStatus'] | null) => Job | undefined,
		[began, done, failed]: [string, string, string]
	) {
		const outcome = () => {
			const j = job(status);
			return `${j?.lastOkAt}|${j?.lastErrorAt}|${j?.newest}`;
		};
		const before = outcome();
		try {
			await request();
			toasts.show(began);
			for (let i = 0; i < 120; i++) {
				await new Promise((r) => setTimeout(r, 1000));
				status = await call(api.GET('/admin/status'));
				if (outcome() === before) continue;
				const j = job(status);
				if (j?.lastErrorAt && (!j.lastOkAt || j.lastOkAt < j.lastErrorAt))
					toasts.error(`${failed}: ${j.lastError}`);
				else toasts.show(done);
				return;
			}
		} catch (err) {
			toasts.error(messageOf(err));
		}
	}
	async function backUp() {
		backingUp = true;
		await ask(
			() => call(api.POST('/admin/backups')),
			(s) => s?.backup && { ...s.backup, newest: s.backup.recent[0]?.name },
			['Backing up the database', 'Backed up', 'The backup failed']
		);
		backingUp = false;
	}
	async function exportNow() {
		exporting = true;
		await ask(
			() => call(api.POST('/admin/exports')),
			(s) => s?.export && { ...s.export, newest: s.export.kept[0] },
			['Exporting the notes', 'Exported', 'The export failed']
		);
		exporting = false;
	}

	async function setAdmin(u: Schemas['AdminUser'], on: boolean) {
		try {
			await call(
				api.PATCH('/admin/users/{userId}', {
					params: { path: { userId: u.id } },
					body: { isInstanceAdmin: on }
				})
			);
			toasts.show(on ? `${u.name} is now an admin` : `${u.name} is no longer an admin`);
			if (u.id === session.user?.id && !on) {
				await session.load();
				return;
			}
		} catch (err) {
			// Giving or taking admin rights needs a recent sign-in, which this offers.
			showFailure(err);
		}
		await load().catch((err) => toasts.error(messageOf(err)));
	}

	async function signOut(u: Schemas['AdminUser'], email?: string) {
		try {
			const res = await call(
				api.POST('/admin/users/{userId}/sign-out', {
					params: { path: { userId: u.id } },
					body: { email }
				})
			);
			toasts.show(
				`Signed ${u.name} out of ${res.sessions} ${res.sessions === 1 ? 'device' : 'devices'}`
			);
			if (u.id === session.user?.id) {
				location.reload();
				return;
			}
			await load();
		} catch (err) {
			// So does signing someone out everywhere.
			showFailure(err);
		}
	}

	async function removePicture(u: Schemas['AdminUser']) {
		try {
			const changed = await call(
				api.DELETE('/admin/users/{userId}/avatar', { params: { path: { userId: u.id } } })
			);
			users = users.map((x) => (x.id === changed.id ? changed : x));
			toasts.show(`Removed ${u.name}'s picture`);
			if (u.id === session.user?.id) void session.refreshPeople();
		} catch (err) {
			toasts.error(messageOf(err));
		}
	}

	async function cancelInvite(inv: Schemas['AdminInvite']) {
		try {
			await call(
				api.DELETE('/admin/invites/{inviteId}', { params: { path: { inviteId: inv.id } } })
			);
			toasts.show(`Canceled the invitation to ${inv.email}`);
			await load();
		} catch (err) {
			toasts.error(messageOf(err));
		}
	}
</script>

<svelte:head><title>Admin · Preston</title></svelte:head>

{#if !admin}
	<section>
		<h2>Admin</h2>
		<p class="hint">Only an admin of this Preston can see this page.</p>
	</section>
{:else}
	<section>
		<h2>This Preston</h2>
		{#if status}
			<AdminStatus {status} busy={backingUp} onbackup={backUp} {exporting} onexport={exportNow} />
		{:else}
			<p class="hint">Loading…</p>
		{/if}
	</section>

	{#if FILES_OFFERED}
		<section>
			<h2>Files</h2>
			<p class="hint">
				Limits on what each notebook's Files hold, old versions and the trash included, and on any
				one file. Empty is no limit. Files there already stay; only new uploads are held to them.
			</p>
			{#await part(() => import('#lib/components/admin/FileLimits.svelte')) then { default: FileLimits }}
				<FileLimits />
			{/await}
		</section>
	{/if}

	<section>
		<h2>Accounts</h2>
		<p class="hint">
			Admins run this Preston: this page, its accounts and its backups. Signing someone out
			everywhere ends every session of theirs; each device clears its copy when it next connects.
			Remove a picture that does not belong here; its owner's initials show instead. Someone locked
			out of every admin account can run <code>preston user make-admin</code> at the server.
		</p>
		<UserList
			{users}
			me={session.user?.id}
			onadmin={setAdmin}
			onsignout={signOut}
			onremovepicture={removePicture}
		/>
	</section>

	<section>
		<h2>Open invitations</h2>
		<p class="hint">Every invitation not yet accepted, in every notebook.</p>
		{#await part(() => import('#lib/components/admin/InviteList.svelte')) then { default: InviteList }}
			<InviteList {invites} oncancel={cancelInvite} />
		{/await}
	</section>
{/if}
