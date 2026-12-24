<script module lang="ts">
	import type { Component } from 'svelte';
	import { insist } from '../part';

	type Icon = Component<{ size?: number | string; color?: string }>;
	let set = $state.raw<Record<string, Icon>>();
	let isAsked = false;
	/** Loads the icons, once anything has one. Tried for as long as the app is open. */
	function want() {
		if (isAsked) return;
		isAsked = true;
		const { signal } = new AbortController();
		void insist(() => import('../iconSet'), undefined, signal).then((m) => (set = m.ICONS));
	}
</script>

<script lang="ts">
	// What shows beside the name of a subnotebook or a note: the emoji or icon it was given, or
	// the usual one, also for an icon that this version doesn't have.
	interface Props {
		icon: string;
		usual: Icon;
		size?: number;
		color?: string;
	}
	let { icon, usual, size = 16, color }: Props = $props();

	const isNamed = $derived(/^[a-z]/.test(icon));
	$effect(() => {
		if (isNamed) want();
	});
	const Shown = $derived((isNamed && set?.[icon]) || usual);
</script>

{#if icon && !isNamed}
	<span class="emoji" aria-hidden="true" style:width={`${size}px`} style:font-size={`${size - 1}px`}
		>{icon}</span
	>
{:else}
	<Shown {size} {color} />
{/if}

<style>
	.emoji {
		display: inline-flex;
		flex: none;
		justify-content: center;
		line-height: 1;
		white-space: nowrap;
	}
</style>
