<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
</script>

<h2 id="dot" tabindex="-1">The sync dot</h2>
<p>
	The dot at the foot of the sidebar shows whether your changes are saved to the server. Synced
	means everything is sent. A pulsing dot means Preston is syncing. Offline shows how many changes
	are waiting. On a phone, the dot is in the top bar.
</p>

<h2 id="offline" tabindex="-1">Working offline</h2>
<p>
	Your notebooks are kept on each device you use. You can open them, write, and add or move notes
	and subnotebooks without a connection. Preston sends the changes when you are connected again.
</p>
<p>
	If the address of your Preston starts with https://, open it once on a device while connected, and
	it starts there offline too. At one that starts with http://, see
	<HelpLink topic="offline-and-sync" section="https">What needs HTTPS</HelpLink>.
</p>
<p>
	Pictures you put in a note's text or in a comment show at once, and are sent when you are
	connected again. If only pictures are left to send, the dot says how many.
</p>
<p>
	The trash, invitations, a note's own picture, picture fields, pictures in drawings, images from a
	link, and most settings pages need a connection. So does the older part of a note's <HelpLink
		topic="history"
		section="versions">history</HelpLink
	>.
</p>
<p>
	A file you have opened stays on the device, up to 500 MB of files in all, with the oldest removed
	first. Signing out removes your notebooks and files from the device, but not recovered text. If
	any changes or pictures have not been sent yet, or a comment is not posted, Preston asks first.
</p>
<p>
	If you are signed out from another device or another window, changes and pictures that were not
	sent wait on this device and are sent when you sign in again. If someone else signs in here before
	you do, they go to your Recovered text.
</p>
<p>
	If a message says your changes are waiting, the server is busy or low on disk space. The changes
	are kept on the device and sent a few minutes later.
</p>
<p>
	If a message says that what you write is not being saved, this device has no room for it and the
	server can't take it either. Keep the page open and copy your last words to somewhere safe. Then
	free up some space on the device. Preston saves them as soon as it can.
</p>

<h2 id="https" tabindex="-1">What needs HTTPS</h2>
<p>
	Browsers allow some things only at an address that starts with https://. At one that starts with
	http://, such as http://192.168.1.20:8094:
</p>
<ul>
	<li>
		Preston goes on working when the connection goes, for as long as it stays open. Opened or
		reloaded without a connection, it doesn't start.
	</li>
	<li>A file or a picture that is on the server needs a connection each time you open it.</li>
	<li>You can't add or use passkeys and security keys.</li>
</ul>
<p>
	What you write is kept on the device all the same, and sent when you are connected again. If
	Preston says something needs a connection, try it again once you have one. Whoever runs your
	Preston can give it an https:// address.
</p>

<h2 id="notebooks" tabindex="-1">Switching notebooks</h2>
<p>
	The menu at the top of the left pane switches between your notebooks and makes new ones. A link to
	something in another of your notebooks switches to it.
</p>
<p>
	In Settings, the Notebook picker chooses which notebook the pages under it are about. It does not
	switch the notebook you have open.
</p>

<h2 id="conflicts" tabindex="-1">Two devices or two people</h2>
<p>
	Changes made in two places are merged. If you rename a note on one device and move it on another,
	both changes stay. If both devices change the same thing, such as a date or a number, the later
	change is kept. Tags or other names added to a note, or fields added to a template, on two devices
	are all kept. So are the words written in a title, in a note’s fields, or in a subnotebook’s name
	and description. If both devices replace the same words of a title with others, the later title is
	kept.
</p>
<p>
	Text merges as you type. When two people write in the same note, or you write in it on two
	devices, everything typed is kept, offline too.
</p>

<h2 id="recovered" tabindex="-1">Recovered text</h2>
<p>
	Sometimes something you wrote can't be saved in its place: the server refused it, someone deleted
	the paragraph while you were writing in it offline, or the note was moved to where you can't see
	it, such as someone's Unfiled. Or someone else signed in on this device before it was sent. What
	you wrote is then kept in Recovered text. A message says so, and a link shows under the sync dot,
	or in the top bar on a phone.
</p>
<p>
	A picture that can't be sent to its note goes there too, and so does a drawing you made or
	changed, with the words in it. You can save either as a file.
</p>
<p>
	Each entry shows what you wrote, where it was, when, and why it wasn't saved. You can copy it,
	save it as a text file or delete it. It stays on this device, even after you sign out, until you
	delete it, and shows only when you are signed in.
</p>

<h2 id="restored" tabindex="-1">When the server was restored from a backup</h2>
<p>
	What was written since the backup was made is then no longer on the server. A message says so.
	What this device still had of it is kept in Recovered text, and your notes show what the server
	has. If a note is open, you can go on typing in it. Copy back what you want to keep.
</p>
<p>
	Look at Recovered text on each device you wrote on. If a note is not shared with you any more,
	only your own words are kept. The order of notes, folders, uploaded files and settings go back to
	how they were in the backup.
</p>
<p>
	If you were signed out, sign in again within 30 days with the same account. What you wrote waits
	on the device until then. If the message says there is no room, free some space on the device and
	leave Preston open.
</p>

<h2 id="undo" tabindex="-1">Undo</h2>
<p>
	<Keys
		id="undo"
		trail=" takes back your last change when you are not typing in a field. Press it again to go further back."
		otherwise="Undo, in the message after a change, takes the change back."
	/>
	While you type in text, undo takes back your own typing and nobody else's.
</p>

<h2 id="updates" tabindex="-1">New versions</h2>
<p>
	When a new version of Preston is ready, a message offers to reload. If the sync dot says Update
	needed, reload to go on syncing. Your changes are kept on the device until then. Going to another
	page can also reload Preston into the new version. What you typed is saved first.
</p>
