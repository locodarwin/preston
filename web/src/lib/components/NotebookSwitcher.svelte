<script lang="ts">
	import { focusOnShow } from '../focus';
	import Check from '@lucide/svelte/icons/check';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Plus from '@lucide/svelte/icons/plus';
	import { api, call, messageOf } from '../api/client';
	import { layout } from '../layout.svelte';
	import { switchNotebook } from '../places.svelte';
	import { session } from '../session.svelte';
	import { toasts } from '../toasts.svelte';

	let menu = $state<HTMLElement>();
	let trigger = $state<HTMLElement>();
	// The room between the button and the bottom of the window: the list
	// grows into it and scrolls only past it.
	let room = $state<number>();

	function measure() {
		if (!trigger) return;
		room = Math.max(120, innerHeight - trigger.getBoundingClientRect().bottom - 4 - 8);
	}
	let creating = $state(false);
	let name = $state('');

	const initial = $derived((session.notebook?.name ?? '?').slice(0, 1).toUpperCase());

	function pick(id: string) {
		menu?.hidePopover();
		void switchNotebook(id);
	}

	async function create(e: SubmitEvent) {
		e.preventDefault();
		try {
			const ws = await call(api.POST('/notebooks', { body: { name } }));
			await session.loadNotebooks();
			name = '';
			creating = false;
			menu?.hidePopover();
			await switchNotebook(ws.id);
		} catch (err) {
			toasts.error(messageOf(err));
		}
	}
</script>

<svelte:window onresize={() => menu?.matches(':popover-open') && measure()} />

<button
	bind:this={trigger}
	class="trigger"
	type="button"
	popovertarget="notebook-menu"
	aria-label="Switch notebook: {session.notebook?.name ?? ''}"
	title={layout.collapsed ? session.notebook?.name : undefined}
>
	<span class="avatar" aria-hidden="true">{initial}</span>
	<span class="name">{session.notebook?.name ?? 'Notebook'}</span>
	<ChevronDown size={14} />
</button>

<div
	id="notebook-menu"
	class="menu"
	popover
	bind:this={menu}
	onbeforetoggle={(e) => e.newState === 'open' && measure()}
	style:--room={room ? `${room}px` : undefined}
>
	<p class="heading">Notebooks</p>
	<ul>
		{#each session.notebooks as ws (ws.id)}
			<li>
				<button
					type="button"
					onclick={() => pick(ws.id)}
					aria-current={ws.id === session.notebook?.id}
				>
					<span class="avatar small" aria-hidden="true">{ws.name.slice(0, 1).toUpperCase()}</span>
					<span class="label">{ws.name}</span>
					{#if ws.isPersonal && !session.local}<span class="who">Private</span>{/if}
					{#if ws.notifications === 'off'}
						<!-- Few notebooks are set to Nothing, so the mark loads apart. -->
						{#await import('@lucide/svelte/icons/bell-off') then { default: BellOff }}
							<BellOff size={14} class="muted" role="img" aria-label="Notifications off"
								><title>Notifications off</title></BellOff
							>
						{:catch}
							<!-- Its settings say it too. -->
						{/await}
					{/if}
					{#if ws.id === session.notebook?.id}<Check size={14} />{/if}
				</button>
			</li>
		{/each}
	</ul>
	{#if creating}
		<form onsubmit={create}>
			<input
				aria-label="New notebook name"
				placeholder="Notebook name"
				bind:value={name}
				use:focusOnShow
				required
			/>
		</form>
	{:else}
		<button type="button" class="new" onclick={() => (creating = true)}>
			<Plus size={14} />New notebook
		</button>
	{/if}
</div>

<style>
	.trigger {
		display: flex;
		flex: 1;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		padding: var(--space-1) var(--space-1) var(--space-1) var(--space-2);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		font-weight: 600;
		cursor: pointer;
		anchor-name: --notebook-trigger;
	}
	.trigger:hover {
		background: var(--surface-3);
	}
	/* Close to its arrow, so a name of some length is whole at the sidebar's first width. */
	.name {
		margin-right: calc(-1 * var(--space-1));
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.avatar {
		display: grid;
		flex: none;
		place-items: center;
		width: 22px;
		height: 22px;
		border-radius: var(--radius-sm);
		background: var(--accent);
		color: var(--accent-contrast);
		font-size: var(--text-xs);
	}
	.avatar.small {
		width: 18px;
		height: 18px;
		background: var(--surface-3);
		color: var(--text-primary);
	}
	/* Under the trigger, which always sits at the sidebar's top left. */
	.menu {
		position: fixed;
		inset: auto;
		top: 44px;
		left: var(--space-2);
		width: 240px;
		max-height: var(--room, min(420px, 80vh));
		margin: var(--space-1) 0 0;
		padding: calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface-0);
		color: var(--text-primary);
		box-shadow: var(--shadow-lg);
	}
	@supports (anchor-name: --a) {
		.menu {
			position-anchor: --notebook-trigger;
			top: anchor(bottom);
			left: anchor(left);
		}
	}
	.heading {
		padding: var(--space-1) var(--space-2);
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--text-muted);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.menu button {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		width: 100%;
		padding: var(--space-2);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		text-align: left;
		cursor: pointer;
	}
	.menu button:hover {
		background: var(--surface-2);
	}
	.label {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.who {
		flex: none;
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	.new {
		color: var(--text-secondary);
	}
	.menu :global(.muted) {
		flex: none;
		color: var(--text-secondary);
	}
	form input {
		width: 100%;
		height: calc(32px * var(--control-scale));
		margin-top: var(--space-1);
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--accent);
		border-radius: var(--radius-md);
		background: var(--surface-0);
	}
</style>
