<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="making" tabindex="-1">Making a note</h2>
<p>
	Choose the plus above the list of notes in a subnotebook, give the note a title and choose Create.
	It starts blank unless you pick a template, and goes where Under says. New note under this one, in
	a note's menu, makes one below it. The path above the title shows where a note is.
</p>
<p>
	To write something down without deciding where it goes, use
	<HelpLink topic="unfiled" section="quick">Quick note</HelpLink>.
</p>

<h2 id="arranging" tabindex="-1">Arranging and moving notes</h2>
<p>
	Drag a note in the list to move it before, after or into another note. From the keyboard, focus a
	note in the list<Keys id="note.move-up" lead=": " trail=" moves it up" /><Keys
		id="note.move-down"
		lead=", "
		trail=" moves it down"
	/><Keys id="note.move-in" lead=", " trail=" puts it under the note above it" /><Keys
		id="note.move-out"
		lead=", and "
		trail=" takes it out a level"
	/>. What is under a note moves with it.
</p>
<p>
	To put a note in another subnotebook, or in your Unfiled, choose Move to in its menu<Keys
		id="note.move"
		lead=", or press "
		trail=" with it focused in the list"
	/>. Its history, comments, files and links go with it. Everyone who can see the new place can then
	see the note, and what it said before in its history.
</p>
<p>
	With a mouse you can also drag a note from the list onto a subnotebook, or onto Unfiled, in the
	left pane. The place it will land is outlined, and places that don't take it are dimmed. Escape
	lets go of it.
</p>
<p>
	Right-click a note in the list for its menu: open it, add a note under it, rename it, copy a link
	to it, see its history, select it, move it, lock it or delete it.
</p>
<p>
	The list folds away when you want the room<Keys
		id="note.tree"
		lead=", with its button or "
		otherwise=", with its button"
	/>, and comes back the same way. On a phone a subnotebook opens on the list, and Show the list of
	notes goes back to it from a note.
</p>

<h2 id="sorting" tabindex="-1">Sorting and pinning</h2>
<p>
	Sort the notes, above the list, lists a subnotebook's notes by hand, by name, by when they were
	last changed or by when they were made. It is the same for everyone in the subnotebook. By hand is
	the order you dragged them into: it is kept while another is chosen, and comes back when you
	choose By hand again. Unfiled always starts with the newest.
</p>
<p>
	Pin to the top, in a note's menu, keeps a note above the rest however they are sorted<Keys
		id="note.pin"
		lead=", and "
		trail=" does it with the note focused in the list"
	/>. A note under another one goes to the top of those beside it. Unpin lets it go.
</p>

<h2 id="recent" tabindex="-1">The notes you had open</h2>
<p>
	The command palette starts with the notes you opened last on this device<Keys
		id="palette"
		lead=": press "
		trail=" and choose one"
	/>.<Keys id="note.back" lead=" " trail=" goes back to the note you had open before" /><Keys
		id="note.forward"
		lead=", and "
		trail=" goes forward again"
	/>, wherever they are. The palette has both too.
</p>

<h2 id="icons" tabindex="-1">An icon for a note</h2>
<p>
	Icon, in a note's menu, gives a note an icon or an emoji of its own. It shows beside the note's
	name in lists and over its title. Choose the first one to have the usual icon again.
</p>

<h2 id="duplicating" tabindex="-1">Duplicating a note</h2>
<p>
	Duplicate, in a note's menu, makes a copy right after it: its text, tags, fields, pictures and
	drawings, and the notes under it. Links between the notes copied lead to the copies. Comments and
	history stay with the first one. It needs a connection.
</p>

<h2 id="archiving" tabindex="-1">Archiving a note</h2>
<p>
	Archive, in a note's menu, takes a note out of its list, with the notes under it, and deletes
	nothing. Search and links still find it, and it says at its top that it is archived. Take it out,
	there or under Archive in the left pane, puts it back where it was. To put a whole subnotebook
	away, see <HelpLink topic="subnotebooks" section="archiving">Archiving a subnotebook</HelpLink>.
</p>

<h2 id="merging" tabindex="-1">Merging and splitting notes</h2>
<p>
	To make one note of several, select them, right-click one of them (hold it on a phone) and choose
	Merge. The text of the others goes at the end of the one you choose, each under its title, with
	their pictures, fields, tags and comments. Links to them lead to that note from then on. The
	others go to the trash as they were, so nothing is lost.
</p>
<p>
	Split at its headings, in a note's menu, does the opposite: each main heading becomes a note under
	this one. What comes before the first heading stays, and the note's history keeps the whole text.
	Both need a connection.
</p>

<h2 id="several" tabindex="-1">Several notes at once</h2>
<p>
	Tick the boxes beside notes in the list to move them, or put them in the trash, together. In a
	subnotebook, a note's box shows when you point at it; Select notes, above the list, shows them
	all, and then choosing a note anywhere on its row selects it. In Unfiled the boxes are always
	there. Hold Shift and click to select every note from the last one to that one.
</p>
<p>
	The bar under the list says how many are selected. Move to lists the subnotebooks you can write
	in, and Unfiled: type to find one, or make a new one for them. Tags puts a tag on all of them, or
	takes one off: see <HelpLink topic="tags" section="several">Tags for several notes</HelpLink>.
	Select all takes every note in the list, those folded away too, and Clear or Escape lets go of
	them. One Undo brings back all that went. Dragging one of them to the left pane takes them all;
	dropped inside the list, only the one you drag moves.
</p>
<p>
	What is under a note goes with it, selected or not. Locked notes stay where they are, still
	selected, and a message says which.
</p>
<p>
	With the keyboard in the list<Keys id="note.pick" lead=", " trail=" selects a note" /><Keys
		id="note.pick-next"
		lead=", "
		trail=" goes on to the next one"
	/><Keys id="note.pick-all" lead=", " trail=" selects them all" /><Keys
		id="note.move"
		lead=", and "
		trail=" moves them"
	/>. On a phone, choose Select in a note's menu, or Select notes above the list.
</p>

<h2 id="tabs" tabindex="-1">Notes in tabs</h2>
<p>
	Settings, Preferences has a switch to open notes in tabs, for the device you are on. It is off
	until you turn it on. Each note you open then gets a tab over it, twelve at most. The x on a tab,
	or the middle mouse button, closes the tab and leaves the note<Keys
		id="tab.next"
		lead=". "
		trail=" goes to the next tab"
		otherwise=""
	/>. A phone's screen shows no tabs.
</p>

<h2 id="beside" tabindex="-1">Two notes side by side</h2>
<p>
	Choose Show another note beside from a note's More menu<Keys
		id="note.beside"
		lead=", or press "
		trail=""
		otherwise=""
	/>, then choose the note. You can write in both. A link in the note beside opens there, and Open
	shows that note by itself. The same note can be on both sides, to see two parts of it at once.
	Undo takes back what you did on the side you are writing in.
</p>
<p>
	The note beside takes the place of the contents panel, and needs a window with room for two. This
	device remembers it.
</p>

<h2 id="templates" tabindex="-1">Templates</h2>
<p>
	A template gives a new note fields to fill in, headings to write under and
	<HelpLink topic="tags" section="templates">tags</HelpLink>. A notebook starts with ones for a
	meeting, a person, a recipe, a trip and how to do something. Use them, change them or do without:
	a note made from a template is an ordinary note, and you can rename, move or remove anything in
	it.
</p>
<p>
	Choose Templates, under the list of notes, to change one, add your own, or delete the ones you
	don't want. Every subnotebook in the notebook uses the same templates.
</p>
<p>
	Changing a template never changes the notes made from it. When you add a field to one, Preston
	asks whether to add it, empty, to the notes that use the template already. To have a note use
	another template, choose Template in its menu. What you filled in stays, and so do the note's
	tags: it only gets those of the template it doesn't have.
</p>

<h2 id="details" tabindex="-1">Fields, other names and a picture</h2>
<p>
	Add a field, in a note's menu, puts one in that note alone. It can hold short or longer text, a
	number, a date, a link to another note or a picture. A date can be written any way you like, such
	as "early spring". The More button beside a field renames, moves or removes it.
</p>
<p>
	Add another name keeps what else someone or something is called. Search and links find the note by
	those too.
</p>
<p>Add a picture shows one at the top of the note.</p>

<h2 id="writing" tabindex="-1">Writing</h2>
<p>
	Notes are saved as Markdown, as you type. Use the toolbar at the top of the note, select text for
	the formatting bar, or type <code>/</code> at the start of a line for lists, checklists, tables,
	boxes and images. <HelpLink topic="writing">Writing in notes</HelpLink> has the details.
</p>
<p>
	On a phone, the bar above the note is one row: Show the list of notes, the note's path, which you
	can swipe sideways to see the notes above it, Comments and More. Markdown and the lock are in
	More, as Edit as Markdown and Lock note. Tap the note to write in it: it takes the whole screen,
	with the formatting row above the keyboard, until you tap Done.
</p>
<p>
	Several people can write in a note at once, and everything each of them types stays. Their
	pictures show above the note while they have it open, and their cursors show in it as they type.
</p>
<p>
	Beside the panel on its right, a note can be made wider or narrower: drag the grip in its bottom
	right corner, or anywhere along its right edge, as far as leaves the panel its room. The edge of
	the list of notes drags too. You can also focus an edge and use the arrow keys. Double-click the
	note's grip, or press Enter on it, to go back to where it started. Each device remembers its own
	widths.
</p>
<p>
	When there is room to the right of the note, a panel there shows the note's contents, its
	headings, so you can jump to one. Choose Notes at the top of the panel to see the list of notes
	instead, or Comments for the note's comments. The button beside them hides the panel, and the note
	then takes all the room there is. The same button at the top right of the note brings the panel
	back.
</p>

<h2 id="comments" tabindex="-1">Comments on a note</h2>
<p>
	Select some words in a note and choose Comment in the formatting bar<Keys
		id="doc.comment"
		lead=", or press "
	/>. Write it in the box that opens and choose Comment. It goes in the Comments tab beside the
	note, and the words are highlighted. Selecting a highlight, or moving the cursor into one, picks
	its thread. Editors and commenters can comment; readers can't.
</p>
<p>
	To comment on the note as a whole, choose Comment on the note at the top of the Comments tab or in
	the note's menu<Keys id="doc.comment" lead=", or press " trail=" with no words selected" />. Those
	threads come first in the tab, with no words highlighted.
</p>
<p>
	A comment you have not posted yet stays in its box on this device, also when you go to another
	note or close Preston, until you post it or choose Cancel.
</p>
<p>
	Comments take Markdown: bold, italic, lists, checklists, quotes, code blocks, mentions, and
	<code>/note</code> to refer to a note. You can tick the boxes in a comment you wrote. Pictures pasted
	or dropped in go in the note's files and show in the comment.
</p>
<p>
	Edit and Delete under a comment of yours change or remove it. The subnotebook's owners and admins
	can delete other people's comments too.
</p>
<p>
	The comments button above the note opens the tab. When there is no room beside the note it opens
	over the note's edge, and on a phone as a sheet.
</p>
<p>
	A highlight follows its words as people edit around them. If the words are deleted, the thread
	stays and shows what it was on. Highlights are never part of the note's text, so they stay out of
	its Markdown and its history.
</p>
<p>
	Resolve a thread when it is settled: its highlight goes and it moves to Resolved, where anyone can
	reopen it. People you mention are told, and so is everyone already in the thread.
</p>

<h2 id="locking" tabindex="-1">Locking a note</h2>
<p>
	Lock a note when it is finished and should stay as it is. The lock button, right after Markdown
	above the note, locks it and unlocks it again. Lock note and Unlock note are also in the note's
	menu, and in the menu you get by right-clicking a note in the list. On a phone they are in More.
</p>
<p>
	While a note is locked, nobody can change its title, text, fields, picture, font or drawings, move
	it, delete it, or comment on it. It shows as it is, with a line under its title saying who locked
	it and when, and a lock beside it in the list. You can still read its comments, whose words stay
	highlighted in the note, open its history and add a note under it.
</p>
<p>
	A note with a locked note anywhere under it cannot be moved or deleted either, since that would
	take the locked note along. In the list's menu, Rename and Delete stay listed and say why they
	can't be done, and dragging or moving the note with the keys says why too.
</p>
<p>
	A lock guards against accidents; it is not a permission. Anyone who can change the note can lock
	or unlock it. Locking and unlocking show in the note's history, with who did it and when.
</p>
<p>
	If you changed a note while offline and someone locked it meanwhile, your changes are taken back
	when they reach the server. A message says so, and Copy my changes copies what you had written, as
	Markdown, and what you wrote is in Recovered text too, so nothing is lost. If you were writing in
	it as it was locked, your cursor is back in its place once the note is unlocked, unless you went
	on to something else.
</p>
<p>
	Deleting a subnotebook puts its notes in the trash, locked notes too. Restoring it brings them
	back, still locked.
</p>

<h2 id="deleting" tabindex="-1">Deleting notes</h2>
<p>
	Move to the trash is in the note's menu. A deleted note takes the notes under it with it, and a
	message offers Undo. Deleted notes wait in the trash for 30 days, where Restore brings a note back
	with the ones under it.
</p>

<h2 id="finding" tabindex="-1">Finding and linking</h2>
<p>
	Once there are more than a few notes, a field above the list finds them by title, by other name
	and by what they say. <HelpLink topic="tags">Tags</HelpLink> gather notes from all over. <HelpLink
		topic="search">Search</HelpLink
	>
	finds them in every subnotebook, and in your Unfiled<Keys id="search" lead=": press " />.
</p>
<p>
	Type <code>[[</code> in a note to link to another note, or to a heading in one. See
	<HelpLink topic="writing" section="links">Links to notes</HelpLink>. Copy link, in a note's menu,
	gives an address that opens the note for anyone who can see it, and still does after the note
	moves.
</p>
<Tip>Notes work offline, and what you write is sent when you are connected again.</Tip>
