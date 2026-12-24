# The drawing editor

A drawing editor that knows nothing of the app it is in. This folder imports Svelte, the icons of `@lucide/svelte` and itself. What it needs from the app it gets as one object, a `DrawingHost` (`host.ts`). In Preston that is made in `components/drawing/DrawingEditor.svelte`, with `drawingPaint.ts` for the colors, `drawingRows.ts` for the rows and `sync/drawings.svelte.ts` for writing them.

## Putting it in another app

1. Copy this folder. It needs Svelte 5 and `@lucide/svelte`.
2. Make a `DrawingHost`:
   - `shapes`, `name`, `grid` and `snap` are read again whenever they change, so make them reactive.
   - `write(edits)` saves the changes of one action, all or none. An edit names only the fields that changed, and only the parts of the style that did. Merge them into what is stored, and two people who change different things keep both.
   - `keyBetween` gives sort keys, strings that sort in the order shapes are drawn.
   - `paint` and `filePaint` give the colors, fonts and pictures: in the app, and in a file.
   - `choosePicture`, `pictureUrl` and `addPictures` are the app's pictures, by ID.
3. Show `Editor.svelte` with it, in something that fills the window. Load it when a drawing is opened, not before.
4. Have these CSS variables, or put others in their place: the ones the `.svelte` files here name, and the colors in `DRAWING_TOKENS` (`paint.ts`). `.visually-hidden` is the one class it expects.
5. On the server, check a shape's row as Preston does (`server/internal/syncer/shapes.go` and `drawings.go`): the kinds, numbers within bounds, and above all colors, which go into SVG and may be nothing but a name or `#rrggbb`.

The keys are heard by the editor itself. `keys/drawing.ts` lists them for Preston's help.

## What a drawing is

A list of shapes (`model.ts`). Each has a kind, a box, words, a style, a sort key, and for some kinds points, a picture, or the two shapes it joins.

- Groups and layers are shapes too. What is in one names it in `style.in` (`tree.ts`). The first layer has no row until it needs one. What names a group that is gone is in the first layer, so nothing is ever lost from sight.
- A path's points (`path.ts`) are `[0]` or `[1]` where a part begins (1 is closed), then `[x, y]`, or six numbers for a point with its two handles.
- A shape of a kind this version does not know is drawn as a box, and parts of a style that it does not know are kept as they are.

`paint.ts` draws a drawing as SVG markup, for the page and for files alike. Every value is escaped or is a number, and a color is a name or a hex color.

## SVG files from elsewhere

Such a file is never put in the page or parsed by the browser. `svg/` reads it as text, in a worker of its own (`away.ts`, `worker.ts`) that is ended after 5 seconds: a small file can be made to take minutes. A browser that starts no worker does not open one.

- `xml.ts` reads the elements, within limits on letters, elements, depth and attributes. It knows only the five entities that XML has.
- `read.ts` makes shapes of what can be a shape.
- `clean.ts` writes anew what can't: parts with gradients, filters, masks and the like become small SVG files that are pictures in the drawing. It writes only elements and attributes from its lists, gives every ID a new name, lets `url()` name only what is in the same file, and counts what a browser would have to draw. It also cleans the pictures that go in a saved file.
- `budget.ts` has what may be spent on one file, with the SVG files in it: what is read counts each time it is used, and so does what a browser would have to draw. A filter, a mask or a see-through group counts much more than a plain shape.

What is let through is always on a list. To let through more, add it to a list, and a try at getting past it to `svg/svg.spec.ts`.
