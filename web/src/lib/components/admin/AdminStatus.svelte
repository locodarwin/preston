<script lang="ts">
	import DatabaseBackup from '@lucide/svelte/icons/database-backup';
	import FolderDown from '@lucide/svelte/icons/folder-down';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import type { Schemas } from '../../api/client';
	import { formatClock, formatDate, formatTime } from '../../dates';
	import { relative } from '../../time';
	import Button from '../Button.svelte';
	import { fileSize } from '../../fileSize';

	interface Props {
		status: Schemas['AdminStatus'];
		/** A backup was just asked for. */
		busy?: boolean;
		onbackup?: () => void;
		/** An export was just asked for. */
		exporting?: boolean;
		onexport?: () => void;
	}

	let { status, busy = false, onbackup, exporting = false, onexport }: Props = $props();

	const EMAIL: Record<Schemas['AdminStatus']['emailMode'], string> = {
		smtp: 'Sent by SMTP',
		file: 'Written to a folder (for tests)',
		log: 'Printed in the server log: set PRESTON_SMTP_URL to send it'
	};
	const KINDS: Record<Schemas['BackupKind'], string> = {
		nightly: 'Nightly',
		manual: 'Asked for',
		premigrate: 'Before an upgrade',
		prerestore: 'Before a restore'
	};

	function when(at: string): string {
		const d = new Date(at);
		return `${formatDate(d, { weekday: 'short' })}, ${formatClock(d)}`;
	}

	const backup = $derived(status.backup);
	// The last thing that happened was a failure: the newest backup is
	// older than the newest error.
	const failing = $derived(
		!!backup?.lastErrorAt && (!backup.lastOkAt || backup.lastOkAt < backup.lastErrorAt)
	);
	const out = $derived(status.export);
	const isExportFailing = $derived(
		!!out?.lastErrorAt && (!out.lastOkAt || out.lastOkAt < out.lastErrorAt)
	);
	const behind = $derived(status.schema !== status.latestSchema);

	// What this server still lacks, and the setting that fixes it. On the
	// server, preston config check tests the ones that are set.
	const loopback = (host: string) =>
		host === 'localhost' || host === '[::1]' || /^127\./.test(host);
	const host = $derived.by(() => {
		try {
			return new URL(status.baseUrl).hostname;
		} catch {
			return '';
		}
	});
	const missing = $derived(
		[
			status.emailMode === 'log' && {
				what: 'Email',
				why: 'Sign-in links, invitations and notifications are only printed in the server log. Set PRESTON_SMTP_URL to send them.'
			},
			status.baseUrl.startsWith('http://') &&
				!loopback(host) && {
					what: 'HTTPS',
					why: 'Preston is reached over plain HTTP, so sign-in links and sessions cross the network unencrypted. Put it behind a proxy with HTTPS, or set PRESTON_TLS_DOMAIN for its own certificate.'
				},
			!status.passkeys && {
				what: 'Passkeys',
				why: 'Browsers allow passkeys only over HTTPS at a domain name. Give Preston such an address in PRESTON_BASE_URL.'
			},
			status.backup &&
				!status.backup.nightly && {
					what: 'Backups',
					why: 'Nightly backups are off. PRESTON_BACKUP=on turns them on.'
				}
		].filter((x): x is { what: string; why: string } => !!x)
	);
</script>

{#if missing.length}
	<section class="missing" aria-labelledby="missing-heading">
		<h3 id="missing-heading">Not set up yet</h3>
		<ul>
			{#each missing as m (m.what)}
				<li><strong>{m.what}.</strong> {m.why}</li>
			{/each}
		</ul>
		<p class="sub">
			After a change to the server's settings, restart Preston. On the server, <code
				>preston config check</code
			> tries the email server and the address without sending anything.
		</p>
	</section>
{/if}

<dl class="facts">
	<dt>Version</dt>
	<dd>
		{status.version}
		<!-- A build from a commit with no release tag is named by the commit. -->
		{#if status.commit && status.commit !== status.version}<span class="sub">({status.commit})</span
			>{/if}
		{#if status.update}
			<span class="update">
				Preston {status.update.version.replace(/^v/, '')} is out, from {formatDate(
					new Date(status.update.publishedAt)
				)}.
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- a link out of the app -->
				<a href={status.update.url} target="_blank" rel="noopener noreferrer">What changed</a>
			</span>
		{/if}
	</dd>
	<dt>Database</dt>
	<dd>
		{status.dialect === 'postgres' ? 'PostgreSQL' : 'SQLite'}, schema {status.schema}
		{#if behind}of {status.latestSchema}{/if}
		{#if status.migratedAt}<span class="sub">Last upgraded {relative(status.migratedAt)}</span>{/if}
	</dd>
	<dt>Email</dt>
	<dd>{EMAIL[status.emailMode]}</dd>
	<dt>Email to notes</dt>
	<dd>
		{#if !status.mailbox}
			Off: set PRESTON_IMAP_URL and PRESTON_INBOUND_ADDRESS for people to email notes in
		{:else}
			<span class="url">{status.mailbox.address}, read at {status.mailbox.host}</span>
			{#if status.mailbox.lastError}
				<span class="sub">
					The last look in the mailbox failed {relative(status.mailbox.lastCheckAt ?? '')}: {status
						.mailbox.lastError}
				</span>
			{:else if status.mailbox.lastCheckAt}
				<span class="sub">Looked in {relative(status.mailbox.lastCheckAt)}</span>
			{:else}
				<span class="sub">Not looked in yet</span>
			{/if}
		{/if}
	</dd>
	<dt>Passkeys</dt>
	<dd>
		{status.passkeys ? 'On' : 'Off: they need HTTPS and a domain name'}
	</dd>
	<dt>Address</dt>
	<dd class="url">{status.baseUrl}</dd>
	<dt>Accounts</dt>
	<dd>{status.users}</dd>
</dl>

<section class="backups" aria-labelledby="backups-heading">
	<h3 id="backups-heading">Backups</h3>
	{#if !backup}
		<p class="sub">Backups are not available on this server.</p>
	{:else}
		{#if failing}
			<p class="failed" role="status">
				<TriangleAlert size={16} aria-hidden="true" />
				<span>
					The last backup failed {relative(backup.lastErrorAt ?? '')}: {backup.lastError}
				</span>
			</p>
		{/if}
		<p>
			{#if backup.lastOkAt}
				Last backed up {relative(backup.lastOkAt)} <span class="sub">{when(backup.lastOkAt)}</span>
			{:else}
				No backup has been made yet.
			{/if}
		</p>
		<p class="sub">
			{#if backup.nightly}
				Nightly from {formatTime(`${backup.hour}:00`)} UTC, kept 7 days, 4 weeks and 6 months.
			{:else}
				Nightly backups are off (PRESTON_BACKUP).
			{/if}
			They go to <span class="url">{backup.dir}</span> on the server; attachments need their own copy.
		</p>
		<div>
			<Button onclick={() => onbackup?.()} disabled={busy}>
				<DatabaseBackup size={16} />{busy ? 'Backing up…' : 'Back up now'}
			</Button>
		</div>
		{#if backup.recent.length}
			<ul class="list" aria-label="Backups kept">
				{#each backup.recent.slice(0, 10) as b (b.name)}
					<li>
						<span class="grow">
							{when(b.at)}
							<span class="sub">{KINDS[b.kind]} · {fileSize(b.size)} · schema {b.schema}</span>
						</span>
					</li>
				{/each}
			</ul>
			{#if backup.recent.length > 10}
				<p class="sub">
					And {backup.recent.length - 10} older; <code>preston backup list</code> shows them all.
				</p>
			{/if}
		{/if}
	{/if}
</section>

<section class="backups" aria-labelledby="exports-heading">
	<h3 id="exports-heading">Export to a folder</h3>
	{#if !out}
		<p class="sub">
			Off. Set PRESTON_EXPORT_DIR to a folder on the server, and Preston writes all the notes there
			every day as Markdown files.
		</p>
	{:else}
		{#if isExportFailing}
			<p class="failed" role="status">
				<TriangleAlert size={16} aria-hidden="true" />
				<span>The last export failed {relative(out.lastErrorAt ?? '')}: {out.lastError}</span>
			</p>
		{/if}
		<p>
			{#if out.lastOkAt}
				Last exported {relative(out.lastOkAt)} <span class="sub">{when(out.lastOkAt)}</span>
			{:else}
				Nothing has been exported yet.
			{/if}
		</p>
		{#if out.lastOkAt && out.missing}
			<p>
				{out.missing.toLocaleString('en-US')}
				{out.missing === 1 ? 'file is' : 'files are'} missing on the server and could not be exported.
			</p>
		{/if}
		<p class="sub">
			Every day from {formatTime(`${out.hour}:00`)} UTC, to <span class="url">{out.dir}</span> on
			the server. The last {out.keep} are kept{out.kept.length
				? `; ${out.kept.length} there now`
				: ''}. They have what this Preston's admins see, and no one else's private notes.
		</p>
		<div>
			<Button onclick={() => onexport?.()} disabled={exporting}>
				<FolderDown size={16} />{exporting ? 'Exporting…' : 'Export now'}
			</Button>
		</div>
	{/if}
</section>

<style>
	.update {
		display: block;
		font-size: var(--text-sm);
	}
	.update a {
		color: var(--accent-text);
		font-weight: 550;
	}
	.missing {
		display: grid;
		gap: var(--space-2);
		margin-bottom: var(--space-4);
		padding: calc(var(--space-3) - 1px) calc(var(--space-4) - 1px);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface-1);
	}
	.missing h3 {
		margin: 0;
		font-size: var(--text-sm);
	}
	.missing ul {
		display: grid;
		gap: var(--space-1);
		margin: 0;
		padding-left: var(--space-5);
		font-size: var(--text-sm);
	}
	.missing p {
		margin: 0;
	}
	.facts {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: var(--space-2) var(--space-4);
		margin: 0;
		font-size: var(--text-sm);
	}
	dt {
		color: var(--text-secondary);
		font-weight: 600;
	}
	dd {
		margin: 0;
		min-width: 0;
	}
	.url {
		overflow-wrap: anywhere;
	}
	.sub {
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	dd .sub {
		display: block;
	}
	.backups + .backups {
		margin-top: var(--space-5);
	}
	.backups {
		display: grid;
		gap: var(--space-3);
		font-size: var(--text-sm);
	}
	h3 {
		font-size: var(--text-md);
	}
	.failed {
		display: flex;
		gap: var(--space-2);
		align-items: flex-start;
		padding: calc(var(--space-2) - 1px) calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--danger);
		border-radius: var(--radius-md);
	}
	.failed :global(svg) {
		flex: none;
		margin-top: 2px;
		color: var(--danger);
	}
	.list {
		margin: 0;
		padding: 0;
		list-style: none;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
	}
	.list li {
		display: flex;
		align-items: center;
		min-height: var(--row-height);
		padding: var(--pad-y) var(--space-4);
	}
	.list li + li {
		border-top: var(--border-width) solid var(--border);
	}
	.grow {
		flex: 1;
	}
	.list li .sub {
		display: block;
	}
	@media (max-width: 480px) {
		.facts {
			grid-template-columns: 1fr;
			gap: 0 var(--space-4);
		}
		dd + dt {
			margin-top: var(--space-2);
		}
	}
</style>
