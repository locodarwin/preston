<script lang="ts">
	import '@fontsource-variable/inter';
	import '@fontsource-variable/source-serif-4';
	import '@fontsource-variable/nunito';
	import '@fontsource-variable/jetbrains-mono';
	import '#lib/styles/tokens.css';
	import '#lib/styles/base.css';
	import { untrack } from 'svelte';
	import { afterNavigate, beforeNavigate } from '$app/navigation';
	import { updated } from '$app/state';
	import Announcer from '#lib/components/Announcer.svelte';
	import Toaster from '#lib/components/Toaster.svelte';
	import { onlyPrestonMenus } from '#lib/desktop.js';
	import { watchHover } from '#lib/hoverText.js';
	import { leaving } from '#lib/leaving.svelte.js';
	import LeftOnPage from '#lib/recovered/LeftOnPage.svelte';
	import { leftOnPage } from '#lib/recovered/leftOnPage.svelte.js';
	import { hurryStyles, watchParts } from '#lib/part.js';
	import { markReady } from '#lib/perf.js';
	import { preferences } from '#lib/preferences.svelte.js';
	import { appearance } from '#lib/theme/appearance.svelte.js';
	import { updates, watchUpdates } from '#lib/update.svelte.js';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	// Re-applies whenever a setting or the OS scheme changes.
	$effect(() => {
		void appearance.current;
		void appearance.scheme;
		void appearance.custom;
		appearance.apply();
	});

	// Every field takes this from the page, but those that say their own. A note's text, which has
	// Preston's checker (components/doc/spelling.ts), never has the browser's.
	$effect(() => {
		if (preferences.current.spellCheck) document.documentElement.removeAttribute('spellcheck');
		else document.documentElement.setAttribute('spellcheck', 'false');
	});

	afterNavigate(() => void (leaving.on = false));

	$effect(() => watchHover());

	// In the desktop app, right-click opens only Preston's own menus (and text's).
	$effect(onlyPrestonMenus);

	// A new build deployed while the app is open offers a reload.
	$effect(() => watchUpdates(() => updated.check()));
	$effect(() => {
		if (updated.current) untrack(() => updates.offer('deployed'));
	});
	beforeNavigate(({ willUnload }) => {
		if (!willUnload) hurryStyles();
	});
	$effect(() =>
		watchParts(
			() => updated.check(),
			() => updates.offer('deployed', true)
		)
	);

	// Children mount first, so the first page is in the document here,
	// in place of the frame index.html painted while the scripts loaded.
	$effect(() => {
		document.getElementById('preston-frame')?.remove();
		markReady();
	});
</script>

{#if leftOnPage.items.length}
	<LeftOnPage />
{/if}
{#if leaving.on}
	<p class="leaving">Signing out</p>
{:else}
	{@render children()}
{/if}
<Toaster />
<Announcer />

<style>
	.leaving {
		display: grid;
		place-items: center;
		height: 100dvh;
		margin: 0;
		color: var(--text-muted);
	}
</style>
