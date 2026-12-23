<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="versions" tabindex="-1">Earlier versions of a scene</h2>
<p>
	Every scene keeps its earlier versions. Open the scene and choose History at the top of the
	project<Keys id="write.history" lead=", or press " />. Each version has its time, who wrote it and
	how many words it had. A chapter with words of its own has a history too.
</p>
<p>
	Choose a version to compare it with the scene as it is now. Words that are gone are struck
	through, and new ones are underlined. The arrows at the top go from one change to the next, and
	Escape goes back to the text.
</p>
<p>Earlier versions need a connection.</p>

<h2 id="restoring" tabindex="-1">Restoring a version</h2>
<p>
	Restore this version puts the scene back as it was. Only the paragraphs that differ are replaced,
	so what someone else is writing in the rest of the scene stays. To put back a single paragraph,
	use the arrow beside it.
</p>
<Tip
	>Undo takes a restore back, like anything else you do in the text. In the history itself it takes
	back only what you did there, and never what you typed.</Tip
>

<h2 id="drafts" tabindex="-1">Drafts of the whole book</h2>
<p>
	A draft is the whole book as it was at one moment, under a name. Choose Save draft in the
	project's menu or under Drafts in the history, and give it a name and a note if you like. What is
	in a draft never changes. Without a connection it is kept on the device and sent later.
</p>
<p>
	Drafts lists them with their words, and how many were added and cut since the draft before. A
	draft shows in the history of each of its scenes too.
</p>
<p>
	Co-authors can save, rename and restore drafts. Editors can read and compare them. Only the book's
	owner can delete one. It goes to <HelpLink topic="trash">the trash</HelpLink> for 30 days.
</p>

<h2 id="comparing" tabindex="-1">Reading and comparing drafts</h2>
<p>
	Choose a draft to see what changed since: the sections that were added, removed, moved, renamed or
	written in. Choose one of them to compare it word by word. Compare with takes another draft in
	place of the book now, and Read shows the draft as a book.
</p>

<h2 id="restoring-drafts" tabindex="-1">Going back to a draft</h2>
<p>
	To put one scene back, open it from the list of changes and choose Restore. A scene that was
	removed since then comes back where it was.
</p>
<p>
	Restore the book puts back every part, chapter and scene. What was added since then moves to the
	trash, and scenes that were deleted since then come back. The book as it was just before is kept
	as a draft first, with what those scenes said in the trash, and Undo restore in the message goes
	back to it. Pictures that were deleted stay in the trash. The compendium and the notes don't
	change. This needs a connection.
</p>
