<script lang="ts">
	// What someone wrote that this device had no room to keep, over whatever page comes
	// as they are signed out: to read, copy or save as a file. It is nowhere else.
	import { copyText } from '../clipboard';
	import Button from '../components/Button.svelte';
	import { saveBlob } from '../pictureAddress';
	import { toasts } from '../toasts.svelte';
	import { leftOnPage } from './leftOnPage.svelte';

	const words = $derived(
		leftOnPage.items
			.map((r) => [r.name, ...r.parts.map((p) => `${p.label}:\n${p.text}`)].filter(Boolean))
			.map((lines) => lines.join('\n\n'))
			.join('\n\n\n')
	);
	const focusNow = (el: HTMLElement) => el.focus();

	async function copy() {
		if (await copyText(words)) toasts.show('Copied');
		else toasts.error('The browser did not let Preston copy. Select the text to copy it.');
	}
</script>

<section aria-labelledby="left-on-page">
	<h2 id="left-on-page" tabindex="-1" {@attach focusNow}>Copy what you wrote</h2>
	<p>
		You were signed out, and this device had no room to keep these words. They are only on this
		page. Copy them or save them as a file before you close it.
	</p>
	<!-- It scrolls, so the keyboard has to reach it. -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div class="text" role="group" aria-label="What you wrote" tabindex="0">{words}</div>
	<div class="actions">
		<Button size="sm" variant="primary" onclick={() => void copy()}>Copy</Button>
		<Button size="sm" onclick={() => saveBlob(new Blob([words + '\n']), 'What you wrote.txt')}
			>Save as text</Button
		>
		<Button size="sm" variant="ghost" onclick={() => leftOnPage.done()}
			>I have it, remove it from here</Button
		>
	</div>
</section>

<style>
	section {
		display: grid;
		gap: var(--space-3);
		width: min(760px, 100% - 2 * var(--space-4));
		margin: var(--space-4) auto;
		padding: var(--space-4);
		border: var(--border-width) solid var(--danger);
		border-radius: var(--radius-lg);
		background: var(--surface-1);
	}
	h2 {
		font-size: var(--text-md);
	}
	h2:focus-visible {
		box-shadow: none;
	}
	p {
		margin: 0;
		font-size: var(--text-sm);
	}
	.text {
		max-height: 40vh;
		padding: var(--space-3);
		overflow-y: auto;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-0);
		font-family: var(--font-note);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
</style>
