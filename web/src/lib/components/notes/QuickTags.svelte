<script lang="ts">
	// The tags of a quick note, in its dialog, and the box that puts more on it. Loaded once
	// one is open, for every page has the Quick note.
	import NoteTags from './NoteTags.svelte';
	import type { QuickSession } from './quickSession.svelte';
	import { setQuickTag } from './quickTags';
	import TagBox from './TagBox.svelte';

	interface Props {
		session: QuickSession;
		/** Its title as it is being typed. */
		title: string;
		/** Whether its tags can't be changed. */
		fixed: boolean;
	}
	let { session, title, fixed }: Props = $props();
	/** What the box opens beside, while it does. */
	let tagging = $state.raw<Element | null>(null);
</script>

<NoteTags tags={session.tags} plain onadd={fixed ? undefined : (by) => (tagging = by)} />
{#if tagging}
	<TagBox
		ws={session.ws}
		own={{
			name: title.trim() || 'this note',
			tags: session.tags,
			set: (tag, on) => setQuickTag(session, tag, on)
		}}
		quiet
		by={tagging}
		onclose={() => (tagging = null)}
	/>
{/if}
