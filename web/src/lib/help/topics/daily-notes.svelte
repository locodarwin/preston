<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="today" tabindex="-1">Today's note</h2>
<p>
	Choose Today in the left pane<Keys id="note.today" lead=", or press " />. The page is ready to
	write in, and has the date as its title. The note is made with the first thing you put in it: a
	word, a tag, a file. A day you only look at leaves nothing behind.
</p>
<p>
	The day is the one where you are, by your device's time zone. If you are still writing at
	midnight, the page stays as it is, and Today at the top goes on to the new day.
</p>
<p>
	It works offline too. If you write on two devices that are both offline, you still have one note
	for the day, with everything you wrote on either.
</p>

<h2 id="days" tabindex="-1">Other days</h2>
<p>
	The list has the days you wrote in, newest first. Earlier and Next go one day back or on, to days
	with no note too, so you can still write up yesterday.
</p>
<p>
	You can give a day a title of its own: click the date and type. The list then shows the title with
	the date beside it. Take the title out again, and the note goes by its date.
</p>

<h2 id="template" tabindex="-1">A template for new days</h2>
<p>
	Choose Template for new days in the menu over the list, and pick one of the notebook's
	<HelpLink topic="notes" section="templates">templates</HelpLink>. New days then start with its
	text, fields and tags. They don't count as writing: a day with nothing else in it isn't kept. Days
	that you have written in stay as they are.
</p>

<h2 id="on-this-day" tabindex="-1">On this day</h2>
<p>
	Under a day is On this day, if there is anything for it: your daily notes of the same date in
	earlier years, and the notes made on it. Click it to see them.
</p>

<h2 id="where" tabindex="-1">Where they are</h2>
<p>
	Your daily notes are in a subnotebook called Daily notes, which is made with the first of them.
	You can rename it, or move a day to another subnotebook. Today finds them all the same.
</p>
<p>
	They are only yours. In a shared notebook everyone has their own, and nobody sees anyone else's,
	unless you move one to a subnotebook that others can see. If you are a guest there, your days are
	in your <HelpLink topic="unfiled">Unfiled</HelpLink>.
</p>
<p>
	A day that you put in the <HelpLink topic="trash">trash</HelpLink> stays there. Today says so, and has
	Restore.
</p>
<Tip>Link to other notes as you write, and each of them shows the day under Linked from.</Tip>
