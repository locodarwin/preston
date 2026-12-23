<script lang="ts">
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="kinds" tabindex="-1">What a project holds</h2>
<p>
	A writing project's contents are parts, chapters and scenes, and pages of front and back matter
	such as a dedication. You write in scenes and chapters. Parts can hold chapters and scenes, and
	chapters can hold scenes.
</p>
<p>
	Chapters and parts are numbered for you, and the numbers change as you move them. Chapters are
	numbered through the whole book. Clear Numbered in a chapter's menu to leave it out of the count.
	A prologue, interlude or epilogue has no number.
</p>

<h2 id="adding" tabindex="-1">Adding a section</h2>
<p>
	Choose the plus above the contents and pick what to add. A chapter or scene goes after the one you
	have open. Front matter goes at the start of the book and back matter at the end.
</p>
<p>
	With a section in the list focused<Keys
		id="section.new"
		lead=", press "
		trail=" to add another like it after it"
		otherwise=", its menu adds another after it"
	/>.
</p>

<h2 id="moving" tabindex="-1">Moving and renaming</h2>
<p>
	Drag a section to move it before, after or into another. Whatever is in it moves too. A line or
	outline shows where it will go.
</p>
<p>
	<Keys
		id="section.move-up"
		lead="From the keyboard, press "
		trail=" to move the focused section up"
		otherwise="You can also move a section from its menu"
	/><Keys id="section.move-down" lead=" and " trail=" to move it down" otherwise="" />. At the end
	of a chapter, a scene moves on into the next one. <Keys
		id="section.move-in"
		trail=" moves it into the section above it"
		otherwise=""
	/><Keys id="section.move-out" lead=", and " trail=" moves it out a level." otherwise="" />
</p>
<p>
	Double-click a section to rename it<Keys id="section.rename" lead=", or press " />.
</p>
<Tip>Undo takes back any of these.</Tip>

<h2 id="finding" tabindex="-1">Folding and finding</h2>
<p>
	The arrow beside a part or chapter folds what is in it. Folded sections stay folded on this
	device. To hide the contents while you write, use the button above them<Keys
		id="wiki.tree"
		lead=", or press "
	/>.
</p>
<p>
	Search finds sections by title in every project of the library<Keys
		id="palette"
		lead=": press "
	/>.
</p>

<h2 id="exports" tabindex="-1">Leaving a section out</h2>
<p>
	Clear Included in exports in a section's menu to keep it in the project and leave it out of
	exported files. Everything in it is left out too. The list shows it dimmed, and its words don't
	count toward the book's. Nor do those of front and back matter.
</p>
