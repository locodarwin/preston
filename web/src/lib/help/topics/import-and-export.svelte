<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
</script>

<p>
	An export is a copy of your notes in one file. Keep it, read it in another program, or import it
	into another notebook, in this Preston or any other.
</p>

<h2 id="exporting" tabindex="-1">Exporting</h2>
<p>
	Choose Export in the menu of a note or a subnotebook, or select several notes and choose it in the
	menu of one. A note brings the notes under it. For a whole notebook, use Import and export in
	Settings, under the notebook's General. This needs a connection.
</p>
<p>
	The export has everything you can see there, except what is in the trash. Your own Unfiled,
	favorites and saved searches come along with a whole notebook. Nobody else's do, and neither do
	subnotebooks you can't see. Earlier versions of notes and files are in it if you ask for them.
</p>

<h2 id="kinds" tabindex="-1">Web pages, PDF and Word</h2>
<p>
	Besides Markdown, an export can be web pages, a PDF or a Word document. For a PDF your browser's
	print window opens: choose Save as PDF there. These are for reading and sharing. They have the
	text, pictures, tags, fields and links, and leave out comments and earlier versions. Only the
	Markdown export can come back into Preston whole.
</p>

<h2 id="inside" tabindex="-1">What is in the Markdown export</h2>
<p>
	It is a .zip that opens without Preston. Each note is a Markdown file, the notes under it are in a
	folder of the same name, and its pictures, drawings and files are beside it. Tags, other names,
	dates and fields are at the top of each note. One more file, preston.json, holds what Markdown has
	no room for, such as comments, colors, the order of notes and the shapes of drawings.
</p>

<h2 id="importing" tabindex="-1">Importing</h2>
<p>
	Choose Import into it in a subnotebook's menu, or Import in Settings, under the notebook's
	General. Preston shows what it would make before it makes anything. Choose whether everything goes
	into one subnotebook or beside the notebook's own.
</p>
<p>
	Links between the notes lead to the new notes. Importing the same file twice makes two copies.
	Someone else's comments say who wrote them, and are yours. Undo, in the message that follows,
	takes the whole import back. What you wrote in those notes after it stays in the
	<HelpLink topic="trash">trash</HelpLink>. An import sets off none of your
	<HelpLink topic="rules">rules</HelpLink>.
</p>

<h2 id="from" tabindex="-1">From other apps</h2>
<p>
	Choose the files, a whole folder, or the .zip as the other app made it. Preston tells what they
	are by looking inside, and what can't come along before anything is made. Each folder becomes a
	note with the others under it. Files that no note shows go to Files. Nothing in an imported file
	runs, and pictures on other sites are links instead of being fetched.
</p>
<ul>
	<li>
		<strong>Obsidian</strong>, or any folder of Markdown: choose the vault's folder. Links, embedded
		pictures, tags, other names, properties and dates come along. A note shown inside another
		becomes a link to it.
	</li>
	<li>
		<strong>Evernote</strong>: export each notebook as an .enex file, and choose them all at once.
	</li>
	<li>
		<strong>Google Keep</strong>: get your notes from Google Takeout, and choose the .zip.
	</li>
	<li>
		<strong>Notion</strong>: export everything as Markdown and CSV. A database is a table.
	</li>
	<li>
		<strong>Joplin</strong>: export everything as a .jex file. Its Markdown folder works too,
		without its tags.
	</li>
	<li><strong>DokuWiki</strong>: choose its data folder, or a .zip with pages and media in it.</li>
	<li>
		<strong>Mila</strong>: choose the JSON export of a workspace. Only its wiki pages are imported,
		without their comments.
	</li>
	<li><strong>Daphne</strong>: choose the .daphne.zip of a book or a library.</li>
	<li>
		<strong>Word, HTML and text</strong>: choose the files. Save older Word files as .docx first.
	</li>
</ul>

<h2 id="updating" tabindex="-1">Updating notes that are there</h2>
<p>
	When the notes are there already, Update what is there brings them up to date instead of making
	new ones. Nothing that was changed later in Preston is overwritten. When a note was changed in
	both places and the two can't be put together, both are kept, one beside the other.
</p>
<p>
	You can also change the Markdown files of an export in another program, pack the folder again as a
	.zip, and import that. Keep preston.json in it.
</p>
