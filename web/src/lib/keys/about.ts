// A longer sentence on some of the commands, for the help pages.
import type { CommandId } from './commands';

export const ABOUT: Partial<Record<CommandId, string>> = {
	palette: 'Go anywhere and do anything by typing: notes and subnotebooks by name, and commands.',
	search:
		'Finds notes by what is in them, with subnotebook, tag, date and person to narrow it down.',
	'note.quick':
		'Opens a small window to write a note in, wherever you are. It goes in Unfiled unless you pick a subnotebook.',
	'note.tag':
		'To the note that is open, the one the keyboard is on in the list, or all those selected.',
	'note.back': 'Through the notes you had open in this window, wherever they are.',
	'note.tree': 'In a subnotebook and in Unfiled.',
	'write.misspelling-next': 'While writing: goes to it and selects it.',
	'doc.find':
		'In a note that is open. Enter goes to the next match, Shift+Enter to the one before.',
	'doc.focus': 'In a note that is open: the note alone fills the window. Escape leaves it too.',
	'doc.read': 'In a note that is open: nothing in it can be changed until you leave it.',
	'doc.fold': 'In a note: the heading the cursor is at, or the one it is under.',
	'tab.next': 'With notes in tabs, which Settings, Preferences turns on.',
	'tab.before': 'With notes in tabs.',
	'tab.close': 'With notes in tabs. The note itself stays.',
	'go.replace': 'Shows each change first.',
	'note.fold':
		'Left folds a note with others under it, or goes to the one it is under. Right unfolds it, or goes into it.',
	'note.pick':
		'Moving, or moving to the trash, then takes all the notes selected, in one step to undo.',
	'note.move': 'The note, or all those selected.',
	'note.delete':
		'The note, or all those selected. The message that follows has Undo, and the trash keeps them for 30 days.',
	'doc.toolbar':
		"The bar over selected words, or a note's toolbar when none are selected; Escape goes back to the text.",
	'doc.comment': 'In a note: on the words selected, or with none selected, on the note as a whole.',
	'doc.image-grow': 'In notes and comments: 5 points of the width it sits in at a time.',
	'edge.resize':
		'On the edge beside them; Shift takes bigger steps, Home and End go narrowest and widest.',
	'avatar.move': 'On the picture in the cropper; Shift takes bigger steps.',
	'avatar.zoom':
		'On the picture in the cropper: plus zooms in and minus zooms out, about the middle.',
	'diagram.move': 'On a diagram shown full screen; Shift takes bigger steps.',
	'diagram.zoom':
		'On a diagram shown full screen: plus zooms in, minus zooms out, and zero fits it to the window.',
	'diagram.leave':
		"In a diagram's source, in a note: the diagram stays picked, and Enter goes back into its source.",
	'drawing.move': 'In the drawing editor, by a step of the grid; Shift moves a single pixel.',
	'drawing.edit': 'In the drawing editor. Enter again, or Escape, finishes.',
	'drawing.delete': 'In the drawing editor; lines joined to them go too.',
	'drawing.undo': 'In the drawing editor: its own changes, back to when it opened.',
	'drawing.duplicate': 'In the drawing editor.'
};
