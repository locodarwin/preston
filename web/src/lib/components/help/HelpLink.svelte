<script lang="ts">
	import { resolve } from '$app/paths';
	import CircleQuestionMark from '@lucide/svelte/icons/circle-question-mark';
	import type { Snippet } from 'svelte';

	// A small link to a help topic, beside the controls it explains.
	// With a label and no words it is the question mark alone, right after the
	// name of what it explains; the label is its name and tooltip.
	interface Props {
		topic: string;
		section?: string;
		/** Runs as the link is followed: closing the dialog it is in, say. */
		onclick?: () => void;
		label?: string;
		children?: Snippet;
	}

	let { topic, section, onclick, label, children }: Props = $props();

	const href = $derived(resolve('/(app)/help/[topic]', { topic }) + (section ? `#${section}` : ''));
</script>

<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved, with a query and a fragment -->
<a class="help-link" class:mark={!children} aria-label={label} title={label} {href} {onclick}
	><CircleQuestionMark size={14} aria-hidden="true" />{@render children?.()}</a
>

<style>
	.help-link {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		color: var(--text-secondary);
		font-size: var(--text-xs);
		text-decoration: none;
	}
	.help-link:hover {
		color: var(--text-primary);
		text-decoration: underline;
	}
	.mark {
		flex: none;
		justify-content: center;
		min-width: max(var(--tap-min), 20px);
		min-height: max(var(--tap-min), 20px);
		border-radius: var(--radius-full);
	}
	.mark:hover {
		background: var(--accent-soft);
		color: var(--accent-text);
	}
</style>
