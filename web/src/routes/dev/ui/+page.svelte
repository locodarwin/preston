<script lang="ts">
	import AppearanceControls from '#lib/components/AppearanceControls.svelte';
	import Button from '#lib/components/Button.svelte';
	import { announce, announcer } from '#lib/announce.svelte.js';
	import Checkbox from '#lib/components/Checkbox.svelte';
	import Contents from '#lib/components/contents/Contents.svelte';
	import DatePreferences from '#lib/components/DatePreferences.svelte';
	import Kbd from '#lib/components/Kbd.svelte';
	import BookCard from '#lib/components/library/BookCard.svelte';
	import ProjectTable from '#lib/components/library/ProjectTable.svelte';
	import ResumeCard from '#lib/components/library/ResumeCard.svelte';
	import StatusChip from '#lib/components/library/StatusChip.svelte';
	import SheetButton from '#lib/components/SheetButton.svelte';
	import SyncDot from '#lib/components/SyncDot.svelte';
	import TabBar from '#lib/components/TabBar.svelte';
	import TextInput from '#lib/components/TextInput.svelte';
	import Toast from '#lib/components/Toast.svelte';
	import HelpKeys from '#lib/components/help/Keys.svelte';
	import HelpLink from '#lib/components/help/HelpLink.svelte';
	import HelpTip from '#lib/components/help/Tip.svelte';
	import { STATUS_NAMES } from '#lib/book/names.js';
	import { wordsOf } from '#lib/book/words.js';
	import type { MenuSpec } from '#lib/contextMenu.svelte.js';
	import type { Preferences } from '#lib/preferences.svelte.js';
	import { engine } from '#lib/sync/engine.svelte.js';
	import { UPDATE_MESSAGES } from '#lib/update.svelte.js';
	import { SAMPLE_PROJECT, SAMPLE_WS, sampleRows } from './sample';

	const sizes = ['3xl', '2xl', 'xl', 'lg', 'md', 'sm', 'xs'];
	const statuses = Object.keys(STATUS_NAMES) as (keyof typeof STATUS_NAMES)[];
	let demoChecked = $state(true);
	let demoText = $state('');
	let demoOpen = $state<string | null>('sc-frost0');
	let demoDates = $state<Pick<Preferences, 'dateFormat' | 'clock'>>({
		dateFormat: 'auto',
		clock: 'auto'
	});

	// The sample library the parts below work on.
	const sample = engine.sample(SAMPLE_WS, sampleRows());
	$effect(() => () => engine.dropSample(SAMPLE_WS));
	const books = $derived(sample.projects());
	const wordsIn = (id: string) => wordsOf(sample.sections(id));
	const earlier = new Date(Date.now() - 3 * 3600_000).toISOString();

	const sheetMenu = (): MenuSpec => ({
		name: 'The Walled Garden',
		kind: 'project actions',
		items: [
			{ id: 'details', label: 'Details' },
			{ id: 'archive', label: 'Archive' },
			'separator',
			{ id: 'delete', label: 'Delete', danger: true }
		]
	});
</script>

<svelte:head><title>Style guide · Preston</title></svelte:head>

<div class="guide">
	<header class="controls">
		<h1>Style guide</h1>
		<AppearanceControls preview />
	</header>

	<section>
		<h2>Color</h2>
		<!-- Every color token, from the registry (ColorDemo.svelte, loaded apart). -->
		{#await import('./ColorDemo.svelte') then { default: ColorDemo }}
			<ColorDemo />
		{/await}
	</section>

	<section>
		<h2>Type</h2>
		<div class="type">
			{#each sizes as size (size)}
				<p style:font-size={`var(--text-${size})`}>
					<span class="token">{size}</span> The tide had left its line of weed along the wall.
				</p>
			{/each}
			<h3 class="heading-sample">Headings use the theme's heading face</h3>
			<p class="tabular">Tabular numbers: 112,480 · 09:41 · Nov 28</p>
			<p class="book">A book is set in Source Serif 4.</p>
			<p><code>code uses JetBrains Mono: const words = count(text)</code></p>
		</div>
	</section>

	<section>
		<h2>Controls</h2>
		<div class="wrap">
			<Button variant="primary">New writing project</Button>
			<Button>Secondary</Button>
			<Button variant="ghost">Ghost</Button>
			<Button variant="danger">Delete</Button>
			<Button variant="primary" size="sm">Small</Button>
			<Button disabled>Disabled</Button>
		</div>
		<div class="wrap">
			<div class="field">
				<TextInput label="Title" placeholder="Working title" bind:value={demoText} />
			</div>
			<Checkbox label="Include in exports" bind:checked={demoChecked} />
			<Checkbox label="Always on" checked disabled title="This one cannot be turned off." />
			<span class="wrap"><Kbd binding="Mod+k" /> <Kbd binding="n" /></span>
		</div>
	</section>

	<section>
		<h2>Library</h2>
		<p class="note">
			The library home: where writing left off, projects as covers and as a list, and their
			statuses.
		</p>
		<div class="wrap">
			{#each statuses as status (status)}<StatusChip {status} />{/each}
		</div>
		<ResumeCard
			project={books[0]!}
			section={sample.section('sc-frost0')!}
			chapter="1. The gate"
			editedAt={earlier}
		/>
		<div class="covers">
			{#each books as p (p.id)}
				<BookCard ws={SAMPLE_WS} project={p} words={wordsIn(p.id)} inSeries />
			{/each}
			<BookCard ws={SAMPLE_WS} project={books[0]!} words={wordsIn(SAMPLE_PROJECT)} />
		</div>
		<ProjectTable
			ws={SAMPLE_WS}
			projects={books}
			label="Sample projects"
			{wordsIn}
			editedAt={() => earlier}
		/>
	</section>

	<section>
		<h2>Contents</h2>
		<p class="note">
			A project's parts, chapters and scenes. Arrows walk it, a drag or the move keys rearrange it,
			and each row has a right-click menu.
		</p>
		<div class="contents-demo">
			<Contents
				ws={SAMPLE_WS}
				projectId={SAMPLE_PROJECT}
				current={demoOpen}
				onopen={(id) => (demoOpen = id)}
			/>
		</div>
	</section>

	<section>
		<h2>Navigation</h2>
		<p class="note">The sidebar's links, open and folded, and a phone's tab bar.</p>
		{#await import('./SidebarDemo.svelte') then { default: SidebarDemo }}
			<SidebarDemo />
		{/await}
		<div class="phone-demo"><TabBar inline /></div>
		<h3>SheetButton</h3>
		<p class="note">A phone's header menu, which opens as a sheet and closes when pressed again.</p>
		<div class="sheet-buttons">
			<SheetButton
				class="sheet-demo"
				label="More for The Walled Garden"
				title="More"
				menu={sheetMenu}><span aria-hidden="true">⋯</span></SheetButton
			>
		</div>
	</section>

	<section>
		<h2>Preferences</h2>
		<p class="note">How dates and times read. Here they change only this sample.</p>
		<div class="field-wide">
			<DatePreferences
				value={demoDates}
				onchange={(change) => (demoDates = { ...demoDates, ...change })}
			/>
		</div>
	</section>

	<section>
		<h2>Notifications</h2>
		<p class="note">
			The bell sits in the sidebar (a row) and on the phone's top bar (an icon); it opens the panel,
			shown here in the page.
		</p>
		{#await import('./NotificationsDemo.svelte') then { default: NotificationsDemo }}
			<NotificationsDemo />
		{/await}
	</section>

	<section>
		<h2>Comments</h2>
		<p class="note">
			Type @ in a comment to pick a person, and /page or /section to refer to one. Comments are
			Markdown; their checklist boxes tick for the comment's author.
		</p>
		{#await import('./MentionsDemo.svelte') then { default: MentionsDemo }}
			<MentionsDemo />
		{/await}
	</section>

	{#await import('./WikiDemo.svelte') then { default: WikiDemo }}
		<WikiDemo />
	{/await}
	{#await import('./FilesDemo.svelte') then { default: FilesDemo }}
		<FilesDemo />
	{/await}
	{#await import('./FormattingDemo.svelte') then { default: FormattingDemo }}
		<FormattingDemo />
	{/await}
	{#await import('./DiagramsDemo.svelte') then { default: DiagramsDemo }}
		<DiagramsDemo />
	{/await}
	{#await import('./ToolbarDemo.svelte') then { default: ToolbarDemo }}
		<ToolbarDemo />
	{/await}
	{#await import('./DrawingsDemo.svelte') then { default: DrawingsDemo }}
		<DrawingsDemo />
	{/await}
	{#await import('./MenusDemo.svelte') then { default: MenusDemo }}
		<MenusDemo />
	{/await}
	{#await import('./SecondStepDemo.svelte') then { default: SecondStepDemo }}
		<SecondStepDemo />
	{/await}

	<section>
		<h2>Feedback</h2>
		<div class="wrap">
			<SyncDot state="synced" />
			<SyncDot state="syncing" />
			<SyncDot state="offline" pending={4} />
			<SyncDot state="offline" pending={4} compact />
			<SyncDot state="paused" pending={3} />
			<SyncDot state="paused" pending={3} compact />
			<SyncDot state="waiting" pending={2} />
			<SyncDot state="waiting" pending={2} compact />
		</div>
		<div class="wrap"><Toast message="Moved The gate to the trash" onundo={() => {}} /></div>
		<div class="wrap"><Toast message="Could not reach the server." tone="error" /></div>
		<h3>Updates</h3>
		<p class="note">
			Stays until acted on. A new build can be put off; once the server asks for a newer app, sync
			waits with every edit kept, and only Reload is offered.
		</p>
		<div class="wrap">
			<Toast
				message={UPDATE_MESSAGES.deployed}
				action={{ label: 'Reload', run: () => {} }}
				ondismiss={() => {}}
			/>
		</div>
		<div class="wrap">
			<Toast message={UPDATE_MESSAGES.required} action={{ label: 'Reload', run: () => {} }} />
		</div>
		<h3>Announcements</h3>
		<p class="note">
			Moves and the connection are said aloud through one polite live region, out of sight. The last
			one said:
			<span class="said">{announcer.message || 'nothing yet'}</span>
		</p>
		<div class="wrap">
			<Button onclick={() => announce('Moved The gate to 1 of 2 in Spring')}>Announce a move</Button
			>
		</div>
	</section>

	<section>
		<h2>Keyboard shortcuts</h2>
		<p class="note">
			Keys come from the command registry (keys/commands.ts) with the person's changes on top, so
			every key shown follows what they chose. A binding shows as on a Mac or not; a sequence is two
			keys in turn.
		</p>
		<div class="wrap">
			<Kbd binding="Mod+k" apple={false} />
			<Kbd binding="Mod+k" apple />
			<Kbd binding="Alt+Shift+ArrowUp" apple={false} />
			<Kbd binding="Alt+Shift+ArrowUp" apple />
			<Kbd binding="g l" />
			<Kbd command="project.new" />
		</div>
		<div class="wrap">
			<!-- Loaded apart, for the script budget, as Settings, Keyboard loads it. -->
			{#await import('#lib/components/keys/KeyRecorder.svelte') then { default: KeyRecorder }}
				<KeyRecorder
					name="New writing project"
					anywhere
					focus={false}
					onrecord={() => {}}
					oncancel={() => {}}
				/>
			{/await}
		</div>
		{#await import('#lib/components/keys/ShortcutTable.svelte') then { default: ShortcutTable }}
			<ShortcutTable scopes={['anywhere', 'section']} />
		{/await}
	</section>

	<section>
		<h2>Help</h2>
		<p class="note">
			Help topics show keys through Keys, which follows the person's keys and says when one is off
			or missing; and HelpLink sits beside a control that needs explaining.
		</p>
		<div class="wrap"><HelpLink topic="writing">How writing works</HelpLink></div>
		<HelpTip>Something worth remembering, set apart from the text.</HelpTip>
		<div class="wrap">
			<span class="pair">New writing project: <HelpKeys id="project.new" /></span>
			<span class="pair">Open the trash: <HelpKeys id="go.trash" /></span>
		</div>
	</section>

	<section>
		<h2>API reference</h2>
		<p class="note">
			The parts of the API reference at /api/docs. SchemaView shows a schema: each field with its
			type, whether it is required or read-only, its limits and default, and the objects it holds
			one level down. OperationList is the page's list of endpoints by tag, folded on a phone;
			Operation is one endpoint, its details drawn once opened; TryIt sends its request as the
			person signed in.
		</p>
		{#await import('./ApiDocsDemo.svelte') then { default: ApiDocsDemo }}
			<ApiDocsDemo />
		{/await}
	</section>

	<section>
		<h2>People</h2>
		<p class="note">
			A person's picture where Preston has one, else their initials on a color of their own. Lee's
			picture is not there, so Lee keeps the initials. Settings, Profile takes a picture from a
			file, a drop or a paste, and crops it to a circle; here nothing is sent.
		</p>
		{#await import('./PeopleDemo.svelte') then { default: PeopleDemo }}
			<PeopleDemo />
		{/await}
	</section>

	<section>
		<h2>Themes</h2>
		<p class="note">
			A theme of one's own: the picker, each state of a token in the editor (from its base with its
			contrast, changed and failing with Fix, worked out from the accent, the same as another, a
			font and a shadow), the swatch card, the notices of a library theme, and the preview of a
			theme kept on this page only.
		</p>
		{#await import('./ThemesDemo.svelte') then { default: ThemesDemo }}
			<ThemesDemo />
		{/await}
	</section>

	{#await import('./PeekDemo.svelte') then { default: PeekDemo }}
		<PeekDemo />
	{/await}
</div>

<style>
	.guide {
		max-width: 960px;
		margin: 0 auto;
		padding: 0 var(--space-5) var(--space-7);
	}
	/* The theme cards (the built-ins and Omarchy's) make the controls
	   taller than a screen, so they scroll away with the page rather than
	   cover it. */
	.controls {
		display: grid;
		gap: var(--space-3);
		padding: var(--space-4) 0 calc(var(--space-4) - 1px);
		background: var(--surface-0);
		border-bottom: var(--border-width) solid var(--border);
	}
	h1 {
		font-size: var(--text-2xl);
	}
	section {
		display: grid;
		gap: var(--space-4);
		padding: var(--space-6) 0 calc(var(--space-6) - 1px);
		border-bottom: var(--border-width) solid var(--border);
	}
	h2 {
		font-size: var(--text-xl);
	}
	h3 {
		font-size: var(--text-md);
	}
	.wrap {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
		align-items: center;
	}
	.type {
		display: grid;
		gap: var(--space-2);
	}
	.token {
		display: inline-block;
		width: 3em;
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		color: var(--text-muted);
	}
	.heading-sample {
		font-family: var(--font-heading);
		font-size: var(--text-xl);
	}
	.field {
		width: 260px;
	}
	.pair {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
	.note {
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
	.said {
		font-weight: 600;
		color: var(--text-primary);
	}
	.field-wide {
		max-width: 420px;
	}
	.sheet-buttons {
		display: flex;
		gap: var(--space-2);
	}
	.sheet-buttons :global(.sheet-demo) {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 36px);
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-0);
		color: var(--text-primary);
		cursor: pointer;
	}
	.phone-demo {
		max-width: 412px;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		overflow: hidden;
	}
	.book {
		font-family: var(--font-manuscript);
		font-size: var(--text-lg);
	}
	.covers {
		display: grid;
		grid-template-columns: repeat(auto-fill, 160px);
		gap: var(--space-5);
	}
	.contents-demo {
		display: flex;
		width: 280px;
		max-width: 100%;
		height: 320px;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--sidebar-bg);
		overflow: hidden;
	}
</style>
