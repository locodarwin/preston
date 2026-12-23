<script lang="ts">
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="fixing" tabindex="-1">Fixing a word</h2>
<p>
	Misspelled words in a book are underlined as you write. Right-click one for suggestions, and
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
	The menu of an underlined word has three ways to keep it. Add to this book's words is for the
	names and places of one book. Add to my words is for every book of yours. Ignore here leaves that
	one place alone until you open the book again.
</p>
<p>
	Added words are kept on this device, in this browser. They don't go to your other devices or to
	people you write with, and signing out deletes them. To take back a word you have just added,
	choose Undo in the message.
</p>

<h2 id="language" tabindex="-1">The language of a book</h2>
<p>
	Spelling is checked in English. A project's language is a code in Edit details, in its menu: en-US
	is American, en-GB is British, and en-GB-oxendict is British with -ize. A book in another language
	is not checked.
</p>
<p>
	Web addresses, file names, numbers, Roman numerals and short words in capitals are not checked.
	Nor are words in another alphabet.
</p>
