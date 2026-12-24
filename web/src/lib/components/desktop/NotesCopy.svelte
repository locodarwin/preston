<script lang="ts">
	// The readable copy of this place's notes, which the desktop app keeps in a folder on
	// this computer (desktop/src-tauri/src/folder_copy.rs). An older app has none.
	import { relative } from '../../time';
	import { notesCopy, type NotesCopy } from '../../desktop';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import Checkbox from '../Checkbox.svelte';
	import HelpLink from '../help/HelpLink.svelte';

	let copy = $state.raw<NotesCopy>();
	let on = $state(false);
	let asking = $state(false);

	async function ask(what?: 'on' | 'off' | 'now' | 'show') {
		asking = !!what;
		try {
			copy = await notesCopy(what);
		} catch (e) {
			// An older app says only that it doesn't know the question.
			if (what) toasts.error(String(e));
		}
		asking = false;
		on = !!copy?.on;
	}
	void ask();
	// While it is being written, how that goes; later, when it was last done.
	$effect(() => {
		if (!copy?.on || asking) return;
		const again = setTimeout(() => void ask(), copy.running ? 1000 : 30_000);
		return () => clearTimeout(again);
	});
</script>

{#if copy}
	<section>
		<h2>A copy to read without Preston</h2>
		<Checkbox
			label="Keep a copy of these notes as Markdown files"
			bind:checked={on}
			disabled={asking}
			onchange={(on) => void ask(on ? 'on' : 'off')}
		/>
		<p class="hint">
			{copy.on ? 'It is in' : 'It would be in'}
			<code>{copy.folder}</code>. Preston writes it and doesn't read it.
			<HelpLink topic="desktop-app" section="copy">More in Help</HelpLink>
		</p>
		{#if copy.on}
			<p class="hint" role="status">
				{#if copy.running}Copying…{:else if copy.at}Last brought up to date {relative(
						new Date(copy.at * 1000)
					)}{/if}
			</p>
			{#if copy.problem}<p class="error" role="alert">{copy.problem}</p>{/if}
			<div class="do">
				<Button disabled={copy.running || asking} onclick={() => void ask('now')}>Copy now</Button>
				<Button variant="ghost" onclick={() => void ask('show')}>Show the folder</Button>
			</div>
		{/if}
	</section>
{/if}

<style>
	code {
		overflow-wrap: anywhere;
	}
	.error {
		color: var(--danger);
	}
	.do {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
	}
</style>
