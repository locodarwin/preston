// The commands the keyboard can run, with their default keys: the one
// list every key handler, hint, empty state, the ? sheet, the help pages
// and Settings, Keyboard read. A new shortcut is an entry here, matched
// with keymap.match(scope, e). Plain data, so node tests can import it.
import type { Binding } from './chord';

/** Where a key works: anywhere, or while one kind of thing has focus. */
export type Scope = 'anywhere' | 'section' | 'elsewhere';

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
	{ id: 'anywhere', name: 'Anywhere', overlaps: ['section'] },
	{ id: 'section', name: "On a section in a project's contents", overlaps: ['anywhere'] },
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
		help: 'Go anywhere and do anything by typing: projects, series, sections and commands.'
	},
	{ id: 'search', name: 'Search the library', scope: 'anywhere', keys: ['/'] },
	{ id: 'project.new', name: 'New writing project', scope: 'anywhere', keys: ['n'] },
	{ id: 'help', name: 'Show keyboard shortcuts', scope: 'anywhere', keys: ['?', 'Mod+/'] },
	{ id: 'go.library', name: 'Go to the library', scope: 'anywhere', keys: ['g l'] },
	{ id: 'go.archive', name: 'Go to the archive', scope: 'anywhere', keys: ['g a'] },
	{ id: 'go.trash', name: 'Go to the trash', scope: 'anywhere', keys: ['g t'] },
	{ id: 'go.help', name: 'Open help', scope: 'anywhere', keys: ['g h'] },
	{
		id: 'wiki.tree',
		name: 'Show or hide the contents',
		scope: 'anywhere',
		keys: ['Mod+.'],
		inFields: true,
		help: 'In a project: the list of parts, chapters and scenes, or of pages, folds away and comes back.'
	},
	{
		id: 'write.focus',
		name: 'Focus mode on or off',
		scope: 'anywhere',
		keys: ['Mod+Shift+f'],
		inFields: true,
		help: 'In a project: the page alone fills the window. Escape leaves it too.'
	},
	{
		id: 'write.history',
		name: 'Show or hide the history',
		scope: 'anywhere',
		keys: ['Mod+Shift+h'],
		inFields: true,
		help: "In a project: the open scene's earlier versions, and the book's drafts."
	},
	{
		id: 'write.draft',
		name: 'Save a draft of the book',
		scope: 'anywhere',
		keys: [],
		inFields: true,
		help: 'In a project: keeps the whole book as it is now, under a name.'
	},
	{
		id: 'write.find',
		name: 'Find and replace in the book',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+f'],
		remappable: false,
		help: 'While writing: this scene, this chapter or the whole book.'
	},
	{
		id: 'write.scene',
		name: 'Start a new scene at the cursor',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Mod+Shift+Enter'],
		remappable: false,
		help: 'While writing: what comes after the cursor moves into the new scene.'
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
		id: 'section.next',
		name: 'Next section',
		scope: 'section',
		keys: ['j'],
		fixed: ['ArrowDown'],
		repeat: true
	},
	{
		id: 'section.prev',
		name: 'Previous section',
		scope: 'section',
		keys: ['k'],
		fixed: ['ArrowUp'],
		repeat: true
	},
	{
		id: 'section.fold',
		name: 'Fold or unfold',
		scope: 'section',
		keys: [],
		fixed: ['ArrowLeft', 'ArrowRight'],
		remappable: false,
		help: 'Left folds a part or chapter, or goes to the one it is in. Right unfolds it, or goes into it.'
	},
	{ id: 'section.open', name: 'Open the section', scope: 'section', keys: [], fixed: ['Enter'] },
	{
		id: 'section.new',
		name: 'Add another after it',
		scope: 'section',
		keys: ['a'],
		help: 'A chapter after a chapter, a scene after a scene.'
	},
	{ id: 'section.rename', name: 'Rename', scope: 'section', keys: ['F2'] },
	{
		id: 'section.include',
		name: 'Include in exports, or leave out',
		scope: 'section',
		keys: ['x']
	},
	{
		id: 'section.move-up',
		name: 'Move up',
		scope: 'section',
		keys: ['Alt+ArrowUp'],
		repeat: true
	},
	{
		id: 'section.move-down',
		name: 'Move down',
		scope: 'section',
		keys: ['Alt+ArrowDown'],
		repeat: true
	},
	{
		id: 'section.move-in',
		name: 'Move into the one above',
		scope: 'section',
		keys: ['Alt+ArrowRight']
	},
	{
		id: 'section.move-out',
		name: 'Move out a level',
		scope: 'section',
		keys: ['Alt+ArrowLeft']
	},
	{
		id: 'section.delete',
		name: 'Move to the trash',
		scope: 'section',
		keys: ['Delete', 'Backspace'],
		help: 'The message that follows has Undo, and the trash keeps it for 30 days.'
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
		id: 'wiki.move',
		name: 'Move a page in the tree',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Alt+ArrowUp', 'Alt+ArrowDown', 'Alt+ArrowLeft', 'Alt+ArrowRight'],
		remappable: false,
		help: 'Up and down among its siblings; right puts it under the page above, left takes it out a level.'
	},
	{
		id: 'doc.toolbar',
		name: 'Go to the formatting bar or toolbar',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Alt+F10'],
		remappable: false,
		help: "The bar over selected words, or a page's toolbar when none are selected; Escape goes back to the text."
	},
	{
		id: 'doc.comment',
		name: 'Comment on the selected words, or on the page',
		scope: 'elsewhere',
		keys: ['Mod+Shift+m', 'Mod+Alt+m'],
		inFields: true,
		help: 'On a page: on the words selected, or with none selected, on the page as a whole.'
	},
	{
		id: 'doc.image-grow',
		name: 'Make the selected image bigger',
		scope: 'elsewhere',
		keys: ['Mod+>'],
		inFields: true,
		repeat: true,
		help: 'In pages and comments: 5 points of the width it sits in at a time.'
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
		id: 'library.move',
		name: 'Move a project or series in the library',
		scope: 'elsewhere',
		keys: [],
		fixed: ['Alt+ArrowUp', 'Alt+ArrowDown'],
		remappable: false
	},
	{
		id: 'edge.resize',
		name: 'Resize the sidebar or the contents',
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
		help: "In a diagram's source, in a page: the diagram stays picked, and Enter goes back into its source."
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
		name: "Open the menu of what has focus: a project, series or section's actions",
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

/** The scope of what has focus, for the ? sheet: a section, or null for none of its own. */
export function scopeAt(el: Element | null): Scope | null {
	return el?.closest('[data-section-row]') ? 'section' : null;
}

/** A scope's entry in SCOPES. */
export function scope(id: Scope) {
	return SCOPES.find((s) => s.id === id)!;
}

/** Whether a key in one scope is also heard in the other. */
export function overlapping(a: Scope, b: Scope): boolean {
	return (scope(a).overlaps as readonly Scope[]).includes(b);
}
