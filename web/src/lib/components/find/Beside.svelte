<script lang="ts">
	// A small dialog beside the button that asked for it: under it, or on a phone at the
	// top, clear of the keyboard. A click beside it closes it, as it does a menu; Escape
	// does the same from the keyboard.
	import type { Snippet } from 'svelte';
	import Announcer from '../Announcer.svelte';

	interface Props {
		label: string;
		/** What it opens beside. */
		by: Element | null;
		onclose: () => void;
		children: Snippet;
	}
	let { label, by, onclose, children }: Props = $props();

	const WIDTH = 260;
	let dialog = $state<HTMLDialogElement>();
	let at = $state<{ left: number; top: number } | null>(null);
	$effect(() => {
		if (!dialog || dialog.open) return;
		const box = by?.getBoundingClientRect();
		if (box && !matchMedia('(max-width: 720px)').matches)
			at = {
				left: Math.max(8, Math.min(box.left, innerWidth - WIDTH - 8)),
				top: Math.max(8, Math.min(box.bottom + 4, innerHeight - 340))
			};
		dialog.showModal();
		dialog.querySelector<HTMLElement>('input:checked, input, button')?.focus();
		return () => {
			if (by instanceof HTMLElement && by.isConnected) by.focus();
		};
	});
</script>

<dialog
	bind:this={dialog}
	aria-label={label}
	class:placed={at}
	style:left={at ? `${at.left}px` : null}
	style:top={at ? `${at.top}px` : null}
	style:width={at ? `${WIDTH}px` : null}
	oncancel={(e) => {
		e.preventDefault();
		onclose();
	}}
	onclose={(e) => !e.currentTarget.open && onclose()}
	onclick={(e) => e.target === e.currentTarget && onclose()}
>
	<div class="inside">{@render children()}</div>
	<Announcer inDialog />
</dialog>

<style>
	dialog {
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
		right: auto;
		bottom: auto;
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
	}
</style>
