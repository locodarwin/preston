<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
</script>

<p>
	Everything in Preston is a note. Notes live in notebooks, and a notebook is divided into
	subnotebooks: one for the house, one for a trip, one for each class. A note that isn't in a
	subnotebook yet waits in <HelpLink topic="unfiled">Unfiled</HelpLink>.
</p>

<h2 id="making" tabindex="-1">Making a subnotebook</h2>
<p>
	Choose the plus beside Subnotebooks in the left pane, or New subnotebook in the command palette<Keys
		id="palette"
		lead=", which "
		trail=" opens"
	/>. Give it a name, and a color and an icon if you like.
</p>

<h2 id="notebook" tabindex="-1">The notebook page</h2>
<p>
	The notebook's page lists its subnotebooks, with how many notes each one holds<Keys
		id="go.notebook"
		lead=". "
		trail=" goes there"
	/>. The order is the same for everyone in the notebook. Move up and Move down, in a subnotebook's
	menu, change it.
</p>
<p>
	Everyone has a notebook called My Notebook, which is only theirs. To share notes with others, make
	a shared notebook from the menu at the top of the left pane. See
	<HelpLink topic="offline-and-sync" section="notebooks">Switching notebooks</HelpLink>.
</p>

<h2 id="favorites" tabindex="-1">Favorites</h2>
<p>
	Add to favorites, in the menu of a note or a subnotebook, keeps it in a short list at the top of
	the left pane, wherever it is in the notebook. On a phone the list is on the notebook's page. Your
	favorites are yours alone, and the same on each of your devices. Move up and Move down, in the
	menu of one, change the order, and Remove from favorites takes it off the list and changes nothing
	else.
</p>

<h2 id="inside" tabindex="-1">Notes and Files</h2>
<p>
	A subnotebook opens on its notes: the list on the left and the note you choose beside it. The
	Files tab holds its documents and pictures. See <HelpLink topic="notes">Notes</HelpLink> and
	<HelpLink topic="files">Files</HelpLink>.
</p>

<h2 id="table" tabindex="-1">Notes as a table</h2>
<p>
	The Table tab shows a subnotebook's notes as rows. When notes were made from a template, its
	fields are the columns. Choose a column's name to sort by it, and again to turn the order around.
	Type or choose under a name to show only the notes that match. The menu at the top changes to the
	notes of another template, or to all of them. How it is sorted is only on this device, and changes
	nothing in the notes.
</p>

<h2 id="details" tabindex="-1">Name, color, icon and language</h2>
<p>
	Right-click a subnotebook for its menu, or use the More button at its top. Edit details changes
	its name, color, icon and description, and the language its spelling is checked in. The icon can
	be one of those shown or any emoji: type or paste it under Another emoji.
</p>

<h2 id="sharing" tabindex="-1">Who can see a subnotebook</h2>
<p>
	In a shared notebook, members see every subnotebook and can write in it, except a private one,
	which only the people in it see. It says Private beside its name. Guests see only the subnotebooks
	you give them: choose Share with guests in the menu and check their names.
</p>
<p>
	What someone may do there depends on their role. An owner can do everything, an editor can write
	and change notes, a commenter can only comment, and a reader can only read.
</p>
<p>
	To invite someone to a notebook, open Settings, People, enter their email address and choose a
	role. It says there what they will see. They get the link by email. If this Preston sends no
	email, you get the link there instead, to give to them yourself: they make their account with it.
	My Notebook can't be shared, nor can a subnotebook in it.
</p>

<h2 id="archiving" tabindex="-1">Archiving a subnotebook</h2>
<p>
	Archive, in a subnotebook's menu, takes it out of the left pane and keeps everything in it. Find
	it under Archive<Keys id="go.archive" lead=", or press " />. You can still open it there, and Take
	out of the archive puts it back.
</p>
