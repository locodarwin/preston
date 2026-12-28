<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="formatting" tabindex="-1">Formatting</h2>
<p>
	Select some text and a small bar shows over it, with bold, italic, strikethrough, code, link and
	heading<Keys
		id="doc.toolbar"
		lead=". From the keyboard, "
		trail=" goes to the bar, the arrow keys move along it, and Escape goes back to the text"
		otherwise=""
	/>.
</p>
<p>
	The bar goes when nothing is selected any more, or when you press Escape, in the text or in the
	bar; its lists of fonts, sizes and colors go with it. Select something else and it comes back.
</p>
<p>
	The bar also changes the selected words' font and size, and highlights them in yellow, green,
	blue, pink, red, orange, purple or gray. Highlights are the same colors in every theme, like a
	highlighter pen, with dark words on them, so they read in a dark theme too.
</p>
<p>
	Font lists the fonts themes use, one to a line, each written in its own font, with the one in use
	ticked. The up and down arrows move through the list, Enter picks a font, and Escape goes back to
	Font.
</p>
<p>
	Markdown typed as you write works too: <code>**bold**</code>, <code>*italic*</code>,
	<code>#</code> and a space for a heading, <code>-</code> and a space for a list. The usual keys
	work as well: <Keys id="doc.bold" /> for bold, <Keys id="doc.italic" /> for italic,
	<Keys id="doc.strike" /> for strikethrough and <Keys id="doc.code" /> for code.
</p>
<p>
	Comments are written in the same editor with a smaller bar: no font, size or highlight. See
	<HelpLink topic="notes" section="comments">Comments on a note</HelpLink>.
</p>

<h2 id="toolbar" tabindex="-1">The toolbar in a note</h2>
<p>
	A note has a toolbar at the top, beside the note's path. It sets the line's style (text or a
	heading), makes words bold, italic, struck through, code or a link, and starts lists, checklists
	and quotes. It also puts in a table, a code block, a divider, an image or SVG file, a diagram or a
	drawing. Insert holds everything the <code>/</code> menu has.
</p>
<p>
	The toolbar works where the cursor is, and leaves the cursor in the text. A heading, list or box
	changes the line you are on; anything else goes on a line of its own, so the words around the
	cursor stay whole. Link asks for an address: with words selected they become the link, and
	without, the address goes in as one.
</p>
<p>
	When the bar is short of room, the note's path shortens first, and the notes between the top and
	this one go under "…". Then the toolbar puts its rarer buttons away: tables, images, diagrams and
	drawings are still in Insert, and lists and the other marks go under More formatting.
</p>
<p>
	<Keys
		id="doc.toolbar"
		lead="From the text, "
		trail=" goes to the toolbar when no words are selected, and to the bar over them when some are. The arrow keys move along it, and Escape goes back to the text."
		otherwise="The toolbar's buttons can be reached with the arrow keys once one has focus, and Escape goes back to the text."
	/>
</p>
<p>
	On a phone the toolbar sits above the keyboard while you write in a note; swipe it sideways for
	the rest, Undo included. To hide it, clear Show the formatting toolbar in the note's More menu.
	The choice follows you to every device.
</p>

<h2 id="blocks" tabindex="-1">Lists, tables and more</h2>
<p>
	Type <code>/</code> at the start of a line for a menu of what can go there: a heading, a bulleted
	or numbered list, a checklist, a table, two or three columns, a foldable section, a diagram, a
	drawing, a code block, math, another note, a quote, a note, tip or warning box, an image or a
	divider. Keep typing to narrow it, choose with the arrow keys and Enter, or press Escape to keep
	the
	<code>/</code> as it is.
</p>
<p>A checklist's boxes tick as you click them.</p>
<p>
	Type <code>:</code> and the first letters of a word for an emoji, as in <code>:sm</code> for a
	smile. Choose with the arrow keys and Enter, or type the whole name and another <code>:</code>.
</p>
<p>
	In a table, Tab goes to the next cell, and from the last cell makes a new row. Select words in a
	table and the bar also adds rows and columns and deletes them, or the whole table<Keys
		id="doc.toolbar"
		lead="; with the cursor in a table, "
		trail=" brings the bar too"
		otherwise=""
	/>. Code blocks are highlighted in the language named after the opening backticks, such as
	<code>```python</code>.
</p>
<p>
	The bar also sorts a table by the column the cursor is in, from the first or from the last, and
	adds the column up. Numbers sort by their size, also with a currency or a unit, and empty cells go
	last. The sum goes into a last row named Total, which stays last when you sort. It doesn't follow
	the numbers by itself: add the column up again after a change. Undo takes back either in one step.
</p>

<h2 id="voice" tabindex="-1">Voice notes and audio files</h2>
<p>
	To record a voice note, choose Voice note in Insert or the <code>/</code> menu, or press the microphone
	in Quick note. The browser asks once whether Preston may use the microphone. A bar shows how long the
	recording is: Stop keeps it, Throw away doesn't. It can be 60 minutes long, and ends there by itself.
</p>
<p>
	What you say is kept on this device every two seconds, with no connection too, and goes to the
	server when it can. If the page closes while you record, what was recorded until then is in the
	note the next time you open Preston here. Leaving the note, or going to its Markdown, ends the
	recording and keeps it.
</p>
<p>
	A voice note is one of the note's files, and a player in its text: play it, go to a place in it,
	or press 1× to hear it faster. Drop an audio file on a note, or paste one, and it gets the same
	player. The arrow keys go into the link behind a player, where you can change its name. If your
	Preston can, the player also has
	<HelpLink topic="voice-to-text">Turn into text</HelpLink>.
</p>
<p>
	Browsers let a page record only at an address that starts with https, or on the computer Preston
	runs on, at localhost. At any other address, Voice note says so and nothing is recorded.
</p>

<h2 id="columns" tabindex="-1">Columns and foldable sections</h2>
<p>
	Columns put text, lists, images, boxes and tables side by side. Where there is no room, as on a
	phone, they show one under another. With the cursor in two columns, the bar makes one of them
	wider, or takes the columns out and keeps what was in them.
</p>
<p>
	A foldable section is a title with anything under it. The arrow beside the title opens and closes
	it for you alone: nobody else's note changes. Whoever writes it chooses how it starts, with Starts
	open in the bar over words selected in its title<Keys
		id="doc.toolbar"
		lead=" (or "
		trail=" with the cursor there)"
		otherwise=""
	/>. A link to a heading inside one, or a comment in it, opens it.
</p>

<h2 id="folding" tabindex="-1">Folding under a heading</h2>
<p>
	Point at a heading and an arrow shows beside it. It folds away everything under that heading, down
	to the next one of its size or larger, and shows it again. On a phone the arrow is always there,
	at the end of the line<Keys
		id="doc.fold"
		lead=". From the keyboard, "
		trail=" folds what the cursor is in"
		otherwise=""
	/>.
</p>
<p>
	What you fold is folded for you alone, on this device, and is still folded when you come back. The
	note itself doesn't change. A match you find, a comment you open or a link you follow shows what
	it is in again. Headings in columns, boxes and foldable sections don't fold.
</p>

<h2 id="find" tabindex="-1">Find and replace</h2>
<p>
	Choose Find and replace in the note's More menu<Keys
		id="doc.find"
		lead=", or press "
		otherwise=""
	/>. Every match is marked in the text. Enter goes to the next one and Shift+Enter to the one
	before. Aa finds only the same capitals, and <u>ab</u> only whole words. Straight quotes find curly
	ones too.
</p>
<p>
	Replace changes the match you are at and goes to the next. Replace all changes all of them, and
	one Undo brings them all back. Words keep their bold, links and other formatting. In a note you
	can't change, it only finds. While a note shows as Markdown, your browser's own find looks in it.
</p>

<h2 id="replace" tabindex="-1">Find and replace in many notes</h2>
<p>
	Choose Many notes in the find bar, or Find and replace in many notes from the command palette.
	Every place shows as it is and as it would be. Clear the box of a place, or of a whole note, to
	leave it as it is, then press Replace.
</p>
<p>
	It changes the notes' text, and not their titles or fields. Undo in the message brings all of it
	back, and each note's history keeps the text it had before. Locked notes, and notes you can only
	read, stay as they are, and so does a note that somebody changed while you were looking.
</p>

<h2 id="views" tabindex="-1">Reading view, focus mode and word count</h2>
<p>
	The note's More menu has three ways to look at a note. They are for you alone, on this device.
</p>
<p>
	Reading view shows a note with nothing to change by accident: no typing, no boxes to tick. Edit,
	under the title, leaves it<Keys
		id="doc.read"
		lead=", and "
		trail=" goes in and out"
		otherwise=""
	/>. Each note remembers whether you left it so. To keep a note from being changed by anyone, lock
	it instead: see <HelpLink topic="notes" section="locking">Locking a note</HelpLink>.
</p>
<p>
	Focus mode fills the window with the note and nothing else<Keys
		id="doc.focus"
		lead=". "
		trail=" goes in and out"
		otherwise=""
	/>. Escape leaves it, and so does the button in the corner.
</p>
<p>
	Show the word count puts a line under the note with its words and its letters, and those you have
	selected. Letters are counted without spaces.
</p>

<h2 id="math" tabindex="-1">Math</h2>
<p>
	Type a formula in LaTeX between two dollar signs, as in <code>$x^2$</code>, and go on with a space
	or a period: it is math, drawn once the cursor leaves the paragraph. Undo right after that leaves
	what you typed. For a formula on a line of its own, choose Math from the <code>/</code> menu. Put the
	cursor in a formula, or click it, to change it.
</p>
<p>
	In Markdown a formula in a line is code between dollar signs, <code>$`x^2`$</code>, and one on its
	own is a code block in the language <code>math</code>. GitHub and GitLab draw both. A formula
	can't hold links, pictures or HTML.
</p>

<h2 id="diagrams" tabindex="-1">Diagrams</h2>
<p>
	Choose Diagram from the <code>/</code> menu, then a kind: a flowchart, sequence diagram, state
	diagram, class diagram, entity relationship diagram, org chart, architecture diagram, mind map,
	timeline, Gantt chart or pie chart. Each starts as a small example to change. Typing a kind's name
	after the <code>/</code> finds it too.
</p>
<p>
	A diagram is drawn from text in Mermaid's language, described at mermaid.js.org. While the cursor
	is in a diagram, its text shows under the drawing, or beside it in a wide note, and the drawing
	changes as you type. If the text has a mistake, the last drawing stays, dimmed, with the mistake
	and its line under the text. Escape leaves the text, and Edit on the diagram goes back to it.
</p>
<p>
	A line such as <code>accTitle: Request flow</code> names the diagram, for screen readers, full
	screen and downloads, and <code>accDescr:</code> describes it.
</p>
<p>
	The buttons on a diagram show it full screen, where you can zoom and move it, copy its text, or
	download it as an SVG or PNG picture. Its colors come from your theme.
</p>
<p>
	A diagram is kept as a code block in the language <code>mermaid</code>, which GitHub, Obsidian and
	Notion draw too. People can change one together, and a note's history shows what changed in its
	text. Diagrams are drawn on your device, so they work offline: the common kinds always, and the
	others once one has been drawn while connected.
</p>

<h2 id="drawings" tabindex="-1">Drawings</h2>
<p>
	Choose Drawing from the <code>/</code> menu to draw shapes, arrows and lines yourself. It opens
	full screen to draw in, and Done puts it back in the note.
	<HelpLink topic="drawings">Drawings</HelpLink> has the rest.
</p>

<h2 id="images" tabindex="-1">Images</h2>
<p>
	Choose Image from the <code>/</code> menu to open Insert an image. This note shows the images already
	in it to pick from, and Upload an image adds a new one. You can also drop image files from your computer
	on that window, several at once if you like, and they go in in the order you picked them. Images can
	be PNG, JPEG, GIF, WebP or SVG, up to 25 MB.
</p>
<p>
	However it goes in, an image arrives at its own size, at the left. Each image gets a line of its
	own after it, and the cursor waits at the start of that line, so what you type or paste next goes
	under the image. Words that were after the cursor move down to that line too.
</p>
<p>
	Paste a picture, such as a screenshot, or drop image files straight into the text, and they go in
	where the cursor is, or where you dropped them. A large one can take a moment. You can go on
	typing meanwhile, and so can others: it still goes in at that place, and the cursor stays where
	you put it. If you close the note first, the picture waits in Insert an image.
</p>
<p>
	This works without a connection too. The picture is kept on your device and sent by itself later,
	also when the note is closed. Until then, others see that it is on its way. If it can't be sent,
	Preston says why and keeps it: on this device, or in Recovered text.
</p>
<p>
	A few things do need a connection: an image from a link, the note's own picture, a picture field
	and a picture in a drawing.
</p>
<p>
	Preston never shows a picture straight from another site, since that would tell the site who reads
	the note and when. Put an address in From a link, paste an image's address, or write
	<code>![](https://...)</code> in the Markdown view, and Preston fetches the image once and keeps a copy
	in the note. If it can't, the address stays a link and Preston says why. A picture from another site
	that is already in the text shows as a link with its words.
</p>
<p>
	Click an image and the bar gives it a size, a place and a caption under it. Image size has a
	quarter, half, three quarters, the full width and As it is, and a Size field for any whole percent
	from 10 to 100: type it and choose Set. A new size leaves the image where it is, so one at the
	left stays at the left.
</p>
<p>
	Where it sits has On the left and On the right, with the text beside the image, and In the middle.
	Choose the one already chosen to take it off, and the image goes back to the left with the text
	above and below it. Changing the size, the place or the caption leaves the other two as they were.
</p>
<p>
	A selected image also has handles on its corners and its outer edge. Drag one to make the image
	any size, with a finger or a pen as well as a mouse: its height follows, and the size shows as you
	drag. It settles on a quarter, half, three quarters or the full width when you come within 2
	points of one. Undo puts back the size from before the drag<Keys
		id="doc.image-grow"
		lead=". From the keyboard, "
		trail=" makes the selected image 5 points bigger"
		otherwise=""
	/><Keys id="doc.image-shrink" lead=" and " trail=" 5 points smaller" otherwise="" />.
</p>
<p>
	A size is a share of the width the image sits in, a column or the note, so an image fits a phone
	too. On a narrow screen an image On the left or On the right goes in the middle, with the text
	under it. One with no place chosen stays at the left.
</p>
<p>
	In a comment, paste or drop a picture, or paste an image's address, and it goes in the note's
	files and into the comment. A comment's bar sizes an image too. A comment shows only pictures of
	its own note; any other stays as words.
</p>

<h2 id="pasting" tabindex="-1">Pasting from other apps</h2>
<p>
	Text copied from a web page, a chat or a Markdown preview keeps its headings, lists, checklists,
	tables, quotes, links, code and math. Boxes that were ticked stay ticked.
</p>
<p>
	Markdown pasted as plain text, with its # and - [ ] marks, is turned into the same. Press
	Ctrl+Shift+V (Shift+Command+V on a Mac) to paste the text exactly as it is, or undo once after
	pasting.
</p>
<p>
	Some pages leave their checkboxes out of what they let you copy. The checklist then arrives with
	every box empty.
</p>

<h2 id="web-links" tabindex="-1">Links to web pages</h2>
<p>
	Paste an address into your text and it becomes a link. Select some words first and they become the
	link.
</p>
<p>
	A link pasted on its own can show the title of its page instead of the address. This is off until
	you turn on Give a pasted link the title of its page in Settings, Preferences. Preston's server
	then opens the page to read its title, so that site sees a visit from the server. Nothing of your
	note is sent. Undo puts the address back.
</p>
<p>
	The address stays when the page has no title, wants a sign-in, takes longer than 8 seconds or is
	on your own network, and when you have no connection.
</p>

<h2 id="type" tabindex="-1">A note's font and size</h2>
<p>
	A note shows in your theme's font and size for notes, which the theme editor's Pages group sets.
	The same group colors headings, links, code, quotes and tables, in notes. To give one note a font
	and size for everyone who reads it, choose Font and size from the note's menu. Words picked out
	with the bar keep their own.
</p>

<h2 id="links" tabindex="-1">Links to notes</h2>
<p>
	Type <code>[[</code> anywhere in the text for a menu of notes to link to, narrowed as you type their
	name. Its last choice makes a new note with the name typed, under the note you are in, and links to
	it.
</p>
<p>
	Rest the pointer on a link to a note to see how that note starts. Click the link to open it. On a
	phone a tap opens it at once.
</p>
<p>
	To link to one paragraph of a note, put the cursor in it and choose Copy link to this paragraph
	from the note's More menu. The link still finds the paragraph after its words have changed or it
	has moved down. In your text, select some words and paste the link as theirs.
</p>
<p>
	A link to something in the trash says so. When a note is renamed, links that showed its old name
	show the new one. If someone can read the link but not what it leads to, the link keeps its old
	name.
</p>
<p>
	A note ends with what links to it, under Linked from. Below that, under Named without a link, are
	the places where other notes say its name, or one of its other names, and don't link to it. Press
	Link beside one to make it a link, or Link all for all of them. Nothing else in those notes
	changes, and Undo in the message takes it back. Locked notes, and notes you can only read, are
	left as they are. A name of one or two letters is not looked for.
</p>
<p>
	Many links take a moment. It says how far it is and goes on if you leave the note, and Stop leaves
	the rest as they are. If you close Preston before it is done, the ones linked by then stay linked.
</p>

<h2 id="shown" tabindex="-1">A note inside another note</h2>
<p>
	To show a whole note in the one you are writing, choose Another note from the <code>/</code> menu
	or type <code>![[</code>, then pick the note. It shows in a frame, always as it is now, and is
	only read there: its name opens it, to change it. The frame's buttons leave only the link, or take
	the note out.
</p>
<p>
	A note can't show itself, not through another note either. In Markdown it is a link with the title
	<code>Shown here</code>, alone in its paragraph, so other apps show a link.
</p>

<h2 id="markdown" tabindex="-1">Markdown</h2>
<Tip>Everything is kept as Markdown, which is what the API gets.</Tip>
<p>
	Markdown, above a note, shows the text as Markdown to read or edit; press it again to go back to
	the formatted text. Boxes are written the way GitHub writes them, starting with a line such as
	<code>&gt; [!NOTE]</code>.
</p>
<p>
	What Markdown has no way to say is written so that other Markdown apps still show the words. A
	foldable section is <code>&lt;details&gt;</code>, as the web writes one. Highlights, fonts and
	sizes are a little HTML around the words. Columns, a table with lists or other blocks in it, an
	image's size and place and the note's font are short notes such as
	<code>&lt;!-- preston:columns --&gt;</code>, which other apps leave out, so there the columns, or
	the table's cells, are one under another.
</p>
<p>Other HTML typed into the text stays as text: nothing anyone writes is shown as HTML.</p>
