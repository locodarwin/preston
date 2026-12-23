<script lang="ts">
	// The style guide's bible: the Garden series', on the sample library
	// (sample.ts), with its tree of pages beside the page shown.
	import Button from '#lib/components/Button.svelte';
	import PageComments from '#lib/components/wiki/PageComments.svelte';
	import PageHistory from '#lib/components/wiki/PageHistory.svelte';
	import { CommentPins } from '#lib/docs/commentPins.svelte.js';
	import SpacePages from '#lib/components/bible/SpacePages.svelte';
	import WikiContents from '#lib/components/wiki/WikiContents.svelte';
	import { GARDEN_PAGE, SAMPLE_ME, SAMPLE_PROJECT, SAMPLE_WS } from './sample';

	const samplePins = new CommentPins();
	samplePins.active = 'th-beans';
	samplePins.ready = true;
	let pageId = $state<string | null>(null);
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
	<h2>Compendium</h2>
	<p class="note">
		A book's compendium, or its series', on a tab of its own: the tree of pages beside the page,
		which folds away, and the page's path, people, Markdown view and menu above it. A page can have
		a template, other names, a picture and fields; one with none of them is only its title and text.
	</p>
	<p class="note">
		Links typed with [[ show what they point at; a page ends with what links to it. Its history
		shows each version's changes, and who locked and unlocked the page.
	</p>
	<p class="note">
		The lock beside Markdown locks a page against changes until someone unlocks it; a locked page
		says who locked it under its title.
	</p>
	<p class="note">
		In the app, selecting words offers Comment. A thread's words are highlighted, and its comments
		are in the Comments tab beside the page, or over its edge when there is no room. The panel is
		below; a page with no live document yet, as here, draws no highlights.
	</p>
	<div>
		<Button size="sm" onclick={() => (historyOpen = true)}>Open page history</Button>
	</div>
	<PageHistory
		ws={SAMPLE_WS}
		pageId={GARDEN_PAGE}
		title="Garden"
		bind:open={historyOpen}
		sample={history}
	/>
	<div class="wiki-demo">
		<SpacePages
			ws={SAMPLE_WS}
			owner={{ kind: 'project', id: SAMPLE_PROJECT }}
			kind="bible"
			{pageId}
			{template}
			heading="h3"
			go={(to) => {
				if (to.page !== undefined) pageId = to.page;
				if (to.template !== undefined) template = to.template;
			}}
		/>
	</div>
	<p class="note">
		With 200 px left over beside the page, a panel there switches between the list of pages and the
		page's contents, as below, and the page's edge drags to change its width. With the panel hidden,
		as here, the page takes all the room and has no edge to drag.
	</p>
	<div class="contents-demo">
		<div class="doc-body" bind:this={sampleDoc}>
			<h3>This year</h3>
			<h4>South fence</h4>
			<h3>Suppliers</h3>
		</div>
		<WikiContents root={sampleDoc} scroller={sampleDoc} barHeight={0} source={false} />
	</div>
	<div class="comments-demo">
		<PageComments
			ws={SAMPLE_WS}
			pageId={GARDEN_PAGE}
			projectId={SAMPLE_PROJECT}
			pins={samplePins}
		/>
	</div>
</section>

<style>
	.wiki-demo {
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
