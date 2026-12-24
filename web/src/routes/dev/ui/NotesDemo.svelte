<script lang="ts">
	// The style guide's notes: the Garden subnotebook's, on the sample notebook
	// (sample.ts), with its tree of notes beside the note shown.
	import Button from '#lib/components/Button.svelte';
	import NoteComments from '#lib/components/notes/NoteComments.svelte';
	import NoteHistory from '#lib/components/history/NoteHistory.svelte';
	import { CommentPins } from '#lib/docs/commentPins.svelte.js';
	import Notes from '#lib/components/notes/Notes.svelte';
	import NoteContents from '#lib/components/notes/NoteContents.svelte';
	import { GARDEN_NOTE, SAMPLE_ME, SAMPLE_SUBNOTEBOOK, SAMPLE_WS } from './sample';

	const samplePins = new CommentPins();
	samplePins.active = 'th-beans';
	samplePins.ready = true;
	let noteId = $state<string | null>(null);
	let template = $state<string | null>(null);
	let historyOpen = $state(false);
	let sampleDoc = $state<HTMLElement>();
	const hour = 3600_000;
	const history = [
		{
			id: 'v3',
			actorId: SAMPLE_ME,
			actorName: 'Sam Rivera',
			at: new Date(Date.now() - hour).toISOString(),
			body: 'Beds: tomatoes along the south fence, beans where the squash was.'
		},
		{
			id: 'e1',
			actorId: 'u-pia',
			actorName: 'Pia',
			at: new Date(Date.now() - 20 * hour).toISOString(),
			body: '',
			event: 'unlocked' as const
		},
		{
			id: 'e0',
			actorId: 'u-pia',
			actorName: 'Pia',
			at: new Date(Date.now() - 25 * hour).toISOString(),
			body: '',
			event: 'locked' as const
		},
		{
			id: 'v2',
			actorId: 'u-pia',
			actorName: 'Pia',
			at: new Date(Date.now() - 26 * hour).toISOString(),
			name: 'Before the frost',
			body: 'Beds: tomatoes along the fence, squash again.'
		},
		{
			id: 'v1',
			actorId: '',
			actorName: '',
			at: new Date(Date.now() - 80 * hour).toISOString(),
			body: 'Beds: tomatoes.'
		}
	];
</script>

<section>
	<h2>Notes</h2>
	<p class="note">
		A subnotebook's notes, on a tab of their own: the tree of notes beside the note, which folds
		away, and the note's path, people, Markdown view and menu above it. A note can have a template,
		other names, a picture and fields; one with none of them is only its title and text.
	</p>
	<p class="note">
		Links typed with [[ show what they point at; a note ends with what links to it. Its history
		shows each version's changes, and who locked and unlocked the note.
	</p>
	<p class="note">
		The lock beside Markdown locks a note against changes until someone unlocks it; a locked note
		says who locked it under its title.
	</p>
	<p class="note">
		In the app, selecting words offers Comment. A thread's words are highlighted, and its comments
		are in the Comments tab beside the note, or over its edge when there is no room. The panel is
		below; a note with no live document yet, as here, draws no highlights.
	</p>
	<div>
		<Button size="sm" onclick={() => (historyOpen = true)}>Open a note's history</Button>
	</div>
	<NoteHistory
		ws={SAMPLE_WS}
		noteId={GARDEN_NOTE}
		title="Garden"
		bind:open={historyOpen}
		sample={history}
	/>
	<div class="notes-demo">
		<Notes
			ws={SAMPLE_WS}
			subnotebookId={SAMPLE_SUBNOTEBOOK}
			{noteId}
			{template}
			heading="h3"
			go={(to) => {
				if (to.note !== undefined) noteId = to.note;
				if (to.template !== undefined) template = to.template;
			}}
		/>
	</div>
	<p class="note">
		With 200 px left over beside the note, a panel there switches between the list of notes and the
		note's contents, as below, and the note's edge drags to change its width. With the panel hidden,
		as here, the note takes all the room and has no edge to drag.
	</p>
	<div class="contents-demo">
		<div class="doc-body" bind:this={sampleDoc}>
			<h3>This year</h3>
			<h4>South fence</h4>
			<h3>Suppliers</h3>
		</div>
		<NoteContents root={sampleDoc} scroller={sampleDoc} barHeight={0} source={false} />
	</div>
	<div class="comments-demo">
		<NoteComments
			ws={SAMPLE_WS}
			noteId={GARDEN_NOTE}
			subnotebookId={SAMPLE_SUBNOTEBOOK}
			pins={samplePins}
		/>
	</div>
</section>

<style>
	.notes-demo {
		height: 420px;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		overflow: hidden;
	}
	.comments-demo {
		max-width: 340px;
		padding: var(--space-2);
		background: var(--surface-1);
	}
	.contents-demo {
		display: grid;
		grid-template-columns: 1fr 240px;
		gap: var(--space-4);
	}
	/* As the style guide's own sections. */
	section {
		display: grid;
		gap: var(--space-4);
		padding: var(--space-6) 0 calc(var(--space-6) - 1px);
		border-bottom: var(--border-width) solid var(--border);
	}
	h2 {
		font-size: var(--text-xl);
	}
	.note {
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
</style>
