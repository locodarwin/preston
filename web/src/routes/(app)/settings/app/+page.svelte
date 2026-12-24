<script lang="ts">
	// What belongs to the desktop app on this computer, which keeps it itself: no server and
	// no other device hears of it.
	import Checkbox from '#lib/components/Checkbox.svelte';
	import Button from '#lib/components/Button.svelte';
	import NotesCopy from '#lib/components/desktop/NotesCopy.svelte';
	import HelpLink from '#lib/components/help/HelpLink.svelte';
	import Kbd from '#lib/components/Kbd.svelte';
	import KeyRecorder from '#lib/components/keys/KeyRecorder.svelte';
	import { announce } from '#lib/announce.svelte.js';
	import { copyText } from '#lib/clipboard.js';
	import { appSettings, setKeepRunning, setQuickKeys, type AppSettings } from '#lib/desktop.js';
	import { format, spoken } from '#lib/keys/chord.js';
	import { keymap } from '#lib/keys/keymap.svelte.js';
	import { toasts } from '#lib/toasts.svelte.js';

	let app = $state.raw<AppSettings | null>();
	const load = async () => (app = await appSettings());
	void load();

	let recording = $state(false);
	let error = $state('');

	async function setKeys(keys: string) {
		recording = false;
		error = '';
		try {
			await setQuickKeys(keys);
			announce(
				keys
					? `${spoken(keys, keymap.apple)} opens a quick note from any program.`
					: 'No keys open a quick note from other programs.'
			);
		} catch (e) {
			error = String(e);
		}
		await load();
	}
</script>

<svelte:head><title>Desktop app · Preston</title></svelte:head>

<p class="hint">These belong to the app on this computer.</p>

{#if app === null}
	<p>This page is for the desktop app. If you are in it, a newer version of the app has these.</p>
{:else if app}
	<section>
		<h2>Quick note from any program</h2>
		{#if app.takes_keys}
			<p class="hint">These keys bring Preston forward with a quick note, whatever you are in.</p>
			<div class="keys">
				{#if recording}
					<KeyRecorder
						name="a quick note from any program"
						anywhere={false}
						onrecord={(keys) => void setKeys(keys)}
						oncancel={() => (recording = false)}
					/>
				{:else}
					{#if app.keys}<Kbd keys={format(app.keys, keymap.apple)[0]} />{:else}<span>No keys</span
						>{/if}
					<Button onclick={() => ((recording = true), (error = ''))}>Change</Button>
					{#if app.keys}<Button variant="ghost" onclick={() => void setKeys('')}>Remove</Button
						>{/if}
				{/if}
			</div>
			{#if error || app.problem}<p class="error" role="alert">{error || app.problem}</p>{/if}
		{:else}
			<p class="hint">
				This computer uses Wayland, which lets no program take keys for itself. In your system's
				keyboard settings, add a shortcut that runs this command:
			</p>
			<div class="keys">
				<code>{app.command}</code>
				<Button
					onclick={async () => {
						if (app && (await copyText(app.command))) toasts.show('Copied');
					}}>Copy</Button
				>
			</div>
		{/if}
		<p class="hint">
			<HelpLink topic="desktop-app" section="quick-note">More in Help</HelpLink>
		</p>
	</section>
	<section>
		<h2>When you close the window</h2>
		<Checkbox
			label="Keep Preston running"
			checked={app.keep_running}
			onchange={(on) => void setKeepRunning(on).catch((e) => toasts.error(String(e)))}
		/>
		<p class="hint">
			A quick note then opens without a wait, with the window closed too. Quit is in the menu of
			Preston's icon in the tray, and in the Preston menu at the top of the window.
		</p>
	</section>
	<NotesCopy />
{/if}

<style>
	.keys {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
	}
	code {
		overflow-wrap: anywhere;
	}
	.error {
		color: var(--danger);
	}
</style>
