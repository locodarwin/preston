<script lang="ts">
	// One line of text that is saved while it is typed (draft.svelte.ts).
	import { untrack } from 'svelte';
	import type { Stretch } from '../../mergeWords';
	import { Draft } from './draft.svelte';

	interface Props {
		/** What is stored. */
		value: string;
		/** With what it was before, and what of that was typed here last. */
		onsave: (text: string, from: string, own: Stretch) => void;
		/** What is stored of what is typed. One that comes to nothing is not saved, if `needed`. */
		means?: (text: string) => string;
		needed?: boolean;
		label?: string;
		maxlength?: number;
	}
	let {
		value,
		onsave,
		means = (t) => t.trim(),
		needed = false,
		label,
		maxlength
	}: Props = $props();

	// The last there was of it: as the field goes, what it is of may be gone.
	let stored = '';
	const draft = untrack(
		() =>
			new Draft(
				(text, from, own) => {
					const said = means(text);
					if (said !== means(stored) && (said || !needed)) onsave(said, from, own);
				},
				{ same: (a, b) => means(a) === means(b) }
			)
	);
	$effect(() => {
		stored = value;
		untrack(() => draft.follow(stored));
	});
	$effect(() => () => draft.flush());
	function left() {
		draft.left();
		draft.text = value;
	}
</script>

<input
	type="text"
	{maxlength}
	autocomplete="off"
	aria-label={label}
	value={draft.text}
	oninput={(e) => draft.typed(e.currentTarget.value)}
	onblur={left}
	{@attach draft.field}
/>
