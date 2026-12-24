<script lang="ts">
	// Asks before doing something that reaches further than it looks.
	import type { Snippet } from 'svelte';
	import Button from '../Button.svelte';
	import Modal from './Modal.svelte';

	interface Props {
		title: string;
		action: string;
		/** How its button looks. */
		variant?: 'danger' | 'primary';
		onclose: () => void;
		onconfirm: () => void;
		children: Snippet;
	}

	let { title, action, variant = 'danger', onclose, onconfirm, children }: Props = $props();
</script>

<Modal {title} {onclose} onsubmit={onconfirm}>
	{@render children()}
	{#snippet foot()}
		<Button onclick={onclose}>Cancel</Button>
		<Button type="submit" {variant}>{action}</Button>
	{/snippet}
</Modal>
