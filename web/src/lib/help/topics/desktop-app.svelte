<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import { folderApp } from '../../markdownFolder/made.svelte';
</script>

<h2 id="places" tabindex="-1">Where your work lives</h2>
<p>
	The desktop app shows Preston in a window of its own, on Windows and Linux. The first time it
	opens, it asks where your work should live: on a server, or on this computer.
</p>
<p>
	You can have both, several servers, and several places on this computer. Each time the app opens
	it shows Choose a place: every place, how it is (Ready, Stopped, Offline or Sign in again), who
	you are there, its libraries and when you last opened it. The last one you opened is first in
	focus, so Enter opens it. Tick Open my last place straight away to skip the list.
</p>
<p>
	One place shows at a time. To go to another, choose it in the Preston menu at the top of the
	window, or choose All places there to come back to the list, where you can add more. The menu's
	name shows the app's version, such as Preston 1.0.0.
</p>
<p>
	Each place's menu, the dots beside Open, renames it (the name is kept in the app only), signs out
	of a server, shows a place on this computer's folder, or removes it from the app.
</p>

<p>
	On Windows you can use the installer, or the portable zip if you'd rather not install anything:
	unzip it anywhere, keep its two programs together, and run <code>preston-desktop.exe</code>. It
	needs Microsoft Edge WebView2, which Windows 11 includes and the installer sets up for you. Your
	work is kept in the same folder either way.
</p>

<h2 id="signing-in" tabindex="-1">Signing in to a server</h2>
<p>
	Give the app your server's address, and your own browser opens for you to sign in the way you
	usually do, with a passkey, an emailed link or your organization's button. Say yes there, and the
	app's window is signed in. It shows in your security log like any other device.
</p>
<p>
	The window then says which server it signed in to and as whom. If that isn't you, choose Not you?
	Sign out on that message: on a computer other people sign in to as well, one of them could get the
	app signed in to their account first. To try again, choose All places in the Preston menu, then
	Sign in beside the server.
</p>
<p>
	Some account changes ask for a recent sign-in. If you have passkeys, make those changes in your
	browser: a sign-in passed on to the app doesn't count as using a passkey, and the app's window on
	Linux can't use them.
</p>
<p>
	Links to anywhere else open in your browser, and files you download go in your downloads folder.
	To stop using a server, choose Remove from this app in its menu on the list. Your work stays on
	the server.
</p>
<p>
	Sign out and Remove from this app also clear what this computer keeps of a server: your copy of
	its libraries, files kept for offline use, and changes not sent yet. The server's own page does
	it, then the window comes back to the list. If you have changes not sent yet, it asks first, and
	Cancel changes nothing.
	{#if folderApp.known}Readable copies in <code>Documents/Preston</code> stay on this computer.{/if}
</p>
<p>
	If the server can't be reached and its pages can't open offline, or it's older than the app, the
	app still lets go of your sign-in there, and the list says that what this computer keeps of it
	stays. Open or connect to the server again once it can be reached, and sign out, to clear it.
</p>
<p>
	The window shows the server's own pages, so it always has the Preston your server has. It works
	offline as a browser does, once it has opened with a connection.
</p>

<h2 id="this-computer" tabindex="-1">Keeping it on this computer</h2>
<p>
	With this, there is no server and no account, and nothing leaves your computer. The app runs
	Preston privately from when you first open the place until you quit the app. It's just you, so
	there are no invitations, and nothing that needs email.
</p>
<p>
	A script on the same computer can use it with an API token. See
	<HelpLink topic="api" section="this-computer">Programs on this computer</HelpLink>.
</p>
<p>
	You can have more than one, each with its own name and its own folder, for writing you'd rather
	keep apart. New place on this computer, on the list, makes another.
</p>
<p>
	Backups are made while it's running, in its folder: the first place's is <code
		>%LOCALAPPDATA%\Preston</code
	>
	on Windows and
	<code>~/.local/share/preston</code> on Linux, and each one after it has a folder in
	<code>places</code> there. Show its folder, in the place's menu, opens it.
</p>
<p>
	Removing a place from the app keeps its work in its folder, unless you tick Also delete its work,
	type the place's name, and then choose Delete its work again in the box your system shows (OK on
	Windows). Deleting also clears what the window kept of it, and can't be undone. Removing the app
	itself keeps every folder.
	{#if folderApp.known}Readable copies in <code>Documents/Preston</code> stay in every case, until you
		delete them yourself.{/if}
</p>

{#if folderApp.known}
	<h2 id="markdown-folder" tabindex="-1">A Markdown copy of your projects</h2>
	<p>
		The app can keep a readable copy of a writing project in <code>Documents/Preston</code> on this computer:
		a Markdown file for each section of the manuscript, and its pictures. The files are brought up to
		date while the app is open, a few seconds after you stop typing. The compendium and notes are not
		in it.
	</p>
	<p>
		Choose Markdown folder in a project's menu to turn it on or off, see where the files are, or
		show the folder. It is on for projects in a place on this computer and for projects you make in
		the app. Others are off until you turn them on. Before the first copy from a server, the app
		asks you. To stop copies from a whole server, choose All places, then Stop keeping copies in the
		server's menu.
	</p>
	<p>
		Preston writes the files and does not read them. If you change one, Preston keeps your version
		beside its own, with “changed outside Preston” and the date in its name. Other files you put in
		the folder are left alone. To keep the files as they are today, copy the folder and give the
		copy another name.
	</p>
	<p>
		A file with “earlier copy” in its name is one Preston wrote before, perhaps from a backup you
		put back. One with “newer copy” has text that is later than what Preston has now, which happens
		when a server is restored from a backup. Nothing in these is in the project by itself: copy what
		you want to keep into it.
	</p>
	<p>
		If something can't be written, Markdown folder in the project's menu says what and why, and
		Preston tries again. Pictures can be PNG, JPEG, GIF or WebP, up to 25 MB. Where another kind
		was, the file says “Picture not copied” and its name. The folder can't be a link to another
		place.
	</p>
	<p>
		If you delete the folder, Preston stops writing it and says so. The files stay when you turn the
		copy off, delete the project, sign out or lose access to it.
	</p>
{/if}
