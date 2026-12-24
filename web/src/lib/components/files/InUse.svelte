<script lang="ts">
	// Asks before files, or old versions of them, go that something uses, or that something
	// may use as far as is known without the server (files/uses.ts).
	import type { InUse } from '../../files/uses';
	import ConfirmDialog from './ConfirmDialog.svelte';

	let { found, onclose, onconfirm }: { found: InUse; onclose: () => void; onconfirm: () => void } =
		$props();

	const { used, of, what, isKnown } = $derived(found);
	const them = $derived(of === 1 ? 'it' : 'them');
	const said = $derived.by(() => {
		if (!used.length) return '';
		if (used.length > 1) return `${used.length} of these ${what}s are used in notes.`;
		const [{ name, notes }] = used;
		if (notes) return `${name} is used in ${notes === 1 ? '1 note' : `${notes} notes`}.`;
		return what === 'version'
			? `${name} is used by itself, in a note or what a note said before.`
			: `${name} is used where you don't see it here: in what a note said before, a template, or a note that isn't yours to see.`;
	});
	const after = $derived.by(() => {
		if (what === 'version') return `A link to a version that is deleted leads nowhere.`;
		const isOne = used.length === 1 && used[0].notes === 1;
		const uses = isOne ? 'It will' : "They'll";
		const shows = used.length ? `${uses} show` : 'A note that does will show';
		return `${shows} the file as deleted. The trash keeps it for 30 days, so you can bring it back.`;
	});
</script>

<ConfirmDialog
	title={used.length ? "Delete what's in use?" : 'Delete anyway?'}
	action="Delete"
	{onclose}
	{onconfirm}
>
	{#if said}<p>{said}</p>{/if}
	{#if !isKnown}
		<p>
			Without a connection, Preston can't tell whether a note that isn't on this device uses {them}.
		</p>
	{/if}
	<p>{after}</p>
</ConfirmDialog>
