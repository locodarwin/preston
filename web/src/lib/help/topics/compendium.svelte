<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="where" tabindex="-1">Where they are</h2>
<p>
	Every writing project has a Compendium tab and a Notes tab beside Write. The compendium is for
	what is true in the story: its people, places, objects and events. Notes are for your work on it:
	plans, research and loose ends. Both are made of pages, and work the same way.
</p>
<p>
	A book in a series has two compendiums in that tab. The project compendium comes first, and shows
	in that book alone. The series compendium, below it, is one copy that every book of the series
	shares, and the series has it in a tab of its own too. Notes are the same: This book, then the
	Whole series.
</p>
<p>
	Guests see the project compendium and notes of the projects shared with them, but not those of a
	series, and they don't get the templates.
</p>

<h2 id="pages" tabindex="-1">Making and arranging pages</h2>
<p>
	Choose the plus above the list of pages. Give the page a title and choose Create page. It starts
	blank unless you pick a template, and goes where Under says. In a book that has a series, Add to
	says which compendium it goes in, and starts on the one you are looking at. A page made by typing
	<code>[[</code> in the manuscript goes in the series compendium. New page under this one, in a page's
	menu, makes one below it. The path above the title shows where a page is.
</p>
<p>
	Drag a page in the list to move it before, after or into another page<Keys
		id="wiki.move"
		lead=", or focus it and move it with "
		otherwise=""
	/>. Up and down move it among its siblings, right puts it under the page above it, and left takes
	it out a level. To put it in another compendium or in the notes, choose Move to in its menu. What
	is under a page moves with it.
</p>
<p>
	Right-click a page in the list for its menu: Open, Open in a new tab, New page under it, Rename,
	Copy link, History, Move to, Lock page and Delete.
</p>
<p>
	The list folds away when you want the room<Keys
		id="wiki.tree"
		lead=", with its button or "
		otherwise=", with its button"
	/>, and comes back the same way. On a phone the tab opens on the list, and Show pages goes back to
	it from a page.
</p>

<h2 id="templates" tabindex="-1">Templates</h2>
<p>
	A template gives a new page fields to fill in and headings to write under. The library starts with
	ones for characters, places, objects, events and more. Use them, change them or do without: a page
	made from a template is an ordinary page, and you can rename, move or remove anything on it.
</p>
<p>
	Choose Templates, under the list in a compendium, to change one, add your own, or delete the ones
	you don't want. Every project in the library uses the same templates.
</p>
<p>
	Changing a template never changes the pages made from it. When you add a field to one, Preston
	asks whether to add it, empty, to the pages that use the template already. To have a page use
	another template, choose Template in its menu. What you filled in stays.
</p>

<h2 id="details" tabindex="-1">Fields, other names and a picture</h2>
<p>
	Add a field, in a page's menu, puts one on that page alone. It can hold short or longer text, a
	number, a date in the story, a link to another page or a picture. A date can be written any way
	you like, such as "the autumn before the war". The More button beside a field renames, moves or
	removes it.
</p>
<p>
	Add another name keeps what else someone or something is called, such as a nickname or a title.
	Search and links find the page by those too.
</p>
<p>Add a picture shows one at the top of the page.</p>

<h2 id="sharing" tabindex="-1">One compendium for several books</h2>
<p>
	To use a compendium in another book or series, choose Books that use this compendium in the menu
	above its list, and add the book. There is one copy: a change made in one book shows in all of
	them. Remove stops a book from using it and deletes nothing.
</p>
<p>
	When a book with pages of its own is in a series, Move into the series compendium, in the menu
	beside Project compendium, puts them all there, with their links, comments and history. It can't
	be undone in one step. New pages can still go in either. To move a single page, choose Move to in
	its menu.
</p>
<p>
	Move to the trash, in the same menu, deletes the whole compendium for every book that uses it. See
	<HelpLink topic="trash">The trash</HelpLink>.
</p>

<h2 id="writing" tabindex="-1">Writing</h2>
<p>
	Pages are saved as Markdown. Use the toolbar at the top of the page, select text for the
	formatting bar, or type <code>/</code> at the start of a line for lists, checklists, tables, boxes
	and images. <HelpLink topic="writing">Writing in pages</HelpLink> has the details.
</p>
<p>
	On a phone, the bar above the page is one row: Show pages, the page's path, which you can swipe
	sideways to see the pages above it, Comments and More. Markdown and the lock are in More, as Edit
	as Markdown and Lock page. Tap the page to write in it: it takes the whole screen, with the
	formatting row above the keyboard, until you tap Done.
</p>
<p>
	Several people can write in a page at once, and everything each of them types stays. Their
	pictures show above the page while they have it open, and their cursors show in it as they type.
</p>

<p>
	Beside the panel on its right, a page can be made wider or narrower: drag the grip in its bottom
	right corner, or anywhere along its right edge, as far as leaves the panel its room. The edge of
	the list of pages drags too. You can also focus an edge and use the arrow keys. Double-click the
	page's grip, or press Enter on it, to go back to where it started. Each device remembers its own
	widths.
</p>
<p>
	When there is room to the right of the page, a panel there shows the page's contents, its
	headings, so you can jump to one. Choose Pages at the top of the panel to see the list of pages
	instead, or Comments for the page's comments. The button beside them hides the panel, and the page
	then takes all the room there is, with no edge to drag. The same button at the top right of the
	page brings the panel back.
</p>

<h2 id="comments" tabindex="-1">Comments on a page</h2>
<p>
	Select some words in a page and choose Comment in the formatting bar<Keys
		id="doc.comment"
		lead=", or press "
	/>. Write it in the box that opens and choose Comment. It goes in the Comments tab beside the
	page, and the words are highlighted. Selecting a highlight, or moving the cursor into one, picks
	its thread. Anyone who can read the page can comment.
</p>
<p>
	To comment on the page as a whole, choose Comment on the page at the top of the Comments tab or in
	the page's menu<Keys id="doc.comment" lead=", or press " trail=" with no words selected" />. Those
	threads come first in the tab, with no words highlighted.
</p>
<p>
	Comments take Markdown: bold, italic, lists, checklists, quotes, code blocks, mentions, and
	/section and /page to refer to a section or page. You can tick the boxes in a comment you wrote.
	Pictures pasted or dropped in go on the page's files and show in the comment.
</p>
<p>
	Edit and Delete under a comment of yours change or remove it. The library's owners and admins can
	delete other people's comments too.
</p>
<p>
	The comments button above the page opens the tab. When there is no room beside the page it opens
	over the page's edge, and on a phone as a sheet.
</p>
<p>
	A highlight follows its words as people edit around them. If the words are deleted, the thread
	stays and shows what it was on. Highlights are never part of the page's text, so they stay out of
	its Markdown and its history.
</p>
<p>
	Resolve a thread when it is settled: its highlight goes and it moves to Resolved, where anyone can
	reopen it. People you mention are told, and so is everyone already in the thread.
</p>

<h2 id="locking" tabindex="-1">Locking a page</h2>
<p>
	Lock a page when it is finished and should stay as it is. The lock button, right after Markdown
	above the page, locks it and unlocks it again. Lock page and Unlock page are also in the page's
	menu, and in the menu you get by right-clicking a page in the tree. On a phone they are in More.
</p>
<p>
	While a page is locked, nobody can change its title, text, fields, picture, font or drawings, move
	it, delete it, or comment on it. It shows as it is, with a line under its title saying who locked
	it and when, and a lock beside it in the tree. You can still read its comments, whose words stay
	highlighted in the page, open its history and add a subpage under it.
</p>
<p>
	A page with a locked page anywhere under it cannot be moved or deleted either, since that would
	take the locked page along. In the tree's menu, Rename and Delete stay listed and say why they
	can't be done, and dragging or moving the page with the keys says why too.
</p>
<p>
	A lock guards against accidents; it is not a permission. Anyone who can change the page can lock
	or unlock it, guests included in the projects shared with them. Locking and unlocking show in the
	page's history, with who did it and when.
</p>
<p>
	If you changed a page while offline and someone locked it meanwhile, your changes are taken back
	when they reach the server. A message says so, and Copy my changes copies what you had written, as
	Markdown, so nothing is lost.
</p>
<p>
	Deleting a project puts its pages in the trash, locked pages too, and so does deleting a whole
	compendium. Restoring it brings them back, still locked.
</p>

<h2 id="history" tabindex="-1">History</h2>
<p>
	History, in a page's menu, lists a version of the page for each time someone wrote in it: the same
	person's writing counts as one version until they stop for five minutes. Each version shows who
	wrote it and when, with the words it added underlined and those it removed struck through.
</p>
<p>Locking and unlocking the page are listed among the versions too, with who did it and when.</p>
<p>
	Restore this version puts a page back as it was then. The page as it was before stays in the
	history too, so a restore can be undone, or restored over in turn. History needs a connection.
</p>
<p>
	A page keeps its newest 500 versions. On a very long page it keeps fewer, the oldest going first.
	Locking and unlocking are kept apart, their newest 100, so they never push out a version.
</p>

<h2 id="deleting" tabindex="-1">Deleting pages</h2>
<p>
	Delete is in the page's menu. A deleted page takes its subpages with it, and a message offers
	Undo. Deleted pages wait in the trash for 30 days, where Restore brings a page back with its
	subpages.
</p>

<h2 id="finding" tabindex="-1">Finding and linking</h2>
<p>
	Once there are more than a few pages, a field above the list finds them by title, by other name
	and by what they say. Search finds the pages of every project in the library<Keys
		id="palette"
		lead=": press "
	/>.
</p>
<p>
	Type <code>[[</code> in a page to link to another page or to a section of the book. See
	<HelpLink topic="writing" section="links">Links to pages and sections</HelpLink>. Copy link, in a
	page's menu, gives an address that opens the page for anyone who can see it, and still does after
	the page moves.
</p>
<Tip>Pages work offline, and what you write is sent when you are connected again.</Tip>
