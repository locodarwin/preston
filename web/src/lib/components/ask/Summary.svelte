<script lang="ts">
	// A note summed up, above its text, as the language model writes it. It is no part of the
	// note, and only who asked sees it, until they put it in.
	import type { JSONContent } from '@tiptap/core';
	import { onDestroy, untrack } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { messageOf } from '../../api/client';
	import { about } from '../../ask/about.svelte';
	import { askPieces, bitsOf, documentOf, plainOf, type Piece } from '../../ask/pieces';
	import { copyText } from '../../clipboard';
	import { onServer } from '../../sync/onServer';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';

	interface Props {
		ws: string;
		noteId: string;
		/** Has what was typed saved, before it is read. */
		before: () => Promise<void> | undefined;
		/** Puts it in at the top of the note, where it can be changed. */
		onput?: (content: JSONContent[]) => boolean;
		onclose: () => void;
	}
	let { ws, noteId, before, onput, onclose }: Props = $props();
	const uid = $props.id();

	let pieces = $state.raw<Piece[]>([]);
	let reading = $state.raw<Piece['reading']>();
	let now = $state<'busy' | 'done' | 'stopped'>('busy');
	let error = $state('');
	const bits = $derived(bitsOf(pieces).bits);
	const text = $derived(plainOf(bits));

	const stop = new AbortController();
	async function run() {
		try {
			await before();
			// The server sums up what it has.
			await onServer(ws, async () => {});
			await askPieces(`/notebooks/${ws}/notes/${noteId}/summary`, undefined, stop.signal, (p) => {
				if (p.reading) reading = p.reading;
				else pieces = [...pieces, p];
			});
			now = 'done';
			announce(`Summary: ${text}`);
		} catch (err) {
			now = 'stopped';
			if (!stop.signal.aborted) error = messageOf(err);
		}
	}
	untrack(() => void run());
	onDestroy(() => {
		stop.abort();
		onclose();
	});

	function put() {
		if (!onput?.(documentOf(bits).content ?? []))
			return void toasts.show('It can only go into the formatted text. Show that first.');
		toasts.show('Put in at the top');
		onclose();
	}
	async function copy() {
		if (await copyText(text)) toasts.show('Copied');
	}
</script>

<section aria-labelledby="{uid}-title" aria-busy={now === 'busy'}>
	<h2 id="{uid}-title">Summary</h2>
	{#if text}
		<div class="text">{text}</div>
	{:else if now === 'busy'}
		<p>
			{reading ? `Reading part ${reading.part} of ${reading.of}…` : 'Reading the note…'}
		</p>
	{/if}
	{#if error}<p class="problem" role="alert">{error}</p>{/if}
	{#if now === 'stopped' && !error}<p>Stopped.</p>{/if}
	<div class="foot">
		{#if now === 'busy'}
			<Button size="sm" onclick={() => stop.abort()}>Stop</Button>
		{:else}
			{#if text}
				{#if onput}<Button size="sm" variant="primary" onclick={put}>Put in at the top</Button>{/if}
				<Button size="sm" onclick={copy}>Copy</Button>
			{/if}
			<Button size="sm" onclick={onclose}>{text ? 'Throw away' : 'Close'}</Button>
		{/if}
		<span class="to">Written by the language model at {about.now.to}. Only you see it.</span>
	</div>
</section>

<style>
	section {
		display: grid;
		gap: var(--space-2);
		margin: var(--space-3) 0 var(--space-4);
		padding: var(--space-3) var(--space-4);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface-1);
	}
	h2 {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: 650;
	}
	p {
		margin: 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.text {
		line-height: 1.6;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.problem {
		color: var(--danger);
	}
	.foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}
	.to {
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
</style>
