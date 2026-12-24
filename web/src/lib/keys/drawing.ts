// The keys of the drawing editor. They are the same for everyone, and its own handlers hear them
// (lib/drawing), so they are not commands: this is what the shortcut list and the search of the
// help show of them, and only those load it.
import type { Binding } from './chord';

export const DRAWING_KEYS_NAME = 'In the drawing editor';

export interface FixedKeys {
	name: string;
	help?: string;
	keys: readonly Binding[];
}

export const DRAWING_KEYS: readonly FixedKeys[] = [
	{
		name: 'Move the picked shapes',
		help: 'By a step of the grid; Shift moves a single pixel.',
		keys: [
			'ArrowLeft',
			'ArrowRight',
			'ArrowUp',
			'ArrowDown',
			'Shift+ArrowLeft',
			'Shift+ArrowRight',
			'Shift+ArrowUp',
			'Shift+ArrowDown'
		]
	},
	{
		name: 'Write in the picked shape, or go into the group',
		help: 'With a tool chosen: puts a shape of its kind in the middle. Enter again, or Escape, finishes writing.',
		keys: ['Enter']
	},
	{
		name: 'Go out of the group, or pick nothing',
		keys: ['Escape']
	},
	{
		name: 'Delete the picked shapes',
		help: 'Lines joined to them go too.',
		keys: ['Delete', 'Backspace']
	},
	{
		name: 'Undo or redo in a drawing',
		help: 'Its own changes, back to when the editor opened.',
		keys: ['Mod+z', 'Mod+Shift+z', 'Mod+y']
	},
	{ name: 'Duplicate the picked shapes', keys: ['Mod+d'] },
	{ name: 'Pick all shapes', keys: ['Mod+a'] },
	{ name: 'Group or ungroup the picked shapes', keys: ['Mod+g', 'Mod+Shift+g'] },
	{
		name: 'Edit the points of the picked curve',
		help: 'Then Tab goes from point to point, and the arrows move one.',
		keys: ['Enter']
	},
	{ name: 'Make a point of a curve smooth, or a corner', keys: ['Enter'] },
	{
		name: 'Finish a curve being drawn, or take back its last point',
		keys: ['Enter', 'Backspace']
	},
	{ name: 'Rename in the list of layers', keys: ['F2'] },
	{
		name: 'Hide or lock in the list of layers',
		help: 'Again shows or unlocks it.',
		keys: ['h', 'l']
	},
	{
		name: 'Move up or down in the list of layers',
		help: 'Past the end of a group or layer, it goes out of it.',
		keys: ['Alt+ArrowUp', 'Alt+ArrowDown']
	},
	{ name: 'Pick more than one in the list of layers', keys: ['Space'] }
];
