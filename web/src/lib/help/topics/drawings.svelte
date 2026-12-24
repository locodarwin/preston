<script lang="ts">
	import HelpLink from '../../components/help/HelpLink.svelte';
</script>

<h2 id="making" tabindex="-1">Making a drawing</h2>
<p>
	In a note, choose Drawing from the <code>/</code> menu, then how it starts: blank, a flowchart, an org
	chart, an architecture, or an SVG file you have. The drawing opens full screen to draw in, and Done
	puts it back in the note. Edit, on the drawing, opens it again.
</p>
<p>
	Everyone who can edit the note can change a drawing at the same time, and changes to different
	shapes all count. If two people change the look of the same shape at once, the last change stays.
	Anyone who can read the note can open it full screen. In the note a drawing takes your theme's
	colors, and Drawing size in the formatting bar makes it narrower.
</p>
<p>
	The note also keeps a picture of the drawing, made when you choose Done, so other Markdown apps
	show it as an image.
</p>

<h2 id="shapes" tabindex="-1">Shapes and lines</h2>
<p>
	The tools along the top draw boxes, ellipses, text, sticky notes, arrows, lines and pen strokes,
	and place a picture from the note's files. More shapes has the rest: diamonds, cylinders,
	triangles, stars, clouds, speech bubbles and others. Click to put a shape down at its usual size,
	or drag to size it. Double-click a shape to write in it; it grows taller for its words.
</p>
<p>
	Drag from one shape to another with the arrow or line tool to join them. A joined line follows its
	shapes wherever they go. Drag either end of a picked line to join it somewhere else.
</p>

<h2 id="curves" tabindex="-1">Curves and their points</h2>
<p>
	With the Curve tool, click for each point and press Enter or double-click to finish. A click on
	the first point closes the curve, and Backspace takes back the last point.
</p>
<p>
	Double-click a curve, or choose Edit points, to change it. Drag a point to move it. A smooth point
	has two round handles that bend the line on each side of it, and holding Alt moves one without the
	other. Double-click the line to add a point. The panel makes a point smooth or a corner, deletes
	it, and opens or closes the curve. A line drawn with the pen becomes a curve when you edit its
	points.
</p>

<h2 id="placing" tabindex="-1">Placing, sizing and turning</h2>
<p>
	Drag a shape to move it, its square handles to size it, and the round handle above it to turn it.
	Hold Shift to keep its proportions, or to turn it by 15 degrees at a time. The panel at the side
	has the exact numbers: where it is, how wide and tall, how far it is turned and how see-through.
</p>
<p>
	Shapes snap to the grid and to each other's edges and middles while they move. The magnet button
	turns snapping off, and holding Alt while dragging moves a shape freely.
</p>
<p>
	Pick several shapes by dragging around them, or with Shift, and the panel lines them up by their
	edges or middles. With three or more it also makes the room between them even.
</p>

<h2 id="looks" tabindex="-1">Colors and text</h2>
<p>
	Fill and Line have your theme's colors, which change with the theme, and a last swatch for any
	other color, which stays as it is. The panel also sets how thick a line is, its dashes and
	arrowheads, the way a joined line takes, and the style, size, font and color of words.
</p>

<h2 id="groups" tabindex="-1">Groups</h2>
<p>
	Group, in the panel, makes one thing of the shapes that are picked: they move, turn and change
	size together. Double-click a group to pick one shape in it, and press Escape to come out again.
	Ungroup takes it apart. Groups can be in groups.
</p>

<h2 id="layers" tabindex="-1">Layers</h2>
<p>
	The list on the left has everything in the drawing, with what is in front at the top. The plus
	button makes a new layer, and new shapes go in the layer you used last. The eye hides a layer, a
	group or a shape, for everyone. The lock keeps it from being picked or changed on the canvas.
</p>
<p>
	Drag a row to change the order, or to put a shape in another layer or group. Double-click a name
	to change it. On a phone, the Layers button opens the list.
</p>

<h2 id="saving" tabindex="-1">Saving as SVG or PNG</h2>
<p>
	Save as, at the top, gives you the drawing as a file. SVG stays sharp at any size and other
	drawing apps can edit it. PNG is a picture on a white page. Both use the colors of the Standard
	light theme, and have the drawing's pictures in them.
</p>

<h2 id="opening" tabindex="-1">Opening an SVG file</h2>
<p>
	Choose Drawing from the <code>/</code> menu, then Open an SVG file. Its shapes, words, groups and layers
	can be changed like any others. Drop an SVG file on a drawing that is open to put it in as a group.
	Both need a connection when the file has pictures or effects in it.
</p>
<p>
	Parts with gradients, blurs, masks and other effects stay as they look: you can move and size
	them, but not edit them. Words take the nearest of the three fonts here. The file you opened is
	not changed.
</p>
<p>
	An SVG can hold programs and links to other sites. Those are always taken out, and a message at
	the bottom says what was. A file that takes too long to read is not opened.
</p>

<h2 id="keys" tabindex="-1">Without a mouse</h2>
<p>
	Tab goes from shape to shape, the arrow keys move the one picked, Enter writes in it or goes into
	a group, and Delete removes it. Enter on a curve shows its points: Tab goes through them, the
	arrow keys move them, Enter makes one smooth or a corner, and Escape is done with them. With a
	tool chosen, Enter on the canvas puts a shape in the middle. Every number and color in the panel
	can be reached with Tab. The keyboard shortcuts have a list of all the drawing keys.
</p>
<p>
	Boxes and arrows that you would sooner write than draw can be
	<HelpLink topic="writing" section="diagrams">a diagram</HelpLink>.
</p>
