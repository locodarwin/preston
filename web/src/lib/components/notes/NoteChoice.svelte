<script lang="ts">
	// Finding a note by its title or another of its names: a field, and under
	// it what matches, which the arrows walk and Enter picks. The
	// places it may go to come first, found by their names too.
	import { tick } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { noteTitle, placeName, whereIs } from '../../notes';
	import { score } from '../../search';
	import { engine } from '../../sync/engine.svelte';
	import type { Note } from '../../sync/entities';
	import { above, findNotes } from './noteList';

	/** What was picked: a note, or the top of a subnotebook or of Unfiled. */
	export interface Picked {
		note: Note | null;
		subnotebookId: string | null;
	}

	interface Props {
		ws: string;
		label: string;
		/** The subnotebooks to look in, null for Unfiled; or none for every note there is. */
		places?: (string | null)[];
		/** Whether the top of each is offered too. */
		tops?: boolean;
		/** Notes that cannot be picked. */
		except?: (note: Note) => boolean;
		autofocus?: boolean;
		onpick: (picked: Picked) => void;
	}
	let {
		ws,
		label,
		places,
		tops = false,
		except = () => false,
		autofocus = false,
		onpick
	}: Props = $props();
	const uid = $props.id();

	const replica = $derived(engine.replica(ws));
	const notes = $derived(
		(places
			? places.flatMap((id) => replica?.notes(id) ?? [])
			: (replica?.allNotes() ?? [])
		).filter((p) => !except(p))
	);
	const byId = $derived(new Map(notes.map((p) => [p.id, p])));
	let words = $state('');
	let active = $state(0);

	interface Choice extends Picked {
		id: string;
		title: string;
		where: string;
	}
	const choices = $derived.by((): Choice[] => {
		const r = replica;
		if (!r) return [];
		const q = words.trim();
		const found = q
			? findNotes(notes, q, 30).filter((f) => !f.text)
			: notes.slice(0, 30).map((note) => ({ note }));
		const several = !places || places.length > 1;
		const heads = (tops ? (places ?? []) : []).map((id) => ({ id, name: placeName(r, id) }));
		return [
			...heads
				.filter((h) => !q || score(h.name, q.toLowerCase()) > 0)
				.map((h) => ({
					id: h.id ?? 'unfiled',
					title: several ? h.name : 'At the top',
					where: !several ? '' : h.id === null ? 'Only yours' : 'Subnotebook',
					note: null,
					subnotebookId: h.id
				})),
			...found.map(({ note }) => ({
				id: note.id,
				title: noteTitle(note),
				where: [several ? whereIs(r, note) : '', ...above(byId, note).map(noteTitle)]
					.filter(Boolean)
					.join(' / '),
				note,
				subnotebookId: note.subnotebookId
			}))
		];
	});
	$effect(() => {
		void words;
		active = 0;
	});
	$effect(() => {
		if (words.trim()) announce(`${choices.length} found`, 500);
	});

	let input = $state<HTMLInputElement>();
	$effect(() => {
		if (autofocus) input?.focus();
	});
	function keys(e: KeyboardEvent) {
		const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
		if (by) {
			e.preventDefault();
			active = Math.max(0, Math.min(choices.length - 1, active + by));
			void tick().then(() =>
				document.getElementById(`${uid}-${active}`)?.scrollIntoView({ block: 'nearest' })
			);
		} else if (e.key === 'Enter' && !e.isComposing) {
			// The dialog's own button is not what Enter means here.
			e.preventDefault();
			if (choices[active]) onpick(choices[active]);
		}
	}
</script>

<div class="choice">
	<label for="{uid}-words">{label}</label>
	<input
		id="{uid}-words"
		type="search"
		autocomplete="off"
		placeholder={tops && places && places.length > 1
			? 'A subnotebook or a note'
			: 'Words in its title'}
		role="combobox"
		aria-expanded="true"
		aria-controls="{uid}-list"
		aria-autocomplete="list"
		aria-activedescendant={choices[active] ? `${uid}-${active}` : undefined}
		bind:this={input}
		bind:value={words}
		onkeydown={keys}
	/>
	<ul id="{uid}-list" role="listbox" aria-label={label}>
		{#each choices as c, i (c.id)}
			<!-- The field has the keys. -->
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<li
				id="{uid}-{i}"
				role="option"
				aria-selected={i === active}
				onclick={() => onpick(c)}
				onpointermove={() => (active = i)}
			>
				<span class="title">{c.title}</span>
				{#if c.where}<span class="where">{c.where}</span>{/if}
			</li>
		{/each}
	</ul>
	{#if !choices.length}
		<p class="none">{words.trim() ? 'Nothing is called that.' : 'No notes yet.'}</p>
	{/if}
</div>

<style>
	.choice {
		display: grid;
		gap: var(--space-1);
	}
	label {
		font-size: var(--text-sm);
		font-weight: 550;
	}
	input {
		width: 100%;
		min-height: max(var(--tap-min), 34px);
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--input-bg);
		color: var(--input-text);
	}
	ul {
		max-height: min(260px, 40vh);
		margin: var(--space-1) 0 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
	}
	li {
		display: grid;
		align-content: center;
		min-height: max(var(--tap-min), 34px);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-md);
		cursor: pointer;
	}
	li[aria-selected='true'] {
		box-shadow: inset 3px 0 0 var(--accent);
		background: var(--accent-soft);
	}
	.title,
	.where {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.where {
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	.none {
		margin: 0;
		padding: var(--space-2);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
</style>
