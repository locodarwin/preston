<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
</script>

<p>
	A writing project is one piece of work: a novel, a story, an essay, a script. The library's first
	page shows all of them.
</p>

<h2 id="making" tabindex="-1">Making a project</h2>
<p>
	Choose New writing project<Keys id="project.new" lead=", or press " />. Give it a title and choose
	its type: novel, novella, short story, collection, memoir, nonfiction, essay, poetry, screenplay,
	stage play, comic script or other. You can also put it in a series and give the author's name as
	it should be printed.
</p>
<p>
	A novel, novella, memoir or nonfiction book starts with a chapter that has one scene in it. The
	other types start with one scene.
</p>
<p>
	To start from a book you have already written, see <HelpLink topic="importing"
		>Importing a book</HelpLink
	>.
</p>

<h2 id="library" tabindex="-1">The library page</h2>
<p>
	Resume writing, at the top, opens the section you last had open on this device. Below it are your
	series, then books that aren't in a series, then scripts and essays.
</p>
<p>
	The buttons at the top of the page switch between Covers and List. The list shows each project's
	type, status, words and when it was last changed. Your choice is kept on this device.
</p>

<h2 id="details" tabindex="-1">Details and status</h2>
<p>
	Right-click a project for its menu, or use the More button in the project. Edit details changes
	its title, subtitle, type, series, author, status, language, description and cover color. Status
	is in the menu too: idea, planning, drafting, revising, finished or published.
</p>
<p>
	The order of the projects is the same for everyone in the library. Move earlier and Move later in
	the menu change it.
</p>

<h2 id="sharing" tabindex="-1">Sharing a project</h2>
<p>
	In a shared library, members see every project. Guests see only the projects you give them: choose
	Share with guests in the project's menu and check their names. Guests don't see your series.
</p>
<p>
	To invite someone to the library, open Settings, People, enter their email address and choose a
	role. Your personal library is only for you.
</p>

<h2 id="archiving" tabindex="-1">Archiving a project</h2>
<p>
	Archive, in a project's menu, takes it out of the library and keeps everything in it. Find it
	under Archive in the sidebar<Keys id="go.archive" lead=", or press " />. You can still open it
	there, and Take out of the archive puts it back.
</p>
