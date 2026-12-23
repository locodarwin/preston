<script lang="ts">
	// The import dialog alone, over a target that keeps nothing but the paths of
	// what it was given, slowly enough to be stopped. ?dark shows it in the dark
	// colors.
	import Toaster from '../../Toaster.svelte';
	import ImportNotesDialog from '../ImportNotesDialog.svelte';
	import type { NotesTarget } from '../notesTarget';

	let open = $state(false);
	let done = $state('');
	if (new URLSearchParams(location.search).has('dark'))
		document.documentElement.dataset.scheme = 'dark';

	const target: NotesTarget = {
		name: 'Kitchen remodel',
		async save({ notes }, { signal, onProgress }) {
			for (let i = 0; i < 4; i++) {
				onProgress(i / 4);
				await new Promise((r) => setTimeout(r, 40));
				signal.throwIfAborted();
			}
			done = `kept: ${notes.map((p) => p.path).join(' ')}`;
			return { notices: [], undo: async () => void (done = 'undone') };
		}
	};

	let longest = 0;
	let last = performance.now();
	setInterval(() => {
		const now = performance.now();
		longest = Math.max(longest, now - last);
		last = now;
	}, 10);

	Object.assign(window, {
		exchange: {
			/** The longest the note went without an answer since this was last asked, in milliseconds. */
			stalled: () => {
				const was = longest;
				longest = 0;
				return was;
			}
		}
	});
</script>

<main>
	<h1>Import</h1>
	<p><button onclick={() => (open = true)}>Import</button></p>
	<output>{done}</output>
</main>
{#if open}<ImportNotesDialog {target} onclose={() => (open = false)} />{/if}
<Toaster />
