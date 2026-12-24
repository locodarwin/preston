<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
</script>

<h2 id="where" tabindex="-1">Notebook Files and each subnotebook's</h2>
<p>
	Files keeps documents, pictures and other files in folders. The notebook has its own, which Files
	in the left pane opens, and so does each subnotebook, in its Files tab. Under Notebook Files,
	Subnotebooks holds a folder for each one: a file put in one is in the other. Guests see the
	folders of the subnotebooks shared with them, and never the notebook's own.
</p>

<h2 id="uploading" tabindex="-1">Uploading</h2>
<p>
	Drop files or whole folders anywhere on a folder's page, or choose Upload for files or a folder
	from your computer. A folder keeps everything in it, folders and all. On a phone, Upload can also
	take a photo.
</p>
<p>
	Uploads go two at a time, in a list in the corner showing how far each has gone. Hide puts the
	list away until the next upload.
</p>
<p>
	When a file of the same name is already there, Preston asks: make it the new version of that file,
	keep both (the new one gets a number after its name), or skip it. Do this for the other files with
	taken names answers once for the rest of the upload.
</p>

<h2 id="folders" tabindex="-1">Folders, menus and deleting</h2>
<p>
	New folder makes a folder where you are. Each folder and file has a menu: right-click it<Keys
		id="menu.context"
		lead=", press "
		trail=" with it focused,"
		otherwise=","
	/> or hold a finger on it on a phone, where a file's More button opens it too. The folders on the left
	have the same menu as the list.
</p>
<p>
	A file's menu opens, downloads, copies a link to, attaches, renames, moves or deletes it, and
	Upload a new version replaces it from your computer. A folder's menu opens it, makes a folder
	inside it, uploads into it, renames, moves or deletes it. Right-click the empty space around the
	list for New folder and Upload where you are.
</p>
<p>
	Tick the boxes beside several files and folders to act on them together, from the bar above the
	list or the menu of any of them: download, move, attach, copy links or delete.
</p>
<p>
	On a phone, choose Select from More at the top, or from a file's menu, and tap the files and
	folders you want. The bar at the bottom then downloads, moves or deletes them, and its More
	attaches them or copies their links. Tap the cross at the top when you're done.
</p>
<p>
	Deleting a folder takes what it holds with it. Deleted folders and files wait in the trash for 30
	days, where Restore brings a folder back with everything it held. A file that a note uses asks
	first, since the note will show it as deleted.
</p>

<h2 id="moving" tabindex="-1">Moving files and folders</h2>
<p>
	Drag files and folders onto a folder, in the list, in the folders on the left, or in the path
	above the list. Drag one that is ticked to take all the ticked ones along. The folder they will go
	in is outlined, and a note beside the pointer says where, or why they can't go there. A closed
	folder on the left opens when you hold them over it. Escape stops the drag.
</p>
<p>
	Move to, in the menu or the bar, does the same from a list of folders, and works with the keyboard
	and on a phone. A folder takes everything in it along, and can't go inside itself. Each move has
	Undo.
</p>
<p>
	From Notebook Files, anything can go anywhere, into a subnotebook's folders too, and the people
	who see that subnotebook then see it. On a subnotebook's Files tab, moves stay within it: Move to
	lists only its folders. Guests move things among the subnotebooks shared with them.
</p>
<p>
	A name already taken where things go gets a number after it, as an upload's Keep both does. Notes
	that use a file keep it wherever it goes, and links to it still open it.
</p>

<h2 id="viewing" tabindex="-1">Opening a file</h2>
<p>
	A file opens in Preston, with its details, where it is used and its versions beside it. On a phone
	it fills the screen, and More at the top holds what the buttons do, with Versions and details for
	the rest. Preston shows PDFs and Word documents page by page, Excel workbooks sheet by sheet,
	pictures, Markdown, text and code with line numbers, and audio and video in the browser's own
	player. Other files show their details and Download. A picture has arrows to the previous and next
	picture in its folder, and two fingers zoom it on a phone.
</p>
<p>
	Word documents and Excel workbooks are for reading: change them in their own app, then upload a
	new version. On a phone a Word document starts as text at a size you can read, and Page view shows
	its pages. A workbook shows what each cell had when it was last saved, up to 2,000 rows and 200
	columns of a sheet, and says so when there is more. Nothing inside these files runs or loads
	anything from the internet, so pictures that are only linked to are left out. One that is very
	large, or has a password, isn't shown, and Download is there for it.
</p>

<h2 id="editing" tabindex="-1">Editing and versions</h2>
<p>
	Text and Markdown files can be changed in Preston: choose Edit, and Save as a new version when you
	are done. Markdown is edited the way a note is.
</p>
<p>
	Each upload of a taken name and each save makes a new version, which the file shows from then on.
	Older versions stay under Versions, where Open shows one and Delete removes it. Upload a new
	version there to replace a file from your computer.
</p>
<p>
	A file saved often has a long list: past ten versions it scrolls in place, and its heading says
	how many there are. To delete several at once, choose Select…, tick the old versions to go (or
	pick all but the newest five, or your own), and choose Delete. The current version always stays,
	the others keep their numbers, and Undo brings back all of them.
</p>
<p>
	While someone else has a file checked out, Edit and new versions wait until it's checked in. See
	Checking a file out, below.
</p>

<h2 id="checking-out" tabindex="-1">Checking a file out</h2>
<p>
	Check a file out while you change it, so nobody else's new version overwrites your work. Until you
	check it in, only you can add a version of it, delete it or delete its versions. Anyone can still
	open it, download it, rename it, move it and attach it.
</p>
<p>
	To change a file in another app, such as Word, choose Check out and download, in the file's menu
	or at the top of the file, and edit the copy you downloaded. When you're done, open the file in
	Files and choose Check in: upload the copy you edited, which becomes the new version and checks
	the file in, or check in without changes.
</p>
<p>
	A lock and a name beside a file, in Files and in the lists of files under notes, say who has it
	checked out; You means you. Hover over it to see since when. Open the file to read the same at its
	top.
</p>
<p>
	Nothing checks a file in by itself. After three days you get one reminder that you still have it.
	If someone is away with a file checked out, an owner of the subnotebook can choose Release on it.
	The person who had it is told, and anything they changed stays on their computer.
</p>
<p>
	Checking out and checking in need a connection. A file you open or download while offline isn't
	checked out.
</p>

<h2 id="attaching" tabindex="-1">Attaching files to notes</h2>
<p>
	Attach to a note, in a file's menu, links the file to a note you choose. Attach from Files, in a
	note's menu, does the same from the note. A linked file always shows its newest version, and its
	Used in list names every note that uses it.
</p>

<h2 id="finding" tabindex="-1">Finding a file</h2>
<p>
	Search files, above the list, finds files and folders by name, in every folder you can see from
	there, and shows where each one is.
</p>

<h2 id="offline" tabindex="-1">Offline</h2>
<p>
	The folders and the lists of files are on your device, so they show offline. A file's contents are
	kept once you have opened it, and open offline after that; one you have never opened needs a
	connection. That takes an address that
	<HelpLink topic="offline-and-sync" section="https">starts with https://</HelpLink>.
</p>

<h2 id="room" tabindex="-1">Room for files</h2>
<p>
	Whoever runs your Preston can limit how much each notebook's files hold and how large one file can
	be, in Settings, Admin, General, under Files. Old versions count toward a notebook's room until
	they are deleted, and deleted files until the trash lets them go. Where there is a limit, the room
	used shows under the folders.
</p>
<p>
	What takes up room, under the folders or in More on a phone, lists old versions, files that no
	note uses and the largest files, with how much each holds. Pick some and choose Delete. Undo
	brings them back. You see only files that you may delete, and finding the ones no note uses needs
	a connection: a file used in a note that you can't see isn't among them.
</p>
<p>
	Before a file goes that something uses, Preston asks. That can be a note that shows it or links to
	it, a template, or what a note said before. Without a connection it can't look everywhere, and
	says so.
</p>
