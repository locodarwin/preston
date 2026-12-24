// The commands the keyboard can run, with their default keys: the one
// list every key handler, hint, empty state, the ? sheet, the help pages
// and Settings, Keyboard read. A new shortcut is an entry here, matched
// with keymap.match(scope, e). Plain data, so node tests can import it.
import type { Binding } from './chord';

/** Where a key works: anywhere, or while one kind of thing has focus. */
export type Scope = 'anywhere' | 'note' | 'elsewhere';

export interface Command {
	id: string;
	name: string;
	scope: Scope;
	/** The default keys, which the person can change. */
	keys: readonly Binding[];
	/** Keys that always work, are shown, and cannot be changed. */
	fixed?: readonly Binding[];
	/** A row for help only: its keys are fixed, and its handler stays in its widget. */
	remappable?: false;
	/** Works while typing, with an overlay open, or after another handler took the key. */
	inFields?: true;
	/** Acts on key repeat (moves); everything else ignores a held key. */
	repeat?: true;
	/** One longer sentence for the help pages. */
	help?: string;
}

/**
 * The scopes in the order they are shown, and which others each shares
 * keys with: a key in one is also heard in those it overlaps.
 */
export const SCOPES = [
	{ id: 'anywhere', name: 'Anywhere', overlaps: ['note'] },
	{ id: 'note', name: 'On a note in the list', overlaps: ['anywhere'] },
	{ id: 'elsewhere', name: 'Elsewhere', overlaps: [] }
] as const satisfies readonly { id: Scope; name: string; overlaps: readonly Scope[] }[];

/** Every command, in the order they are shown. */
export const COMMANDS = [
	{
		id: 'palette',
		name: 'Command palette',
		scope: 'anywhere',
		keys: ['Mod+k'],
		inFields: true,
		help: 'Go anywhere and do anything by typing: notes, subnotebooks and commands.'
	},
	{ id: 'search', name: 'Search the notebook', scope: 'anywhere', keys: ['/'] },
	{
		id: 'note.quick',
		name: 'Quick note',
		scope: 'anywhere',
		keys: ['n'],
		help: 'Opens a small window to write a note in, wherever you are. It goes in Unfiled unless you pick a subnotebook.'
	},
	{
		id: 'note.tag',
		name: 'Add a tag',
		scope: 'anywhere',
		keys: ['t'],
		help: 'To the note that is open, the one the keyboard is on in the list, or all those selected.'
	},
	{ id: 'subnotebook.new', name: 'New subnotebook', scope: 'anywhere', keys: [] },
	{ id: 'help', name: 'Show keyboard shortcuts', scope: 'anywhere', keys: ['?', 'Mod+/'] },
	{ id: 'go.notebook', name: 'Go to the subnotebooks', scope: 'anywhere', keys: ['g s'] },
	{ id: 'go.unfiled', name: 'Go to Unfiled', scope: 'anywhere', keys: ['g u'] },
	{ id: 'go.files', name: 'Go to files', scope: 'anywhere', keys: ['g f'] },
	{ id: 'go.tags', name: 'Go to tags', scope: 'anywhere', keys: [] },
	{ id: 'go.archive', name: 'Go to the archive', scope: 'anywhere', keys: ['g a'] },
	{ id: 'go.trash', name: 'Go to the trash', scope: 'anywhere', keys: ['g t'] },
	{ id: 'go.help', name: 'Open help', scope: 'anywhere', keys: ['g h'] },
	{
		id: 'note.tree',
		name: 'Show or hide the list of notes',
		scope: 'anywhere',
		keys: ['Mod+.'],
		inFields: true,
		help: 'In a subnotebook and in Unfiled.'
	},
	{
		id: 'write.misspelling-next',
		name: 'Next misspelling',
		scope: 'elsewhere',
		keys: ['F7'],
		inFields: true,
		repeat: true,
		help: 'While writing: goes to it and selects it.'
	},
	{
		id: 'write.misspelling-prev',
		name: 'Previous misspelling',
		scope: 'elsewhere',
		keys: ['Shift+F7'],
		inFields: true,
		repeat: true
	},
	{ id: 'go.settings', name: 'Open settings', scope: 'anywhere', keys: [] },
	{ id: 'go.preferences', name: 'Open preferences', scope: 'anywhere', keys: [] },
	{ id: 'go.keyboard', name: 'Open keyboard settings', scope: 'anywhere', keys: [] },
	{ id: 'scheme.light', name: 'Switch to light', scope: 'anywhere', keys: [] },
	{ id: 'scheme.dark', name: 'Switch to dark', scope: 'anywhere', keys: [] },
	{ id: 'scheme.system', name: 'Follow the system light or dark', scope: 'anywhere', keys: [] },
	{ id: 'undo', name: 'Undo the last change', scope: 'anywhere', keys: ['Mod+z'] },

	{
		id: 'note.next',
		name: 'Next note',
		scope: 'note',
		keys: ['j'],
		fixed: ['ArrowDown'],
		repeat: true
	},
	{
		id: 'note.prev',
		name: 'Previous note',
		scope: 'note',
		keys: ['k'],
		fixed: ['ArrowUp'],
		repeat: true
	},
	{
		id: 'note.fold',
		name: 'Fold or unfold',
		scope: 'note',
		keys: [],
		fixed: ['ArrowLeft', 'ArrowRight'],
		remappable: false,
		help: 'Left folds a note with others under it, or goes to the one it is under. Right unfolds it, or goes into it.'
	},
	{ id: 'note.open', name: 'Open the note', scope: 'note', keys: [], fixed: ['Enter'] },
	{ id: 'note.new', name: 'Add a note under it', scope: 'note', keys: ['a'] },
	{ id: 'note.rename', name: 'Rename', scope: 'note', keys: ['F2'] },
	{
		id: 'note.pick',
		name: 'Select or unselect',
		scope: 'note',
		keys: ['Space'],
		help: 'Moving, or moving to the trash, then takes all the notes selected, in one step to undo.'
	},
	{
		id: 'note.pick-next',
		name: 'Select, and the next note too',
		scope: 'note',
		keys: ['Shift+ArrowDown'],
		repeat: true
	},
	{
		id: 'note.pick-prev',
		name: 'Select, and the previous note too',
		scope: 'note',
		keys: ['Shift+ArrowUp'],
		repeat: true
	},
	{
		id: 'note.pick-all',
		name: 'Select all',
		scope: 'note',
		keys: [],
		fixed: ['Mod+a'],
		remappable: false
	},
	{
		id: 'note.pick-none',
		name: 'Select none',
		scope: 'note',
		keys: [],
		fixed: ['Escape'],
		remappable: false
	},
	{
		id: 'note.move',
		name: 'Move somewhere else',
		scope: 'note',
		keys: ['m'],
		help: 'The note, or all those selected.'
	},
	{ id: 'note.lock', name: 'Lock or unlock', scope: 'note', keys: ['x'] },
	{ id: 'note.move-up', name: 'Move up', scope: 'note', keys: ['Alt+ArrowUp'], repeat: true },
	{
		id: 'note.move-down',
		name: 'Move down',
		scope: 'note',
		keys: ['Alt+ArrowDown'],
		repeat: true
	},
	{
		id: 'note.move-in',
		name: 'Move under the one above',
		scope: 'note',
		keys: ['Alt+ArrowRight']
	},
	{ id: 'note.move-out', name: 'Move out a level', scope: 'note', keys: ['Alt+ArrowLeft'] },
	{
		id: 'note.delete',
		name: 'Move to the trash',
		scope: 'note',
		keys: ['Delete', 'Backspace'],
		help: 'The note, or all those selected. The message that follows has Undo, and the trash keeps them for 30 days.'
	},

	{
		id: 'comment.send',
		name: 'Send a comment',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+Enter'],
		remappable: false
	},
	{
		id: 'doc.toolbar',
		name: 'Go to the formatting bar or toolbar',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Alt+F10'],
		remappable: false,
		help: "The bar over selected words, or a note's toolbar when none are selected; Escape goes back to the text."
	},
	{
		id: 'doc.comment',
		name: 'Comment on the selected words, or on the note',
		scope: 'elsewhere',
		keys: ['Mod+Shift+m', 'Mod+Alt+m'],
		inFields: true,
		help: 'In a note: on the words selected, or with none selected, on the note as a whole.'
	},
	{
		id: 'doc.image-grow',
		name: 'Make the selected image bigger',
		scope: 'elsewhere',
		keys: ['Mod+>'],
		inFields: true,
		repeat: true,
		help: 'In notes and comments: 5 points of the width it sits in at a time.'
	},
	{
		id: 'doc.image-shrink',
		name: 'Make the selected image smaller',
		scope: 'elsewhere',
		keys: ['Mod+<'],
		inFields: true,
		repeat: true
	},
	{
		id: 'doc.bold',
		name: 'Bold',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+b'],
		remappable: false
	},
	{
		id: 'doc.italic',
		name: 'Italic',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+i'],
		remappable: false
	},
	{
		id: 'doc.underline',
		name: 'Underline',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+u'],
		remappable: false
	},
	{
		id: 'doc.strike',
		name: 'Strikethrough',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+Shift+s'],
		remappable: false
	},
	{
		id: 'doc.code',
		name: 'Code',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+e'],
		remappable: false
	},
	{
		id: 'notebook.move',
		name: 'Move a subnotebook in the notebook',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Alt+ArrowUp', 'Alt+ArrowDown'],
		remappable: false
	},
	{
		id: 'edge.resize',
		name: 'Resize the sidebar or the list of notes',
		scope: 'elsewhere',
		keys: [],
		fixed: ['ArrowLeft', 'ArrowRight', 'Shift+ArrowLeft', 'Shift+ArrowRight', 'Home', 'End'],
		remappable: false,
		help: 'On the edge beside them; Shift takes bigger steps, Home and End go narrowest and widest.'
	},
	{
		id: 'avatar.move',
		name: 'Move the picture you are cropping',
		scope: 'elsewhere',
		keys: [],
		fixed: [
			'ArrowLeft',
			'ArrowRight',
			'ArrowUp',
			'ArrowDown',
			'Shift+ArrowLeft',
			'Shift+ArrowRight',
			'Shift+ArrowUp',
			'Shift+ArrowDown'
		],
		remappable: false,
		help: 'On the picture in the cropper; Shift takes bigger steps.'
	},
	{
		id: 'avatar.zoom',
		name: 'Zoom the picture you are cropping',
		scope: 'elsewhere',
		keys: [],
		fixed: ['+', '-'],
		remappable: false,
		help: 'On the picture in the cropper: plus zooms in and minus zooms out, about the middle.'
	},
	{
		id: 'diagram.move',
		name: 'Move a diagram shown full screen',
		scope: 'elsewhere',
		keys: [],
		fixed: [
			'ArrowLeft',
			'ArrowRight',
			'ArrowUp',
			'ArrowDown',
			'Shift+ArrowLeft',
			'Shift+ArrowRight',
			'Shift+ArrowUp',
			'Shift+ArrowDown'
		],
		remappable: false,
		help: 'On a diagram shown full screen; Shift takes bigger steps.'
	},
	{
		id: 'diagram.zoom',
		name: 'Zoom a diagram shown full screen',
		scope: 'elsewhere',
		keys: [],
		fixed: ['+', '-', '0'],
		remappable: false,
		help: 'On a diagram shown full screen: plus zooms in, minus zooms out, and zero fits it to the window.'
	},
	{
		id: 'diagram.leave',
		name: "Leave a diagram's source",
		scope: 'elsewhere',
		keys: [],
		fixed: ['Escape'],
		remappable: false,
		help: "In a diagram's source, in a note: the diagram stays picked, and Enter goes back into its source."
	},
	{
		id: 'drawing.move',
		name: 'Move the picked shapes in a drawing',
		scope: 'elsewhere',
		keys: [],
		fixed: [
			'ArrowLeft',
			'ArrowRight',
			'ArrowUp',
			'ArrowDown',
			'Shift+ArrowLeft',
			'Shift+ArrowRight',
			'Shift+ArrowUp',
			'Shift+ArrowDown'
		],
		remappable: false,
		help: 'In the drawing editor, by a step of the grid; Shift moves a single pixel.'
	},
	{
		id: 'drawing.edit',
		name: 'Write in the picked shape',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Enter'],
		remappable: false,
		help: 'In the drawing editor. Enter again, or Escape, finishes.'
	},
	{
		id: 'drawing.delete',
		name: 'Delete the picked shapes',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Delete', 'Backspace'],
		remappable: false,
		help: 'In the drawing editor; lines joined to them go too.'
	},
	{
		id: 'drawing.undo',
		name: 'Undo or redo in a drawing',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+z', 'Mod+Shift+z', 'Mod+y'],
		remappable: false,
		help: 'In the drawing editor: its own changes, back to when it opened.'
	},
	{
		id: 'drawing.duplicate',
		name: 'Duplicate the picked shapes, or pick them all',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+d', 'Mod+a'],
		remappable: false,
		help: 'In the drawing editor.'
	},
	{
		id: 'theme.undo',
		name: 'Undo a change in the theme editor',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+z'],
		remappable: false
	},
	{
		id: 'theme.redo',
		name: 'Redo a change in the theme editor',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+Shift+z', 'Mod+y'],
		remappable: false
	},
	{
		id: 'menu.context',
		name: 'Open the menu of what has focus: what can be done with a note or a subnotebook',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Shift+F10', 'ContextMenu'],
		remappable: false
	},
	{
		id: 'menu.choose',
		name: 'Choose in a menu or list of results',
		scope: 'elsewhere',
		keys: [],
		fixed: ['ArrowUp', 'ArrowDown'],
		remappable: false
	}
] as const satisfies readonly Command[];

export type CommandId = (typeof COMMANDS)[number]['id'];

const byId = new Map<string, Command>(COMMANDS.map((c) => [c.id, c]));

/** A command by its id. */
export function command(id: CommandId): Command {
	return byId.get(id)!;
}

/** Whether a string names a command, for ids read from storage. */
export function isCommand(id: string): id is CommandId {
	return byId.has(id);
}

/** The scope of what has focus, for the ? sheet: a note in the list, or null for none of its own. */
export function scopeAt(el: Element | null): Scope | null {
	return el?.closest('[data-note-row]') ? 'note' : null;
}

/** A scope's entry in SCOPES. */
export function scope(id: Scope) {
	return SCOPES.find((s) => s.id === id)!;
}

/** Whether a key in one scope is also heard in the other. */
export function overlapping(a: Scope, b: Scope): boolean {
	return (scope(a).overlaps as readonly Scope[]).includes(b);
}
