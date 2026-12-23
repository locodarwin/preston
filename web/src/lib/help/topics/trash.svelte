<script lang="ts">
	import Keys from '../../components/help/Keys.svelte';
</script>

<h2 id="what" tabindex="-1">What goes to the trash</h2>
<p>
	Deleted writing projects, series, sections, drafts, pages, compendiums and templates stay in the
	trash for 30 days, then they are deleted for good. Open Trash in the sidebar<Keys
		id="go.trash"
		lead=", or press "
	/>. It needs a connection.
</p>
<p>
	Deleting a part or chapter deletes what is in it. Deleting a project deletes everything in the
	project.
</p>
<p>
	If someone added a scene to a chapter while you deleted it, the scene stays in the book, at the
	top level of the contents. The chapter then stays in the trash until the scene is deleted or
	moved.
</p>
<p>
	A compendium or notes that another book still uses stay past the 30 days, and the trash says so.
	If you want them gone all the same, choose Delete pages beside them. The pages then go in 30 days,
	and until then Restore brings all of it back.
</p>

<h2 id="restoring" tabindex="-1">Restoring something</h2>
<p>
	Choose Restore beside it. A part or chapter comes back with everything that was deleted with it. A
	scene from a deleted chapter brings the chapter back too, without the chapter's other scenes.
</p>
<p>
	Right after you delete something, Undo in the message brings it back<Keys
		id="undo"
		lead=", and so does "
	/>.
</p>
