<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
</script>

<h2 id="places" tabindex="-1">Where your notes are kept</h2>
<p>
	The desktop app shows Preston in a window of its own, on Windows and Linux. The first time it
	opens, it asks where your notes should be kept: on a server, or on this computer.
</p>
<p>
	You can have both, several servers, and several places on this computer. Each time the app opens
	it shows Choose a place: every place, how it is (Ready, Stopped, Offline or Sign in again), who
	you are there, its notebooks and when you last opened it. The last one you opened is first in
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
	notes are kept in the same folder either way.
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
	To stop using a server, choose Remove from this app in its menu on the list. Your notes stay on
	the server.
</p>
<p>
	Sign out and Remove from this app also clear what this computer keeps of a server: your copy of
	its notebooks, files kept for offline use, and changes not sent yet. The server's own page does
	it, then the window comes back to the list. If you have changes not sent yet, it asks first, and
	Cancel changes nothing.
</p>
<p>
	If the server can't be reached and its pages can't open offline, or it's older than the app, the
	app still lets go of your sign-in there, and the list says that what this computer keeps of it
	stays. Open or connect to the server again once it can be reached, and sign out, to clear it.
</p>
<p>
	The window shows the server's own pages, so it always has the Preston your server has. It works
	offline as a browser does, once it has opened with a connection. A server at an address that
	starts with http:// is <HelpLink topic="offline-and-sync" section="https">different</HelpLink>.
</p>

<h2 id="quick-note" tabindex="-1">A quick note from any program</h2>
<p>
	Press Ctrl+Alt+N in any program while the app is open: Preston comes forward with a quick note,
	ready to type in. As everywhere, what you type is kept at once. It goes in the place you have
	open, or in the last one you had open.
</p>
<p>
	Change the keys, or take them away, in Settings, Desktop app. They need two of Ctrl, Alt and Shift
	with a letter, a digit or Space, and can't be keys that other programs use a lot, such as a
	terminal's copy and paste. If another program has them already, that page says so.
</p>
<p>
	On Linux the keys work under X11. Wayland, which many systems use now, lets no program take keys.
	There, Settings, Desktop app shows a command that opens a quick note. In your system's own
	settings, add a keyboard shortcut that runs it. The command also starts Preston if it isn't open.
	Whether the window comes to the front is up to your system.
</p>

<h2 id="note-window" tabindex="-1">A note in its own window</h2>
<p>
	Right-click a note in a list, or open the note's own menu, and choose Open in its own window. The
	window has just the note, and you can write in it as anywhere. You can have 12 of them open, and
	each remembers its size and place.
</p>
<p>
	The pin at the top of such a window keeps it on top of your other windows. Press it again to stop.
	Under Wayland on Linux a program may not be able to do that. If so, Preston says so, and the
	window's own menu may have Always on Top.
</p>
<p>
	With a note open in its own window, closing the main window doesn't quit Preston. It quits when
	you close the last window, unless it is set to keep running.
</p>

<h2 id="closing" tabindex="-1">Closing the window</h2>
<p>
	Closing the window quits Preston, once it has saved. To keep it running instead, tick Keep Preston
	running in Settings, Desktop app. Then the keys for a quick note work with the window closed, and
	Preston goes on syncing. Its icon in the tray has Open Preston, Quick note and Quit.
</p>
<p>
	Some Linux desktops, such as GNOME, show no tray without an extension. There, start Preston again
	to bring its window back.
</p>
<p>
	Quit, in the tray or in the Preston menu at the top of the window, really quits. Changes not sent
	yet to a server stay on this computer, and are sent when Preston next opens.
</p>

<h2 id="copy" tabindex="-1">A copy to read without Preston</h2>
<p>
	Preston can keep your notes as Markdown files too, in <code>Documents/Preston</code> on this computer,
	with their pictures and files. Turn it on in Settings, Desktop app. Each place has its own copy, and
	it is off at first.
</p>
<p>
	The copy is brought up to date while the app is open: every five minutes for a place on this
	computer, every half hour for a server, and less often when there is a lot to copy. Copy now does
	it at once. It has the notes you can see, without the trash and earlier versions.
</p>
<p>
	Preston writes these files and doesn't read them. If you change one, your version stays beside
	Preston's with "changed outside Preston" in its name. Other files you put in the folder stay too.
	A note you delete in Preston goes from the copy, so it is no backup.
</p>
<p>
	The files aren't encrypted: whoever can use your account on this computer can read them. They stay
	when you turn the copy off, sign out, or remove the place from the app.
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
	You can have more than one, each with its own name and its own folder, for notes you'd rather keep
	apart. New place on this computer, on the list, makes another.
</p>
<p>
	Backups are made while it's running, in its folder: the first place's is <code
		>%LOCALAPPDATA%\Preston Data</code
	>
	on Windows and
	<code>~/.local/share/preston</code> on Linux, and each one after it has a folder in
	<code>places</code> there. Show its folder, in the place's menu, opens it.
</p>
<p>
	To have these notes on a server later, see
	<HelpLink topic="desktop-app" section="move">Moving to a server</HelpLink>.
</p>
<p>
	Removing a place from the app keeps its notes in its folder, unless you tick Also delete its
	notes, type the place's name, and then choose Delete its notes again in the box your system shows
	(OK on Windows). Deleting also clears what the window kept of it, and can't be undone. Removing
	the app itself keeps every folder.
</p>

<h2 id="move" tabindex="-1">Moving to a server</h2>
<p>
	Notes kept on this computer can go to your server whole. Connect the app to the server first. Then
	come back to the list, open the menu of the place on this computer, and choose Move to a server.
	Preston shows each notebook with what is in it. Untick what should stay, and choose Move.
</p>
<p>
	My Notebook goes into your own My Notebook there, and Unfiled into your Unfiled. Every other
	notebook becomes one of yours there. Notes go with their earlier versions, comments, pictures,
	files and drawings, and keep their dates. If you have a daily note for the same day on both, the
	two are put together, or the one from here comes beside it.
</p>
<p>
	These don't go along: what is in the trash, your settings and own themes, notifications, and API
	tokens, agents and rules.
</p>
<p>
	You can stop at any time, and nothing is lost if the connection breaks off or the app quits.
	Choose Move to a server again to go on. What arrived before isn't there twice, and what you wrote
	here since goes along.
</p>
<p>
	At the end Preston compares what is on the server with what was here, notebook by notebook, and
	says if anything is missing. The old notes stay on this computer as they were, and their place is
	called "On this computer (moved)" in the list. Write in the server's from then on. When you no
	longer need the old ones, choose Remove from this app in that place's menu.
</p>
