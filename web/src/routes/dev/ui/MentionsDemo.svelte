<script lang="ts">
	// A comment's box and what it shows, loaded apart from the style guide so it
	// stays inside its script budget. Nothing here is saved.
	import CommentEditor from '#lib/components/comments/CommentEditor.svelte';
	import CommentText from '#lib/components/comments/CommentText.svelte';
	import { referenceSource } from '#lib/components/comments/commentSources.js';
	import type { Person } from '#lib/mentions.js';
	import sampleAvatar from './sample-avatar.jpg';
	import { GARDEN_NOTE, SAMPLE_WS } from './sample';

	const people: Person[] = [
		{ userId: 'u-dana', name: 'Dana Whitfield', avatar: sampleAvatar },
		{ userId: 'u-lee', name: 'Lee Park' },
		{ userId: 'u-sam', name: 'Sam Ortega' }
	];
	let ticked = $state(
		'## Before planting\n\n- [x] Order **seeds**\n- [ ] Ask @[Sam Ortega](user:u-sam) about the beds\n\n> Water in the *morning*.\n\n```\nrows: 6\n```'
	);
</script>

<div class="field">
	<CommentEditor
		ws={SAMPLE_WS}
		noteId={GARDEN_NOTE}
		label="Sample comment"
		placeholder="Write a comment"
		{people}
		references={referenceSource(SAMPLE_WS)}
	/>
</div>
<CommentText
	body={ticked}
	nameOf={(id) => people.find((p) => p.userId === id)?.name}
	ontick={(next) => (ticked = next)}
/>

<style>
	.field {
		max-width: 420px;
		margin-bottom: var(--space-3);
	}
</style>
