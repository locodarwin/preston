<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
	import Keys from '../../components/help/Keys.svelte';
	import Tip from '../../components/help/Tip.svelte';
</script>

<h2 id="adding" tabindex="-1">Adding a tag</h2>
<p>
	A tag gathers notes on one thing from all over the notebook, whichever subnotebook they are in.
	Choose + Tag under a note's title<Keys id="note.tag" lead=", or press " />. Type a tag and end it
	with Enter or a comma, and you can go on to the next. Under it are the tags there are, the most
	used first: choose one, or go to it with the arrow keys and press Enter. The × beside a tag takes
	it off. A <HelpLink topic="unfiled" section="quick">Quick note</HelpLink> has + Tag too, under its text.
</p>
<p>
	A tag has letters and digits of any language, - and _. A space becomes a -, and capitals make no
	difference: House and house are one tag. A tag can be 100 characters long, and a note can have 50
	of them.
</p>
<p>
	What you have typed becomes a tag only once you end it. If you close the box before that, nothing
	is added.
</p>
<Tip>
	Writing <code>#house</code> in a note's text is only text. It gives the note no tag, and changing a
	tag never changes what you wrote.
</Tip>

<h2 id="inside" tabindex="-1">Tags inside tags</h2>
<p>
	A slash puts one tag inside another: <code>house/roof</code> is in <code>house</code>. A note with
	<code>house/roof</code> also shows where you look for <code>house</code>.
</p>

<h2 id="several" tabindex="-1">Tags for several notes</h2>
<p>
	Select the notes in the list and choose Tags under it<Keys id="note.tag" lead=", or press " />.
	The box shows the tags that all of them have. One you add goes on all of them, and one you take
	off comes off all of them. The message after it has Undo, for everything you did in the box. See
	<HelpLink topic="notes" section="several">Several notes at once</HelpLink>.
</p>

<h2 id="templates" tabindex="-1">Tags in a template</h2>
<p>
	A <HelpLink topic="notes" section="templates">template</HelpLink> can have tags, and a note made from
	it starts with them. Choose + Tag where you edit the template. Changing its tags later changes no note.
	Everyone in the notebook sees its templates, so they see those tags too. Guests don't.
</p>

<h2 id="page" tabindex="-1">The tags page</h2>
<p>
	Choose a tag on a note to see every note that has it, or one inside it. In
	<HelpLink topic="search" section="narrowing">Search</HelpLink> a tag narrows down what is found. The
	command palette finds tags by name, and has Go to tags for the whole list, with how many notes have
	each<Keys id="palette" lead=": press " />.
</p>

<h2 id="changing" tabindex="-1">Renaming and merging a tag</h2>
<p>
	On a tag's page, Rename calls it something else on every note, and the tags inside it go along.
	Merge into makes it one with another tag; so does renaming it to one there is. Take off all notes
	takes it, and the tags inside it, off every note.
</p>
<p>
	Templates that have the tag change along with the notes. Before you say yes, Preston says how many
	of each will change. Locked notes, and notes you may only read, stay as they are. So do notes in
	the trash. One Undo puts everything back. All of it works offline.
</p>

<h2 id="seeing" tabindex="-1">Who can see a tag</h2>
<p>
	Whoever can see a note sees its tags. A tag that is only on notes someone can't see, such as those
	in your <HelpLink topic="unfiled" section="private">Unfiled</HelpLink>, is not shown or counted
	for them anywhere. A note keeps its tags when it moves, and in the trash.
</p>
