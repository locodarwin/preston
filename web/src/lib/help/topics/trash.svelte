<script lang="ts">
	import Keys from '../../components/help/Keys.svelte';
</script>

<h2 id="what" tabindex="-1">What goes to the trash</h2>
<p>
	Deleted subnotebooks, notes, files, folders and templates stay in the trash for 30 days, then they
	are deleted for good. Open Trash in the sidebar<Keys id="go.trash" lead=", or press " />. It needs
	a connection.
</p>
<p>
	Deleting a note deletes the notes under it. Deleting a subnotebook deletes everything in it: its
	notes, with their comments and drawings, and its files.
</p>
<p>
	You see what you could see before it was deleted. Notes from your Unfiled show only in your own
	trash.
</p>
<p>
	If you copied text with a picture in it to another note, the picture stays there when the first
	note is deleted for good.
</p>

<h2 id="restoring" tabindex="-1">Restoring something</h2>
<p>
	Choose Restore beside it. A subnotebook comes back with everything that was deleted with it. A
	note comes back with the notes under it, and with the notes above it if those are in the trash
	too.
</p>
<p>
	Right after you delete something, Undo in the message brings it back<Keys
		id="undo"
		lead=", and so does "
	/>.
</p>
