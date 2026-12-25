<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="finding" tabindex="-1">Finding a note</h2>
<p>
	Choose Search in the left pane, or the Search tab on a phone<Keys
		id="search"
		lead=", or press "
	/>. Type a word or a few, and the notes that have all of them show as you type: those called that
	first, then the ones that say it, the newest first. Capitals and accents make no difference, so
	cafe finds Café. A part of a word is enough.
</p>
<p>
	Under each note are the words around what was found, and beside it are its subnotebook, the day it
	was last changed and its tags. Choose one, or go to it with the arrow keys and press Enter. It
	opens at those words, which stay marked until you press a key or click.
</p>
<p>Before you type anything, search shows the notes that were changed last.</p>

<h2 id="narrowing" tabindex="-1">Narrowing it down</h2>
<p>The buttons under the field leave only some of the notes, with words or without:</p>
<ul>
	<li>Any subnotebook: those in one subnotebook, or in your Unfiled.</li>
	<li>Tag: those with one tag, or with a tag inside it.</li>
	<li>Date: those changed, or made, today, this week, this month, or between two days.</li>
	<li>Person: those that someone made, or was the last to change.</li>
</ul>
<p>
	Clear takes away the words and all of these. Until then search remembers them, so you can come
	back to what you found.
</p>

<h2 id="typing" tabindex="-1">Typing filters</h2>
<p>You can type the same, before or after your words:</p>
<ul>
	<li><code>"cold frame"</code> finds exactly those words, next to each other.</li>
	<li><code>tag:house</code> finds notes with the tag house, or one inside it.</li>
	<li>
		<code>in:garden</code> finds what is in the subnotebook Garden, and <code>in:unfiled</code> what
		is in your Unfiled. For a name of several words, use quotes: <code>in:"cold frames"</code>.
	</li>
	<li>
		<code>by:ann</code> finds what Ann made or changed last, and <code>by:me</code> what you did.
	</li>
	<li>
		<code>after:2026-03-01</code> finds what was last changed on that day or later, and
		<code>before:2026-03-01</code> what was last changed before it.
	</li>
	<li>
		A <code>-</code> before any of them leaves those notes out: <code>-tag:house</code>,
		<code>-frame</code>.
	</li>
</ul>
<Tip>Anything else you type is searched for as it is, so you can't get it wrong.</Tip>

<h2 id="saved" tabindex="-1">Saved searches</h2>
<p>
	To keep a search, choose Save this search under what it found and give it a name. It then stands
	in the left pane under Saved searches, or on a phone under Notebook. Open it and you have the
	notes it finds now. The list keeps itself current while you look at it.
</p>
<ul>
	<li>
		Change opens it in search. Save it by the same name again, and it looks for what you have there
		now.
	</li>
	<li>Rename and Remove do what they say. Neither changes any note.</li>
	<li>
		To move one up or down, use its menu: right-click it, or press and hold on a phone. In the left
		pane Alt with the up or down arrow key does the same.
	</li>
</ul>
<p>
	Your saved searches are on all your devices, and only you see them. One that looks in a
	subnotebook you picked still does when the subnotebook gets another name.
</p>

<h2 id="private" tabindex="-1">What search looks in</h2>
<p>
	Search looks at the title of a note, its other names, its text, its fields and its tags. It does
	not look in comments, in files or in the trash.
</p>
<p>
	It works from the copy of your notes on this device, so it works offline and nothing you type
	leaves the device. It only ever finds notes that you can see. A note that is moved to where you
	can't see it is gone from search too. See <HelpLink topic="unfiled" section="private"
		>Unfiled</HelpLink
	>. The one thing that asks the server is Close in meaning, and only once you choose it. See <HelpLink
		topic="language-model">Language model</HelpLink
	>.
</p>

<h2 id="commands" tabindex="-1">Search and commands</h2>
<p>
	Search is for what your notes say. To go to a subnotebook or page by its name, or to do something,
	use the command palette<Keys id="palette" lead=": press " />. On a phone it is Commands, at the
	bottom of Search. If what you typed there is in no name, its last line searches the notes for it.
</p>
