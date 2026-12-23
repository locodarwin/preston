<script lang="ts">
	// Asks before notes go from a subnotebook others see to one's own Unfiled: once,
	// however many there are.
	import { noteTitle, placeName } from '../../notes';
	import { engine } from '../../sync/engine.svelte';
	import type { Note } from '../../sync/entities';
	import { outermost, under } from '../../tree';
	import ConfirmDialog from '../files/ConfirmDialog.svelte';

	interface Props {
		ws: string;
		/** The notes picked, all of one place. */
		notes: Note[];
		onconfirm: () => void;
		onclose: () => void;
	}
	let { ws, notes, onconfirm, onclose }: Props = $props();

	const replica = $derived(engine.replica(ws));
	const all = $derived(replica?.notes(notes[0]?.subnotebookId ?? null) ?? []);
	const top = $derived(
		outermost(
			all,
			notes.map((p) => p.id)
		)
	);
	const inside = $derived(top.reduce((n, p) => n + under(all, p.id).length, 0));
	const place = $derived(replica ? placeName(replica, notes[0]?.subnotebookId ?? null) : '');
	const several = $derived(top.length !== 1);
	const them = $derived(several ? 'them' : 'it');
</script>

<ConfirmDialog
	title={several
		? `Move ${top.length} notes to your Unfiled?`
		: `Move "${noteTitle(top[0])}" to your Unfiled?`}
	action="Move {them}"
	{onclose}
	{onconfirm}
>
	<p>
		Unfiled is only yours. Everyone else in {place} loses {several
			? 'these notes'
			: 'this note'}{inside ? ` and the ${inside === 1 ? 'one' : inside} under ${them}` : ''}.
	</p>
</ConfirmDialog>
