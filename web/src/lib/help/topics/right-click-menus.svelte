<script lang="ts">
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="menus" tabindex="-1">What a right-click does</h2>
<p>
	Right-click a subnotebook, a note, a file or a folder for what you can do to it without opening
	it. A subnotebook has the same menu on the notebook page and in the left pane. The menu also shows
	the key for a command that has one.
</p>
<Tip>Everything in a menu can be done somewhere else too.</Tip>

<h2 id="notes" tabindex="-1">A note's menu</h2>
<p>
	Open a note, add another under it, rename it, copy a link to it, see its history, move it to
	another subnotebook or to Unfiled, change its tags, lock it, or move it to the trash. The message
	after a move has Undo. The More button at the top of an open note has a longer menu, with fields,
	templates and the note's font too.
</p>

<h2 id="keys" tabindex="-1">From the keyboard</h2>
<p>
	<Keys
		id="menu.context"
		lead="With a subnotebook or a note focused, "
		trail=" opens its menu."
		otherwise="Focus a subnotebook or a note and press the Menu key to open its menu."
	/>
	Use the arrow keys to move through it, Right to open a list such as Template, Left to go back, and Escape
	to close it.
</p>

<h2 id="browser" tabindex="-1">Your browser's own menu</h2>
<p>
	In text and fields, a right-click opens the browser's menu, for cut, copy and paste. On an
	underlined word in a note it opens Preston's spelling menu. Hold Shift while you right-click there
	for the browser's.
</p>

<h2 id="phones" tabindex="-1">On a phone</h2>
<p>
	Hold your finger on a subnotebook or a note for half a second. The same menu opens from the bottom
	of the screen.
</p>
