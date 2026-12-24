<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="versions" tabindex="-1">Earlier versions of a note</h2>
<p>
	History, in a note's menu, lists a version of the note for each time someone wrote in it: the same
	person's writing counts as one version until they stop for five minutes. What changed then shows
	the words a version added, underlined, and those it removed, struck through. Compared with now
	shows how it differs from the note as it is.
</p>
<p>
	Locking and unlocking the note, and tags put on it or taken off, are listed among the versions
	too, with who did it and when. History needs a connection.
</p>
<p>
	A note keeps its newest 500 versions. On a very long note it keeps fewer, the oldest going first.
	Locking and unlocking are kept apart, their newest 100, and so are changes of tags. They never
	push out a version.
</p>

<h2 id="restoring" tabindex="-1">Restoring a version</h2>
<p>
	Restore this version puts a note back as it was then. Only the paragraphs that differ are
	replaced, so what someone else is writing in the rest of the note stays. To put back a single
	paragraph, choose Compared with now and use the arrow beside it.
</p>
<p>
	The note as it was before stays in the history too, so a restore can be undone, or restored over
	in turn. A locked note can't be restored until it is unlocked.
</p>
<Tip>The message after a restore has Undo.</Tip>

<h2 id="seeing" tabindex="-1">Who can see it</h2>
<p>
	The history belongs to the note and goes where it goes. Editors and owners of the subnotebook it
	is in can see all of it, also what the note said while it was in your
	<HelpLink topic="unfiled" section="private">Unfiled</HelpLink>. In Unfiled, only you can.
</p>
