<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="page" tabindex="-1">One page for the whole book</h2>
<p>
	Write shows the whole book on one page, each chapter under its number and title. Choose a section
	in the contents to go to it, or scroll. The arrow keys go on from one scene into the next.
</p>
<p>
	Everything is saved as you type, and there is no Save button. The line under the page counts the
	words of the scene, the chapter and the book. Front and back matter and sections left out of
	exports don't count toward the book.
</p>
<p>
	Titles are changed in the contents, not on the page. See <HelpLink
		topic="contents"
		section="moving">Moving and renaming</HelpLink
	>.
</p>

<h2 id="scenes" tabindex="-1">A new scene as you write</h2>
<p>
	Type / on an empty line and choose New scene from here<Keys
		id="write.scene"
		lead=", or press "
		trail=" anywhere in the text"
	/>. What comes after the cursor moves into the new scene.
</p>
<p>
	Backspace at the start of a scene doesn't join it to the one before. If the scene is empty and has
	no title, Backspace moves it to the trash.
</p>

<h2 id="formatting" tabindex="-1">Formatting</h2>
<p>
	Select words and a bar shows above them: bold, italic, underline, strikethrough, highlight, link,
	heading and quote. On a phone, the bar is above the keyboard while you write.<Keys
		id="doc.toolbar"
		lead=" "
		trail=" goes to the bar from the keyboard, and Escape goes back to the text."
	/>
</p>
<p>
	Type / on an empty line for more: a scene break, a heading, a quote, lists, a table and boxes. Go
	on typing to narrow the list, and press Enter to choose.
</p>

<h2 id="typography" tabindex="-1">Quotes, dashes and ellipses</h2>
<p>
	Straight quotes become curly ones as you type, two hyphens become a dash, and three periods become
	an ellipsis. The quotes and the dash are those of the project's language, which you choose in Edit
	details.
</p>
<Tip>
	To keep what you typed, press Backspace or undo right after. The character goes back to how you
	typed it.
</Tip>

<h2 id="pictures" tabindex="-1">Pictures</h2>
<p>
	Paste a picture into the text, or drop its file there. Without a connection the picture is kept on
	the device and sent later. When you paste words from somewhere else, the pictures among them are
	left out: paste each one by itself.
</p>

<h2 id="find" tabindex="-1">Find and replace</h2>
<p>
	<Keys
		id="write.find"
		lead="With the cursor in the text, press "
		trail=" to search this scene, this chapter or the whole book."
		otherwise="Find searches this scene, this chapter or the whole book."
	/> Every match is listed with the words around it. Choose one to go to it.
</p>
<p>
	To replace, type the new words and clear the matches you want to keep. The button at the end says
	how many it will replace. Undo takes them all back at once.
</p>
<p>
	Match case and Whole words narrow the search. Pattern reads what you type as a regular expression.
</p>

<h2 id="focus" tabindex="-1">Focus mode</h2>
<p>
	Focus mode, under the page, hides everything but the page and dims all but the paragraph you are
	in<Keys id="write.focus" lead=". You can also press " />. Escape leaves it. On a phone, the button
	is at the end of the formatting bar.
</p>
