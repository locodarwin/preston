<script lang="ts">
	// Settings, Email to notes: the private address that makes notes of email, whom it takes
	// mail from, and what became of the mail lately.
	import Copy from '@lucide/svelte/icons/copy';
	import { api, call, messageOf, type Schemas } from '#lib/api/client.js';
	import { copyText } from '#lib/clipboard.js';
	import Button from '#lib/components/Button.svelte';
	import HelpLink from '#lib/components/help/HelpLink.svelte';
	import { formatClock, formatDate } from '#lib/dates.js';
	import { noteHref } from '#lib/notes.js';
	import { part } from '#lib/part.js';
	import { session } from '#lib/session.svelte.js';
	import { showFailure } from '#lib/signInAgain.js';
	import { toasts } from '#lib/toasts.svelte.js';

	let now = $state<Schemas['EmailIn'] | null>(null);
	let error = $state('');
	let busy = $state(false);
	let adding = $state('');
	let field = $state<HTMLInputElement>();
	let copied = $state('');
	let asking = $state<'new' | 'off' | null>(null);
	const Confirm = $derived(
		asking
			? part(
					() => import('#lib/components/files/ConfirmDialog.svelte'),
					() => (asking = null)
				).then((m) => m.default)
			: null
	);

	async function load() {
		now = await call(api.GET('/me/email-in'));
	}
	$effect(() => {
		load().catch((err) => (error = messageOf(err)));
	});

	/** Does one thing, and says whether it went well. */
	async function change(does: () => Promise<Schemas['EmailIn'] | void>, said: string) {
		busy = true;
		try {
			const next = await does();
			if (next) now = next;
			else await load();
			toasts.show(said);
			return true;
		} catch (err) {
			showFailure(err);
			return false;
		} finally {
			busy = false;
		}
	}

	const make = (said: string) => change(() => call(api.POST('/me/email-in')), said);
	const off = () =>
		change(async () => {
			await call(api.DELETE('/me/email-in'));
		}, 'Turned off the address');
	const take = (senders: string[], said: string) =>
		change(() => call(api.PUT('/me/email-in', { body: { senders } })), said);

	async function add(e: SubmitEvent) {
		e.preventDefault();
		const address = adding.trim();
		if (await take([...now!.senders, address], `It takes mail from ${address} now`)) adding = '';
	}

	async function copy() {
		if (await copyText(now!.address!, field ?? null)) copied = 'Copied';
		else {
			field?.select();
			copied = 'Copying did not work here. It is selected; copy it from the field.';
		}
	}

	const WHY: Record<Schemas['EmailedIn']['outcome'], string> = {
		made: 'Made a note',
		sender: 'Turned away: not from an address you allow',
		automatic: 'Turned away: an automatic answer',
		spam: 'Turned away: marked as spam',
		forged: 'Turned away: the mail server could not tell that it is from who it says',
		limit: 'Tried again later: more than one address takes in a day',
		too_large: 'Turned away: too large',
		failed: 'Could not be made a note'
	};

	function when(at: string): string {
		const d = new Date(at);
		return `${formatDate(d, { weekday: 'short' })}, ${formatClock(d)}`;
	}
</script>

<svelte:head><title>Email to notes · Preston</title></svelte:head>

<section>
	<h2>Email to notes</h2>
	{#if error}
		<p class="hint" role="alert">{error}</p>
	{:else if !now}
		<p class="hint">Loading…</p>
	{:else if !now.available}
		<p class="hint">
			With this, an email sent to a private address of yours becomes a note. This Preston has no
			mailbox for it yet.
			{#if session.user?.isInstanceAdmin}
				On the server, set PRESTON_IMAP_URL and PRESTON_INBOUND_ADDRESS.
			{:else}
				Whoever runs it can set one up.
			{/if}
		</p>
	{:else}
		<p class="hint">
			Send or forward an email to a private address, and it becomes a note in Unfiled in My
			Notebook. The subject is its title, and its files come along. It can take a minute or two.
			<HelpLink topic="unfiled" section="email">How it works</HelpLink>
		</p>
		{#if now.on}
			{#if now.address}
				<div class="line">
					<label for="email-in">Your address</label>
					<div class="row">
						<input
							id="email-in"
							bind:this={field}
							readonly
							value={now.address}
							spellcheck="false"
							onfocus={(e) => e.currentTarget.select()}
						/>
						<Button title="Copy it" onclick={copy}><Copy size={15} />Copy</Button>
					</div>
				</div>
				<p class="status" role="status">{copied}</p>
			{:else if now.problem}
				<p class="hint" role="alert">{now.problem}</p>
			{/if}
			<div class="buttons">
				<Button disabled={busy} onclick={() => (asking = 'new')}>New address</Button>
				<Button disabled={busy} onclick={() => (asking = 'off')}>Turn off</Button>
			</div>
		{:else}
			<div>
				<Button variant="primary" disabled={busy} onclick={() => make('Your address is ready')}
					>Make my address</Button
				>
			</div>
		{/if}
	{/if}
</section>

{#if now?.available && now.on}
	<section>
		<h2>Who it takes mail from</h2>
		<ul class="rows" aria-label="Who it takes mail from">
			<li><span class="grow">{now.ownEmail}</span><span class="sub">You, always</span></li>
			{#each now.senders as s (s)}
				<li>
					<span class="grow">{s}</span>
					<Button
						disabled={busy}
						title={`Take no more mail from ${s}`}
						onclick={() =>
							take(
								now!.senders.filter((x) => x !== s),
								`It takes no more mail from ${s}`
							)}>Remove</Button
					>
				</li>
			{/each}
		</ul>
		<form class="inline-form" onsubmit={add}>
			<label class="line">
				<span>Another address</span>
				<input type="email" bind:value={adding} maxlength="254" required />
			</label>
			<Button type="submit" disabled={busy || !adding.trim()}>Allow</Button>
		</form>
		<p class="hint">
			Anyone can write any address in the From line of an email. Preston turns mail away when the
			mail server says it isn't from who it claims to be, but not every mail server checks. So the
			From line proves little, and what keeps others out is that they don't know your address here.
			Keep it to yourself like a password, and make a new one if it gets out. All that someone with
			it can do is add notes to your Unfiled: they can't read or change any, and get no answer.
		</p>
	</section>
{/if}

{#if now?.available && now.recent.length}
	<section>
		<h2>Lately</h2>
		<ul class="rows" aria-label="Email lately">
			{#each now.recent as m (m.id)}
				<li>
					<span class="grow words">
						{#if m.noteId}
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it -->
							<a href={noteHref({ id: m.noteId })}>{m.subject || 'No subject'}</a>
						{:else}
							{m.subject || 'No subject'}
						{/if}
						<span class="sub">{WHY[m.outcome]}</span>
						<span class="sub">{m.from || 'No sender'} · {when(m.at)}</span>
					</span>
				</li>
			{/each}
		</ul>
	</section>
{/if}

{#if asking && Confirm}
	{#await Confirm then Dialog}
		{#if asking === 'new'}
			<Dialog
				title="Make a new address?"
				action="Make a new one"
				variant="primary"
				onclose={() => (asking = null)}
				onconfirm={() => {
					asking = null;
					copied = '';
					void make('Your new address is ready');
				}}
			>
				<p>The one you have stops working at once. Mail sent to it is dropped.</p>
			</Dialog>
		{:else}
			<Dialog
				title="Turn off the address?"
				action="Turn off"
				onclose={() => (asking = null)}
				onconfirm={() => {
					asking = null;
					void off();
				}}
			>
				<p>
					Mail sent to it is dropped from now on. Notes it made stay. If you turn it on again later,
					you get another address.
				</p>
			</Dialog>
		{/if}
	{/await}
{/if}

<style>
	a {
		color: var(--accent-text);
		text-decoration: underline;
	}
	.line {
		display: grid;
		gap: var(--space-1);
		width: 100%;
		max-width: 40rem;
		font-size: var(--text-sm);
	}
	.inline-form .line {
		width: auto;
		flex: 0 1 20rem;
	}
	.line > label,
	.line > span {
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--text-secondary);
	}
	.row,
	.buttons {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	input {
		flex: 1;
		min-width: 0;
		height: calc(32px * var(--control-scale));
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-md);
		background: var(--surface-1);
		font-size: var(--text-sm);
	}
	.row > input {
		font-family: var(--font-mono);
	}
	.status {
		min-height: 1.2em;
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	.words {
		overflow-wrap: anywhere;
	}
</style>
