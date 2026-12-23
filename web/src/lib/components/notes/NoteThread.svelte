<script lang="ts">
	// One thread on a note: the words it is on (or the note as a whole), its
	// comments and, while it is the thread picked, the box to reply and the button
	// to resolve or reopen it. Comments are Markdown.
	import { untrack } from 'svelte';
	import type { Person } from '../../mentions';
	import { canDeleteOthersComments } from '../../roles';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import { draftsOf } from '../../sync/commentDrafts';
	import type { NoteComment, NoteThread } from '../../sync/entities';
	import {
		deleteNoteComment,
		editNoteComment,
		reopenThread,
		replyToThread,
		resolveThread
	} from '../../sync/noteComments';
	import { relative } from '../../time';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import Avatar from '../Avatar.svelte';
	import CommentEditor from '../comments/CommentEditor.svelte';
	import CommentText from '../comments/CommentText.svelte';
	import {
		imageShows,
		referenceSection,
		referenceSource,
		referenceTitle
	} from '../comments/commentSources';

	interface Props {
		ws: string;
		thread: NoteThread;
		comments: NoteComment[];
		/** Who can be mentioned here. */
		people: Person[];
		active: boolean;
		/** The words it is on are no longer in the note. */
		gone: boolean;
		/** Its note is locked: it is read, and nothing more, until unlocked. */
		locked?: boolean;
		onpick: (id: string) => void;
	}

	let { ws, thread, comments, people, active, gone, locked = false, onpick }: Props = $props();

	const me = $derived(session.user?.id ?? '');
	const references = $derived(referenceSource(ws));
	const titleOf = $derived(referenceTitle(ws));
	const sectionOf = $derived(referenceSection(ws));
	const resolved = $derived(thread.resolvedAt !== null);
	const images = $derived(imageShows(ws, thread.noteId));
	/** A thread on the note as a whole has no words of its own. */
	const whole = $derived(!thread.quote);
	const about = $derived(whole ? 'the whole note' : thread.quote);

	let box = $state<CommentEditor>();
	let empty = $state(true);
	// A comment being changed when the page went is still being changed.
	let editing = $state<string | null>(
		untrack(() => {
			const kept = locked || !me ? [] : draftsOf(me, thread.noteId);
			const own = comments.find(
				(c) => c.authorId === me && kept.some((d) => d.on === `edit:${c.id}`)
			);
			return own?.id ?? null;
		})
	);
	/** That one takes no focus: nobody asked for it just now. */
	let resumed = $state(untrack(() => editing));
	let draftBox = $state<CommentEditor>();

	function reply(e?: Event) {
		e?.preventDefault();
		const body = box?.markdown() ?? '';
		if (!body.trim() || !me) return;
		void replyToThread(ws, thread.noteId, thread.id, me, body);
		box?.clear();
	}

	// Saving what was not changed writes nothing, so the comment is not marked edited.
	function save(c: NoteComment) {
		if (draftBox && !draftBox.unchanged(c.body)) {
			const next = draftBox.markdown();
			if (next.trim() && next !== c.body) void editNoteComment(ws, c.id, next);
		}
		stopEditing();
	}
	function stopEditing() {
		draftBox?.drop();
		editing = resumed = null;
	}

	// An admin taking down what someone else wrote, with a way back.
	function removeOthers(id: string) {
		const { undo } = engine.track(() => deleteNoteComment(ws, id));
		toasts.show('Comment deleted', { onundo: () => void undo() });
	}
</script>

<!-- A click anywhere picks the thread; the button on its words does the same from the keyboard. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<article
	class="thread"
	class:active
	aria-label={whole ? 'Comments on the note' : `Comments on: ${thread.quote}`}
	data-thread-card={thread.id}
	onclick={() => {
		if (!active) onpick(thread.id);
	}}
>
	<button
		class="quote"
		class:gone
		class:whole
		type="button"
		title={gone || whole ? 'Pick this thread' : 'Show these words in the note'}
		onclick={(e) => {
			e.stopPropagation();
			onpick(thread.id);
		}}>{whole ? 'On the whole note' : thread.quote}</button
	>
	{#if gone && !resolved}
		<p class="note">The text this was on was removed.</p>
	{/if}
	<ul>
		{#each comments as c (c.id)}
			{@const author = session.personOf(ws, c.authorId)}
			<li>
				<Avatar name={author.name} src={author.avatar} size={22} />
				<div class="bubble">
					<p class="meta">
						<strong>{author.name}</strong>
						<span>{relative(c.createdAt)}{c.editedAt ? ' · edited' : ''}</span>
					</p>
					{#if editing === c.id}
						<CommentEditor
							bind:this={draftBox}
							{ws}
							noteId={thread.noteId}
							initial={c.body}
							label="Edit comment"
							{people}
							{references}
							{titleOf}
							{sectionOf}
							autofocus={resumed !== c.id}
							onsend={() => save(c)}
							onescape={stopEditing}
							keep={{ on: `edit:${c.id}` }}
						/>
						<div class="actions">
							<Button
								title="Save your changes to this comment"
								size="sm"
								variant="primary"
								onclick={() => save(c)}>Save</Button
							>
							<Button
								title="Discard your changes to this comment"
								size="sm"
								variant="ghost"
								onclick={stopEditing}>Cancel</Button
							>
						</div>
					{:else}
						<div class="body">
							<CommentText
								body={c.body}
								nameOf={(id) => session.memberName(ws, id)}
								{titleOf}
								{sectionOf}
								{images}
								ontick={c.authorId === me && !locked
									? (next) => void editNoteComment(ws, c.id, next)
									: undefined}
							/>
						</div>
						{#if locked}
							<!-- A locked note's comments stay as they are. -->
						{:else if c.authorId === me}
							<div class="links">
								<button title="Edit this comment" type="button" onclick={() => (editing = c.id)}
									>Edit</button
								>
								<button
									title="Delete this comment"
									type="button"
									onclick={() => void deleteNoteComment(ws, c.id)}>Delete</button
								>
							</div>
						{:else if session.notebook && canDeleteOthersComments(session.notebook.role)}
							<div class="links">
								<button title="Delete this comment" type="button" onclick={() => removeOthers(c.id)}
									>Delete</button
								>
							</div>
						{/if}
					{/if}
				</div>
			</li>
		{/each}
	</ul>
	{#if active && !locked}
		{#if resolved}
			<div class="actions">
				<Button
					title={whole ? 'Bring this thread back' : 'Bring this thread back, with its highlight'}
					size="sm"
					onclick={() => void reopenThread(ws, thread.id)}>Reopen</Button
				>
			</div>
		{:else}
			<form onsubmit={reply}>
				<CommentEditor
					bind:this={box}
					bind:empty
					{ws}
					noteId={thread.noteId}
					label={`Reply to the comments on: ${about}`}
					placeholder="Reply. @ mentions someone, / adds a list or refers to a heading or a note"
					{people}
					{references}
					{titleOf}
					{sectionOf}
					onsend={() => reply()}
					keep={{ on: `reply:${thread.id}` }}
				/>
				<div class="actions">
					<Button title="Post your reply" type="submit" size="sm" variant="primary" disabled={empty}
						>Reply</Button
					>
					<Button
						title={whole
							? 'Move this thread to Resolved'
							: 'Hide the highlight and move this thread to Resolved'}
						size="sm"
						onclick={() => void resolveThread(ws, thread.id)}>Resolve</Button
					>
				</div>
			</form>
		{/if}
	{/if}
</article>

<style>
	.thread {
		display: grid;
		gap: var(--space-2);
		min-width: 0;
		padding: calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-0);
	}
	.thread.active {
		border-color: var(--accent);
	}
	.quote {
		display: block;
		width: 100%;
		min-height: max(var(--tap-min), 0px);
		padding: 0 0 0 var(--space-2);
		border: none;
		border-left: 2px solid var(--border-strong);
		background: none;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		text-align: left;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		cursor: pointer;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		overflow: hidden;
	}
	.quote:hover {
		color: var(--text-primary);
	}
	.quote.gone {
		border-left-color: var(--danger);
	}
	.quote.whole {
		font-style: italic;
	}
	.note {
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	ul {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		gap: var(--space-2);
		align-items: flex-start;
	}
	.bubble {
		flex: 1;
		min-width: 0;
	}
	.meta {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		align-items: baseline;
		font-size: var(--text-sm);
	}
	.meta span {
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	/* The card fills a wide panel; its words keep a length of line easy to read. */
	.body {
		max-width: 70ch;
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	.links {
		display: flex;
		gap: var(--space-2);
		margin-top: var(--space-1);
	}
	.links button {
		min-height: max(var(--tap-min), 0px);
		padding: 0;
		border: none;
		background: none;
		font-size: var(--text-xs);
		color: var(--text-secondary);
		cursor: pointer;
	}
	.links button:hover {
		color: var(--text-primary);
		text-decoration: underline;
	}
	form {
		display: grid;
		gap: var(--space-2);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
</style>
