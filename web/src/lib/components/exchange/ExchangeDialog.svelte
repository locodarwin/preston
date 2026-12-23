<script lang="ts">
	// The dialog exports and imports are done in: choices on one side and what
	// they make on the other. As files/Modal.svelte is, but larger: Escape closes
	// it, focus goes back to what had it, and on a phone it fills the screen, with
	// the two sides one above the other or, with `switched`, one at a time.
	import { untrack, type Snippet } from 'svelte';
	import Announcer from '../Announcer.svelte';

	interface Props {
		title: string;
		onclose: () => void;
		onsubmit?: () => void;
		children: Snippet;
		foot: Snippet;
		/** What the choices make: a preview. Without one the dialog is narrow. */
		side?: Snippet;
		/** On a small screen, shows one side at a time under these names. */
		switched?: [string, string];
		/** Which step it is at. The buttons change with it, so the keyboard goes to the new ones. */
		step?: string;
	}
	let { title, onclose, onsubmit, children, foot, side, switched, step = '' }: Props = $props();
	const uid = $props.id();
	let dialog = $state<HTMLDialogElement>();
	const CONTROLS = ['input', 'select', 'button'].map((e) => `.choices ${e}:not(:disabled)`).join();
	let showing = $state<0 | 1>(0);

	$effect(() => {
		if (!dialog || dialog.open) return;
		const opener = document.activeElement;
		dialog.showModal();
		// On the first of the choices, and in a set of them on the one that is made, as
		// Tab would. Left to itself the browser can start on the part that scrolls.
		const first = [...dialog.querySelectorAll<HTMLElement>(CONTROLS)].find((e) =>
			e.checkVisibility()
		);
		const set = first instanceof HTMLInputElement && first.type === 'radio' ? first.name : '';
		const made = set && `input[type="radio"][name="${CSS.escape(set)}"]:checked`;
		(made ? (dialog.querySelector<HTMLElement>(made) ?? first) : first)?.focus();
		return () => {
			queueMicrotask(() => {
				const at = document.activeElement;
				if ((!at || at === document.body) && opener instanceof HTMLElement && opener.isConnected)
					opener.focus();
			});
		};
	});

	let was = untrack(() => step);
	$effect(() => {
		if (step === was) return;
		was = step;
		const at = document.activeElement;
		if (!at || at === document.body || at === dialog)
			dialog?.querySelector<HTMLElement>('.foot button:not(:disabled)')?.focus();
	});

	function submit(e: SubmitEvent) {
		e.preventDefault();
		onsubmit?.();
	}
	function cancel(e: Event) {
		// Canceling a file picker in the dialog is not canceling the dialog.
		if (e.target !== e.currentTarget) return;
		e.preventDefault();
		onclose();
	}
</script>

<dialog
	bind:this={dialog}
	class="exchange"
	class:two={side}
	aria-labelledby="{uid}-title"
	oncancel={cancel}
	onclose={(e) => !e.currentTarget.open && onclose()}
>
	<form onsubmit={submit} class:switched class:second={showing === 1}>
		<div class="main">
			<h2 id="{uid}-title">{title}</h2>
			{#if side && switched}
				<fieldset class="switch">
					<legend class="visually-hidden">Show</legend>
					{#each switched as name, i (name)}
						<label>
							<input
								class="visually-hidden"
								type="radio"
								name="{uid}-side"
								checked={showing === i}
								onchange={() => (showing = i as 0 | 1)}
							/>
							<span>{name}</span>
						</label>
					{/each}
				</fieldset>
			{/if}
			<div class="choices">{@render children()}</div>
			<div class="foot">{@render foot()}</div>
		</div>
		{#if side}<div class="side">{@render side()}</div>{/if}
	</form>
	<Announcer inDialog />
</dialog>

<style>
	.exchange {
		width: min(520px, calc(100vw - 32px));
		max-height: 88vh;
		padding: 0;
		overflow: hidden;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--dialog-bg);
		color: var(--text-primary);
		box-shadow: var(--shadow-lg);
	}
	.exchange.two {
		width: min(1100px, calc(100vw - 48px));
		height: min(780px, 88vh);
	}
	.exchange::backdrop {
		background: var(--scrim, oklch(0 0 0 / 0.25));
	}
	.exchange[open] {
		display: flex;
		flex-direction: column;
	}
	form {
		display: grid;
		flex: 1 1 auto;
		grid-template-rows: minmax(0, 1fr);
		min-height: 0;
	}
	.two form {
		grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
	}
	.main {
		display: grid;
		grid-template-rows: auto minmax(0, 1fr) auto;
		min-height: 0;
	}
	h2 {
		margin: 0;
		padding: var(--space-5) var(--space-5) var(--space-3);
		font-size: var(--text-lg);
		overflow-wrap: anywhere;
	}
	.choices {
		display: grid;
		align-content: start;
		gap: var(--space-4);
		min-height: 0;
		padding: var(--space-1) var(--space-5) var(--space-4);
		overflow-y: auto;
	}
	.choices :global(p) {
		margin: 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		line-height: 1.5;
	}
	.foot {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-5) var(--space-5);
	}
	.side {
		min-width: 0;
		min-height: 0;
		padding: var(--space-5);
		overflow: hidden;
		background: var(--surface-2);
	}
	.switch {
		display: none;
	}
	@media (max-width: 860px) {
		.exchange,
		.exchange.two {
			width: 100%;
			max-width: none;
			height: auto;
			max-height: calc(100% - env(safe-area-inset-top) - var(--space-5));
			margin: auto 0 0;
			border-bottom: none;
			border-radius: var(--radius-lg) var(--radius-lg) 0 0;
			animation: up var(--dur-panel) var(--ease);
		}
		.exchange.two {
			height: calc(100% - env(safe-area-inset-top) - var(--space-5));
		}
		h2 {
			padding: var(--space-4) var(--space-4) var(--space-3);
		}
		.choices {
			padding: var(--space-1) var(--space-4) var(--space-4);
		}
		.side {
			padding: var(--space-4);
		}
		.foot {
			flex-wrap: nowrap;
			padding: var(--space-3) var(--space-4) calc(var(--space-4) + env(safe-area-inset-bottom));
			border-top: var(--border-width) solid var(--border);
		}
		.foot > :global(.button) {
			flex: 1 1 0;
			justify-content: center;
			height: var(--touch-target);
			font-size: var(--text-md);
		}
		/* The two sides one above the other, scrolled as one, over the buttons. */
		.two form:not(.switched) {
			display: flex;
			flex-direction: column;
			overflow-y: auto;
		}
		.two form:not(.switched) .main {
			display: contents;
		}
		.two form:not(.switched) .choices {
			flex: none;
			overflow: visible;
		}
		.two form:not(.switched) .side {
			flex: 1 0 auto;
			overflow: visible;
		}
		.two form:not(.switched) .foot {
			position: sticky;
			bottom: 0;
			order: 1;
			background: var(--dialog-bg);
		}
		/* Or one of them at a time, between the title and the buttons. */
		.two form.switched {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: auto auto minmax(0, 1fr) auto;
			grid-template-areas: 'title' 'switch' 'body' 'foot';
		}
		.two form.switched .main {
			display: contents;
		}
		.two form.switched h2 {
			grid-area: title;
		}
		.two form.switched .choices,
		.two form.switched .side {
			grid-area: body;
		}
		.two form.switched .foot {
			grid-area: foot;
		}
		form.switched:not(.second) .side,
		form.switched.second .choices {
			visibility: hidden;
		}
		.switch {
			grid-area: switch;
			display: flex;
			margin: 0 var(--space-4) var(--space-3);
			padding: 2px;
			border: none;
			border-radius: var(--radius-md);
			background: var(--surface-3);
		}
		.switch label {
			position: relative;
			flex: 1;
		}
		.switch span {
			display: grid;
			place-items: center;
			min-height: calc(var(--touch-target) - 4px);
			border-radius: var(--radius-sm);
			color: var(--text-secondary);
			font-weight: 550;
			cursor: pointer;
		}
		.switch input:checked + span {
			background: var(--surface-0);
			color: var(--text-primary);
		}
		.switch input:focus-visible + span {
			box-shadow: var(--focus-ring);
		}
	}
	@keyframes up {
		from {
			transform: translateY(calc(40px * var(--motion)));
			opacity: 0;
		}
	}
</style>
