<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="quick" tabindex="-1">Writing something down</h2>
<p>
	Choose Quick note at the top of the left pane<Keys id="note.quick" lead=", or press " />. A small
	window opens over whatever you were doing, ready to type in. Give the note a title or don't: a
	note without one goes by its first line. It goes in Unfiled, unless you pick a subnotebook.
</p>
<p>
	What you write is saved as you type, offline too, so Done and Escape only close the window. Open
	in full goes on with the note on its own page. If there is nothing in it when you close it, no
	note is made.
</p>
<p>
	+ Tag under the text gives the note <HelpLink topic="tags">tags</HelpLink>. They stay on it when
	you file it. Tags alone don't make a note: it needs a title, some words or a picture.
</p>

<h2 id="share" tabindex="-1">Sharing to Preston from a phone</h2>
<p>
	On an Android phone, another app's Share button can offer Preston. Choose it, and what you shared
	opens as a quick note in Unfiled: the words, the address of a page and its name. It is saved
	already, so add to it or choose Done. Pictures and files can't be shared this way.
</p>
<p>
	Preston has to be installed first: open it in Chrome, and choose Add to Home screen, then Install,
	from the browser's menu. That needs an address that starts with https. At a plain http address
	there is no such choice, and Preston isn't offered. An iPhone or iPad doesn't offer web apps
	either. There, copy what you want to keep and paste it in a quick note.
</p>

<h2 id="what" tabindex="-1">What Unfiled is</h2>
<p>
	Unfiled holds your notes that aren't in a subnotebook, newest first. The number beside it in the
	left pane says how many there are<Keys id="go.unfiled" lead=", and " trail=" opens it" />. A note
	can stay there as long as you like.
</p>

<h2 id="filing" tabindex="-1">Filing a note</h2>
<p>
	Choose Move to in the note's menu and pick a subnotebook, or a note to put it under<Keys
		id="note.move"
		lead=". With the note focused in the list, "
		trail=" does the same"
	/>. Its comments, pictures, drawings and history go with it, and links to it still open it. The
	message that follows has Undo.
</p>
<p>
	You can also drag a note onto a subnotebook in the left pane. To file several, tick their boxes,
	then drag one of them or choose Move to in the bar under the list. See
	<HelpLink topic="notes" section="several">Several notes at once</HelpLink>.
</p>

<h2 id="email" tabindex="-1">Emailing a note in</h2>
<p>
	In Settings, Email to notes, you can make a private address. An email you send or forward to it
	becomes a note in Unfiled in My Notebook, a minute or two later. The subject is the title, without
	Fwd and Re. The text keeps its headings, lists, links and tables. Pictures stay in their places,
	and other files are linked under the text. Whoever runs your Preston has to set up a mailbox
	first.
</p>
<p>
	It takes mail from your own address, and from others you allow there. All other mail to it is
	turned away, and nobody is ever answered. Someone can fake the address an email is from, so keep
	the private address to yourself. If it gets out, make a new one: the old one stops at once.
</p>
<p>
	Nothing in an email is run. Pictures that are on the web rather than in the email are left out,
	since fetching one tells its sender that you read it. A file can be up to 25 MB, an email up to 36
	MB with 20 files, and one address makes at most 50 notes a day. What comes after that is tried
	again until there is room. If a part of an email could not be kept, its note says so at the end.
	The page lists what came in the last month and why something was turned away.
</p>

<h2 id="private" tabindex="-1">Only you see it</h2>
<p>
	Your Unfiled is only yours, in a shared notebook too. Everyone in the notebook has their own, and
	nobody sees anyone else's, not even its owners and admins.
</p>
<p>
	Moving a note to a subnotebook shows it to everyone who can see that subnotebook. Whoever can see
	a note's history can also see what it said before you filed it. If there is something in it they
	shouldn't read, copy the rest into a new note instead.
</p>
<p>
	Moving a note from a shared subnotebook to your Unfiled takes it away from everyone else, so
	Preston asks first. If someone was writing in it offline, their words are kept in their
	<HelpLink topic="offline-and-sync" section="recovered">Recovered text</HelpLink>.
</p>

<h2 id="leaving" tabindex="-1">If you leave</h2>
<p>
	When you leave a shared notebook, or are taken out of it, your Unfiled there moves to My Notebook.
</p>
<p>
	Deleting your account deletes your unfiled notes in every notebook, and Settings, Profile says how
	many there are before you do. Move the ones others need to a subnotebook first.
</p>
<Tip>Unfiled is a good place to start. File a note once you know where it belongs.</Tip>
