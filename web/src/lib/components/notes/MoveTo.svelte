<script lang="ts">
	// Where several notes picked in a list go: a field to type in, and under it the
	// subnotebooks this person can write in and their Unfiled, but for the place the
	// notes are in. Over the bar that asked on a wide screen; on a phone at the top,
	// clear of the keyboard.
	import Inbox from '@lucide/svelte/icons/inbox';
	import Notebook from '@lucide/svelte/icons/notebook';
	import Plus from '@lucide/svelte/icons/plus';
	import { tick } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { UNFILED } from '../../notes';
	import { canOrganize } from '../../roles';
	import { score } from '../../search';
	import { session } from '../../session.svelte';
	import { mayEdit } from '../../subnotebookRole';
	import { engine } from '../../sync/engine.svelte';
	import Announcer from '../Announcer.svelte';

	interface Props {
		ws: string;
		count: number;
		/** Where they are, which is not offered. */
		from: string | null;
		/** What it opens over: the bar, or a row. */
		over?: Element | null;
		/** A place there is, or a subnotebook to make by a name. */
		onpick: (to: { subnotebookId: string | null } | { name: string }) => void;
		onclose: () => void;
	}
	let { ws, count, from, over, onpick, onclose }: Props = $props();
	const uid = $props.id();
	const organize = $derived(!session.notebook || canOrganize(session.notebook.role));

	let words = $state('');
	/** Whether the field is now for a new subnotebook's name. */
	let naming = $state(false);
	let active = $state(0);

	interface Choice {
		id: string;
		name: string;
		run: () => void;
	}
	const pick = (to: Parameters<typeof onpick>[0]) => {
		// Before it closes, while what it was asked for is still known.
		onpick(to);
		onclose();
	};
	const choices = $derived.by((): Choice[] => {
		const q = words.trim();
		if (naming) return q ? [{ id: 'new', name: `Make “${q}”`, run: () => pick({ name: q }) }] : [];
		const places = [
			...(from === null ? [] : [{ id: 'unfiled', name: UNFILED, to: null }]),
			...(engine.replica(ws)?.subnotebooks() ?? [])
				.filter((p) => p.id !== from && mayEdit(ws, p.id))
				.map((p) => ({ id: p.id, name: p.name, to: p.id }))
		];
		const found = q
			? places
					.map((p) => ({ ...p, s: score(p.name, q.toLowerCase()) }))
					.filter((p) => p.s > 0)
					.sort((a, b) => b.s - a.s)
			: places;
		return [
			...found.map(({ id, name, to }) => ({ id, name, run: () => pick({ subnotebookId: to }) })),
			...(organize
				? [
						{
							id: 'new',
							name: q ? `New subnotebook “${q}”` : 'New subnotebook',
							run: () => (q ? pick({ name: q }) : ((naming = true), input?.focus()))
						}
					]
				: [])
		];
	});
	$effect(() => {
		void words;
		void naming;
		active = 0;
	});
	$effect(() => {
		if (words.trim() && !naming)
			announce(`${choices.filter((c) => c.id !== 'new').length} found`, 500);
	});

	let dialog = $state<HTMLDialogElement>();
	let input = $state<HTMLInputElement>();
	let at = $state<{ left: number; bottom: number } | null>(null);
	$effect(() => {
		if (!dialog || dialog.open) return;
		const opener = document.activeElement;
		const box = over?.getBoundingClientRect();
		// Over the bar, or beside a row, wherever there is room for all of it.
		if (box && !matchMedia('(max-width: 720px)').matches)
			at = {
				left: Math.min(box.left + 12, innerWidth - 262),
				bottom: Math.max(12, Math.min(innerHeight - box.top - 14, innerHeight - 380))
			};
		dialog.showModal();
		input?.focus();
		return () => {
			queueMicrotask(() => {
				const now = document.activeElement;
				if ((!now || now === document.body) && opener instanceof HTMLElement && opener.isConnected)
					opener.focus();
			});
		};
	});

	function keys(e: KeyboardEvent) {
		const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
		if (by) {
			e.preventDefault();
			active = Math.max(0, Math.min(choices.length - 1, active + by));
			void tick().then(() =>
				document.getElementById(`${uid}-${active}`)?.scrollIntoView({ block: 'nearest' })
			);
		} else if (e.key === 'Enter' && !e.isComposing) {
			e.preventDefault();
			choices[active]?.run();
		}
	}
</script>

<!-- A click beside it closes it, as it does a menu; Escape does the same from the keyboard. -->
<dialog
	bind:this={dialog}
	aria-label={`Move ${count} ${count === 1 ? 'note' : 'notes'} to`}
	class:placed={at}
	style:left={at ? `${at.left}px` : null}
	style:bottom={at ? `${at.bottom}px` : null}
	oncancel={(e) => {
		e.preventDefault();
		if (naming) {
			naming = false;
			words = '';
		} else onclose();
	}}
	onclose={(e) => !e.currentTarget.open && onclose()}
	onclick={(e) => e.target === e.currentTarget && onclose()}
>
	<div class="inside">
		<input
			type="search"
			autocomplete="off"
			maxlength="200"
			aria-label={naming ? 'Name of the new subnotebook' : 'Find a subnotebook'}
			placeholder={naming ? 'Name it' : 'Find a subnotebook'}
			role="combobox"
			aria-expanded="true"
			aria-controls="{uid}-list"
			aria-autocomplete="list"
			aria-activedescendant={choices[active] ? `${uid}-${active}` : undefined}
			bind:this={input}
			bind:value={words}
			onkeydown={keys}
		/>
		<ul id="{uid}-list" role="listbox" aria-label="Subnotebooks">
			{#each choices as c, i (c.id)}
				<!-- The field has the keys. -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<li
					id="{uid}-{i}"
					role="option"
					aria-selected={i === active}
					class:new={c.id === 'new'}
					onclick={c.run}
					onpointermove={() => (active = i)}
				>
					{#if c.id === 'new'}<Plus size={16} />{:else if c.id === 'unfiled'}<Inbox
							size={16}
						/>{:else}<Notebook size={16} />{/if}
					<span>{c.name}</span>
				</li>
			{/each}
		</ul>
		{#if !choices.length && !naming}
			<p>{words.trim() ? 'Nothing is called that.' : 'There is nowhere else to move them.'}</p>
		{/if}
	</div>
	<Announcer inDialog />
</dialog>

<style>
	dialog {
		width: 250px;
		max-width: none;
		padding: 0;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--dialog-bg);
		color: var(--text-primary);
		box-shadow: var(--shadow-lg);
	}
	.placed {
		position: fixed;
		top: auto;
		right: auto;
		margin: 0;
	}
	dialog::backdrop {
		background: none;
	}
	.inside {
		display: grid;
		gap: var(--space-2);
		padding: var(--space-2);
	}
	input {
		width: 100%;
		min-width: 0;
		height: calc(32px * var(--control-scale));
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	ul {
		max-height: min(300px, 45vh);
		margin: 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 34px;
		padding: 0 var(--space-2);
		border-radius: var(--radius-md);
		cursor: pointer;
	}
	li[aria-selected='true'] {
		background: var(--accent-soft);
	}
	li.new {
		color: var(--text-secondary);
	}
	li :global(svg) {
		flex: none;
	}
	li span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	p {
		margin: 0;
		padding: var(--space-1) var(--space-2) var(--space-2);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	@media (max-width: 720px) {
		dialog,
		.placed {
			inset: 0 0 auto;
			width: calc(100% - 2 * var(--space-3));
			margin: calc(env(safe-area-inset-top) + var(--space-3)) var(--space-3) auto;
		}
		dialog::backdrop {
			background: var(--scrim, oklch(0 0 0 / 0.25));
		}
		.inside {
			padding: var(--space-3);
		}
		input {
			height: var(--touch-target);
			font-size: var(--text-lg);
		}
		li {
			min-height: 48px;
			font-size: var(--text-lg);
		}
	}
</style>
