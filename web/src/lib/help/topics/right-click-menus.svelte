<script lang="ts">
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="menus" tabindex="-1">What a right-click does</h2>
<p>
	Right-click a writing project, a series or a section for what you can do to it without opening it.
	Projects and series have the same menu on the library page and in the sidebar. The menu also shows
	the key for a command that has one.
</p>
<Tip>Everything in a menu can be done somewhere else too.</Tip>

<h2 id="sections" tabindex="-1">A section's menu</h2>
<p>
	Open, rename or move a part, chapter or scene, add another after it or in it, choose whether it is
	numbered and included in exports, see its history, export it, copy a link to it, or move it to the
	trash. The message after a move to the trash has Undo.
</p>

<h2 id="keys" tabindex="-1">From the keyboard</h2>
<p>
	<Keys
		id="menu.context"
		lead="With a project, series or section focused, "
		trail=" opens its menu."
		otherwise="Focus a project, series or section and press the Menu key to open its menu."
	/>
	Use the arrow keys to move through it, Right to open a list such as Status, Left to go back, and Escape
	to close it.
</p>

<h2 id="browser" tabindex="-1">Your browser's own menu</h2>
<p>
	In text and fields, a right-click opens the browser's menu, for cut, copy and paste. On an
	underlined word in a book it opens Preston's spelling menu. Hold Shift while you right-click there
	for the browser's.
</p>

<h2 id="phones" tabindex="-1">On a phone</h2>
<p>
	Hold your finger on a project, series or section for half a second. The same menu opens from the
	bottom of the screen.
</p>
