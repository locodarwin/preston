<script lang="ts">
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="dot" tabindex="-1">The sync dot</h2>
<p>
	The dot at the foot of the sidebar shows whether your changes are saved to the server. Synced
	means everything is sent. A pulsing dot means Preston is syncing. Offline shows how many changes
	are waiting. On a phone, the dot is in the top bar.
</p>

<h2 id="offline" tabindex="-1">Working offline</h2>
<p>
	Your libraries are kept on each device you use. You can open them, write, and add or move writing
	projects and sections without a connection. Preston sends the changes when you are connected
	again.
</p>
<Tip>Open Preston once on a device while connected, and it starts there offline too.</Tip>
<p>
	The trash, invitations, page history, adding images to pages, and most settings pages need a
	connection. Pictures put in a book are kept on the device and sent later.
</p>
<p>
	A file you have opened stays on the device, up to 500 MB of files in all, with the oldest removed
	first. Signing out removes your libraries and files from the device, but not recovered text. If
	any changes have not been sent yet, Preston asks first.
</p>
<p>
	If a message says your changes are waiting, the server is busy or low on disk space. The changes
	are kept on the device and sent a few minutes later.
</p>

<h2 id="libraries" tabindex="-1">Switching libraries</h2>
<p>
	The menu at the top of the sidebar switches between your libraries and makes new ones. A link to
	something in another of your libraries switches to it.
</p>
<p>
	In Settings, the Library picker chooses which library the pages under it are about. It does not
	switch the library you have open.
</p>

<h2 id="conflicts" tabindex="-1">Two devices or two people</h2>
<p>
	Changes made in two places are merged. If you rename a chapter on one device and move it on
	another, both changes stay. If both devices change the same thing, such as a title, the later
	change is kept.
</p>
<p>
	Text merges as you type. When two people write in the same section or page, or you write in it on
	two devices, everything typed is kept, offline too.
</p>

<h2 id="recovered" tabindex="-1">Recovered text</h2>
<p>
	Sometimes something you wrote can't be saved in its place: the server refused it, or someone
	deleted the paragraph while you were writing in it offline. What you wrote is then kept in
	Recovered text. A message says so, and a link shows under the sync dot, or in the top bar on a
	phone.
</p>
<p>
	Each entry shows what you wrote, where it was, when, and why it wasn't saved. You can copy it,
	save it as a text file or delete it. It stays on this device, even after you sign out, until you
	delete it, and shows only when you are signed in.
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
