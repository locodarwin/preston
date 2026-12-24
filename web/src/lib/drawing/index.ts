// What an app uses of the drawing editor. The editor itself is Editor.svelte, which loads when
// a drawing is opened (README.md).
export type { DrawingHost, Edit, Fields, StyleChange } from './host';
export { boundsOf } from './geometry';
export { restyled } from './history.svelte';
export { measurer } from './measure';
export {
	MAX_SHAPES,
	readBox,
	readPoints,
	readStyle,
	withRightColors,
	SHAPE_KINDS,
	type Font,
	type Shape,
	type ShapeKind,
	type ShapeStyle
} from './model';
export { drawingBody, DRAWING_TOKENS, drawingSvg, inOrder, type Paint } from './paint';
export { DRAWING_STARTERS, type DrawingStarter } from './starters';
export { drawingSummary } from './words';
