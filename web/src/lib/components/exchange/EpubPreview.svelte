<script lang="ts">
	// An EPUB a page at a time, on a screen the size of a phone, an e-reader or a
	// tablet. The frame it is in runs no scripts and loads nothing from outside.
	import { onDestroy } from 'svelte';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { announce } from '../../announce.svelte';
	import { DEVICES, EpubPages, type Device } from './epubPages';

	interface Props {
		/** The file, or null while there is none. */
		bytes: Uint8Array | null;
		/** A newer one is on its way. */
		busy: boolean;
	}
	let { bytes, busy }: Props = $props();
	const uid = $props.id();

	let device = $state.raw<Device>(DEVICES[1]);
	let book = $state.raw<EpubPages | null>(null);
	let failed = $state(false);
	let path = $state('');
	/** The screen on show within the page, and how many it takes. */
	let screen = $state(0);
	let screens = $state(1);
	/** Where to open the next page: its start, or its end when going back. */
	let end = false;
	/** The frame has yet to say how many screens the page takes, and turns asked for meanwhile. */
	let loading = false;
	let waiting = 0;
	let frame = $state<HTMLIFrameElement>();
	let room = $state({ width: 0, height: 0 });

	$effect(() => {
		if (!bytes) return;
		let gone = false;
		EpubPages.open(bytes).then(
			(b) => {
				if (gone) return b.close();
				failed = false;
				// The same page as before, where the new book has it.
				if (!b.pages.some((p) => p.path === path)) {
					path = b.pages[0]?.path ?? '';
					screen = 0;
				}
				// The old one is there until the new one is.
				book?.close();
				book = b;
			},
			(err) => {
				console.warn('Preston: the preview could not be opened:', err);
				if (!gone) failed = true;
			}
		);
		return () => {
			gone = true;
		};
	});
	onDestroy(() => book?.close());

	const at = $derived(book?.pages.findIndex((p) => p.path === path) ?? -1);
	const html = $derived(book && at >= 0 ? book.html(path, device) : '');
	$effect(() => {
		if (html) loading = true;
	});
	const listed = $derived(book?.pages.filter((p) => p.name) ?? []);
	/** The entry of the contents the page is under. */
	const under = $derived(book?.pages.slice(0, at + 1).findLast((p) => p.name));
	/** The screen's frame around it, in pixels at any scale (the borders below). */
	const EDGE = { width: 28, height: 42 };
	const scale = $derived(
		Math.max(
			0.1,
			Math.min(
				1,
				(room.width - EDGE.width) / device.width,
				(room.height - EDGE.height) / device.height
			)
		)
	);
	function turned() {
		const doc = frame?.contentDocument;
		if (!doc?.body) return;
		const way = doc.documentElement.dir === 'rtl' ? 1 : -1;
		doc.body.style.transform = `translateX(${way * screen * device.width}px)`;
	}
	function loaded() {
		const doc = frame?.contentDocument;
		// A page already turned away from can still arrive.
		if (!doc?.body || doc.documentElement.dataset.page !== path) return;
		doc.body.style.transform = '';
		screens = Math.max(1, Math.ceil((doc.body.scrollWidth - 1) / device.width));
		screen = end ? screens - 1 : Math.min(screen, screens - 1);
		end = false;
		loading = false;
		turned();
		while (waiting && !loading) {
			const by = waiting > 0 ? 1 : -1;
			waiting -= by;
			turn(by);
		}
	}
	function open(to: string, atEnd = false) {
		path = to;
		screen = 0;
		end = atEnd;
		loading = true;
	}
	const first = $derived(at <= 0 && screen === 0);
	const last = $derived(!book || (at === book.pages.length - 1 && screen === screens - 1));
	function turn(by: 1 | -1) {
		if (loading) {
			waiting += by;
			return;
		}
		if (!book || (by < 0 ? first : last)) return;
		if (screen + by >= 0 && screen + by < screens) {
			screen += by;
			turned();
		} else open(book.pages[at + by].path, by < 0);
		announce(by > 0 ? 'Next page' : 'Previous page');
	}
	function keys(e: KeyboardEvent) {
		if (e.altKey || e.ctrlKey || e.metaKey) return;
		if ((e.target as HTMLElement).closest('select, input')) return;
		if (e.key === 'ArrowRight' || e.key === 'PageDown') turn(1);
		else if (e.key === 'ArrowLeft' || e.key === 'PageUp') turn(-1);
		else return;
		e.preventDefault();
	}
</script>

<!-- The arrow keys only repeat what its buttons do. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="preview" aria-labelledby="{uid}-title" onkeydown={keys}>
	<header>
		<h3 id="{uid}-title">Preview</h3>
		<fieldset>
			<legend class="visually-hidden">Screen</legend>
			{#each DEVICES as d (d.id)}
				<label>
					<input
						class="visually-hidden"
						type="radio"
						name="{uid}-device"
						checked={device === d}
						onchange={() => (device = d)}
					/>
					<span>{d.name}</span>
				</label>
			{/each}
		</fieldset>
	</header>
	<div class="room" bind:clientWidth={room.width} bind:clientHeight={room.height} aria-busy={busy}>
		{#if html}
			<div
				class="screen {device.id}"
				class:busy
				style:width="{device.width * scale}px"
				style:height="{device.height * scale}px"
			>
				<iframe
					bind:this={frame}
					title="The page as {device.name === 'E-reader'
						? 'an'
						: 'a'} {device.name.toLowerCase()} shows it"
					sandbox="allow-same-origin"
					srcdoc={html}
					tabindex="-1"
					width={device.width}
					height={device.height}
					style:transform="scale({scale})"
					onload={loaded}
				></iframe>
			</div>
		{:else}
			<p class="none">
				{failed ? 'The preview could not be shown.' : busy ? 'Making the preview…' : 'No preview.'}
			</p>
		{/if}
	</div>
	<footer>
		<button type="button" aria-label="Previous page" disabled={first} onclick={() => turn(-1)}
			><ChevronLeft size={18} /></button
		>
		<select
			aria-label="Go to"
			disabled={!listed.length}
			value={under?.path ?? ''}
			onchange={(e) => open(e.currentTarget.value)}
		>
			{#if !under}<option value="">Start</option>{/if}
			{#each listed as p (p.path)}<option value={p.path}>{p.name}</option>{/each}
		</select>
		<span class="tabular count">{screen + 1} of {screens}</span>
		<button type="button" aria-label="Next page" disabled={last} onclick={() => turn(1)}
			><ChevronRight size={18} /></button
		>
	</footer>
</section>

<style>
	.preview {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: auto minmax(0, 1fr) auto;
		gap: var(--space-3);
		min-height: 0;
		height: 100%;
	}
	header,
	footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}
	h3 {
		margin: 0;
		font-size: var(--text-md);
	}
	fieldset {
		display: flex;
		margin: 0;
		padding: 2px;
		border: none;
		border-radius: var(--radius-md);
		background: var(--surface-3);
	}
	label {
		position: relative;
	}
	label span {
		display: grid;
		place-items: center;
		min-height: max(var(--tap-min), 26px);
		padding: 0 var(--space-2);
		border-radius: var(--radius-sm);
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 550;
		cursor: pointer;
	}
	label input:checked + span {
		background: var(--surface-0);
		color: var(--text-primary);
	}
	label input:focus-visible + span {
		box-shadow: var(--focus-ring);
	}
	.room {
		display: grid;
		place-items: center;
		min-height: 0;
		overflow: hidden;
	}
	.screen {
		box-sizing: content-box;
		overflow: hidden;
		border: 12px solid var(--border-strong);
		border-radius: 18px;
		transition: opacity var(--dur-micro) var(--ease);
	}
	.reader {
		border-width: 14px 14px 28px;
	}
	.busy {
		opacity: 0.6;
	}
	iframe {
		display: block;
		border: none;
		/* Clicks stay with the dialog, and its keys with them. */
		pointer-events: none;
		transform-origin: 0 0;
	}
	@media (max-width: 860px) {
		/* The switch above it says so already. */
		h3 {
			display: none;
		}
		header {
			justify-content: center;
		}
	}
	.none {
		color: var(--text-secondary);
	}
	footer button {
		display: grid;
		place-items: center;
		flex: none;
		width: max(var(--tap-min), 32px);
		height: max(var(--tap-min), 32px);
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--text-primary);
		cursor: pointer;
	}
	footer button:hover:not(:disabled) {
		background: var(--surface-3);
	}
	footer button:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	footer select {
		flex: 1;
		min-width: 0;
		min-height: max(var(--tap-min), 32px);
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	.count {
		flex: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
</style>
