<script lang="ts">
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="fixing" tabindex="-1">Fixing a word</h2>
<p>
	Misspelled words in a note are underlined as you write. Right-click one for suggestions, and
	choose the word you meant. Undo puts yours back.
</p>
<p>
	<Keys
		id="write.misspelling-next"
		lead="From the keyboard, "
		trail=" goes to the next one and selects it"
		otherwise="Settings, Keyboard has a shortcut for the next misspelling"
	/><Keys id="write.misspelling-prev" lead=", and " trail=" goes to the one before" />.<Keys
		id="menu.context"
		lead=" Then "
		trail=" opens its menu."
	/>
</p>
<Tip>Hold Shift while you right-click to open your browser's own menu.</Tip>

<h2 id="words" tabindex="-1">Names and invented words</h2>
<p>
	The menu of an underlined word has a few ways to keep it. Add to my words is for you, in every
	note of the notebook. Add to this subnotebook's words is for everyone who writes in that
	subnotebook. In a shared notebook, its owners and admins also have Add to the notebook's words,
	which is for every subnotebook. Ignore here leaves that one place alone until you open the note
	again.
</p>
<p>
	Added words go to all your devices. To take back a word you have just added, choose Undo in the
	message.
</p>

<h2 id="language" tabindex="-1">The language of a subnotebook</h2>
<p>
	Spelling is checked in English. A subnotebook's language is a code in Edit details, in its menu:
	en-US is American, en-GB is British, and en-GB-oxendict is British with -ize. Notes in another
	language are not checked. Unfiled is checked as American English.
</p>
<p>
	Web addresses, file names, numbers, Roman numerals and short words in capitals are not checked.
	Nor are words in another alphabet.
</p>

<h2 id="off" tabindex="-1">Turning it off</h2>
<p>
	Turn off Check spelling in Settings, Preferences, and nothing is underlined any more: not in
	notes, and not by your browser in titles, comments and other fields. It is for you alone, on every
	device you sign in on. The words you added are kept for when you turn it on again.
</p>
