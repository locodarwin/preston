<script lang="ts">
	// The style guide's Files: the Garden subnotebook's Files tab, on the sample
	// notebook (sample.ts), with a folder, files of several kinds and their
	// badges. Nothing is uploaded from here; the sample has no bytes to show.
	import FileBadge from '#lib/components/files/FileBadge.svelte';
	import Files from '#lib/components/files/Files.svelte';
	import ImageFiles from '#lib/components/doc/ImageFiles.svelte';
	import { SAMPLE_SUBNOTEBOOK, SAMPLE_WS } from './sample';

	let folder = $state<string | null>(null);
	const badges = [
		'Plan.pdf',
		'Roadmap.docx',
		'Budget.xlsx',
		'Overview.pptx',
		'logo.svg',
		'Notes.md',
		'people.csv',
		'compose.yaml',
		'song.mp3',
		'clip.mp4',
		'backup.tar.gz',
		'data.bin'
	];
</script>

<section>
	<h2>Files</h2>
	<p class="note">
		A subnotebook's Files tab, the same folder as Notebook Files, Subnotebooks and the subnotebook.
		Folders first, then files with their badge, what uses them, when they changed, who changed them
		and their size. Tick boxes for the bar; right-click for a menu; drop files anywhere to upload. A
		lock and a name say who has a file checked out (You for yourself), and its hover text since
		when; the menu offers Check out and download, or Check in.
	</p>
	<div class="files">
		<Files
			ws={SAMPLE_WS}
			subnotebookId={SAMPLE_SUBNOTEBOOK}
			{folder}
			file={null}
			heading="h3"
			go={(to) => {
				if (to.folder !== undefined) folder = to.folder;
			}}
		/>
	</div>
	<p class="note">
		Insert an image's Files: the subnotebook's and Notebook Files, folders and images only, with a
		search. Picking one copies it into the note; here it does nothing.
	</p>
	<div class="images">
		<ImageFiles ws={SAMPLE_WS} subnotebookId={SAMPLE_SUBNOTEBOOK} onpick={() => {}} />
	</div>
	<p class="note">Badges: a few letters of the extension, colored by the kind of file.</p>
	<div class="badges">
		{#each badges as name (name)}
			<span class="badge"><FileBadge {name} />{name}</span>
		{/each}
	</div>
</section>

<style>
	.files {
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
	}
	.images {
		max-width: 520px;
	}
	.badges {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
	}
	.badge {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
	}
</style>
