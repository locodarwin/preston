// The help topics: their titles, summaries, sections and the words people
// search for. Each topic's text is a Svelte component in ./topics, loaded
// only when it is read, so none of it costs a page that shows no help.
// help/index.spec.ts holds the sections here to the headings in the files.
import type { Component } from 'svelte';

export interface Section {
	/** The heading's id in the topic, and the link's #fragment. */
	id: string;
	title: string;
	keywords?: string[];
}

export interface Topic {
	slug: string;
	title: string;
	summary: string;
	keywords: string[];
	sections: Section[];
	related?: string[];
}

export const HELP: Topic[] = [
	{
		slug: 'notes',
		title: 'Notes',
		summary: 'Make notes, arrange and move them, comment on them and lock them.',
		keywords: ['note', 'notes', 'new note'],
		sections: [
			{ id: 'making', title: 'Making a note', keywords: ['new', 'add', 'start'] },
			{
				id: 'arranging',
				title: 'Arranging and moving notes',
				keywords: ['drag', 'reorder', 'order', 'tree', 'list', 'fold', 'move to', 'under', 'menu']
			},
			{
				id: 'sorting',
				title: 'Sorting and pinning',
				keywords: ['sort', 'order', 'by name', 'by date', 'newest', 'pin', 'unpin', 'top', 'first']
			},
			{
				id: 'recent',
				title: 'The notes you had open',
				keywords: ['recent', 'last opened', 'back', 'forward', 'previous', 'visited']
			},
			{
				id: 'icons',
				title: 'An icon for a note',
				keywords: ['icon', 'emoji', 'symbol', 'mark']
			},
			{
				id: 'duplicating',
				title: 'Duplicating a note',
				keywords: ['duplicate', 'copy', 'copy a note', 'clone', 'again']
			},
			{
				id: 'archiving',
				title: 'Archiving a note',
				keywords: ['archive', 'put away', 'hide', 'take out']
			},
			{
				id: 'merging',
				title: 'Merging and splitting notes',
				keywords: ['merge', 'combine', 'join', 'split', 'divide', 'headings']
			},
			{
				id: 'several',
				title: 'Several notes at once',
				keywords: [
					'select',
					'select all',
					'checkbox',
					'several',
					'multiple',
					'bulk',
					'range',
					'move',
					'delete'
				]
			},
			{
				id: 'tabs',
				title: 'Notes in tabs',
				keywords: ['tab', 'tabs', 'open several', 'switch']
			},
			{
				id: 'beside',
				title: 'Two notes side by side',
				keywords: ['beside', 'split', 'two notes', 'compare', 'pane']
			},
			{
				id: 'templates',
				title: 'Templates',
				keywords: ['template', 'meeting', 'recipe', 'trip', 'person', 'fields', 'start from']
			},
			{
				id: 'details',
				title: 'Fields, other names and a picture',
				keywords: ['field', 'alias', 'nickname', 'also called', 'date', 'portrait']
			},
			{
				id: 'writing',
				title: 'Writing',
				keywords: ['markdown', 'together', 'live', 'width', 'panel', 'save', 'saved']
			},
			{
				id: 'comments',
				title: 'Comments on a note',
				keywords: ['comment', 'discuss', 'highlight', 'thread', 'resolve', 'reopen', 'review']
			},
			{
				id: 'locking',
				title: 'Locking a note',
				keywords: ['lock', 'unlock', 'locked', 'read-only', 'protect', 'freeze', 'finished']
			},
			{ id: 'deleting', title: 'Deleting notes', keywords: ['delete', 'trash', 'restore', 'undo'] },
			{
				id: 'finding',
				title: 'Finding and linking',
				keywords: ['link', 'copy', '[[']
			}
		],
		related: ['tags', 'unfiled', 'writing', 'subnotebooks', 'history']
	},
	{
		slug: 'search',
		title: 'Search',
		summary: 'Find notes by what is in them, in every subnotebook, also offline.',
		keywords: ['search', 'find', 'look for', 'look up'],
		sections: [
			{ id: 'finding', title: 'Finding a note', keywords: ['words', 'accents', 'match'] },
			{
				id: 'narrowing',
				title: 'Narrowing it down',
				keywords: ['filter', 'chips', 'date', 'person', 'subnotebook', 'tag']
			},
			{
				id: 'typing',
				title: 'Typing filters',
				keywords: ['operators', 'exact words', 'quotes', 'without', 'minus', 'before', 'after']
			},
			{
				id: 'saved',
				title: 'Saved searches',
				keywords: ['save', 'keep', 'left pane', 'rename', 'remove', 'reorder']
			},
			{ id: 'private', title: 'What search looks in', keywords: ['privacy', 'offline', 'see'] },
			{ id: 'commands', title: 'Search and commands', keywords: ['palette', 'command'] }
		],
		related: ['tags', 'notes', 'unfiled']
	},
	{
		slug: 'ask-your-notes',
		title: 'Ask your notes',
		summary: 'Let a language model find notes by what they mean, and answer from them.',
		keywords: ['ask', 'question', 'answer', 'language model', 'meaning'],
		sections: [
			{
				id: 'on',
				title: 'Turning it on',
				keywords: ['off', 'turn on', 'allow', 'notebook', 'unfiled', 'private subnotebook']
			},
			{
				id: 'asking',
				title: 'Asking a question',
				keywords: ['answer', 'source', 'link', 'keep', 'stop', 'all notebooks']
			},
			{
				id: 'summary',
				title: 'Summing up a note',
				keywords: ['summary', 'summarize', 'long note', 'short', 'put in']
			},
			{
				id: 'close',
				title: 'Close in meaning',
				keywords: ['similar', 'like', 'find', 'search', 'other words']
			},
			{
				id: 'speech',
				title: 'Voice notes as text',
				keywords: ['voice', 'recording', 'transcribe', 'transcript', 'speech', 'audio', 'dictate']
			},
			{
				id: 'sent',
				title: 'What leaves Preston',
				keywords: ['privacy', 'sent', 'address', 'service', 'secret']
			}
		],
		related: ['search', 'unfiled']
	},
	{
		slug: 'tags',
		title: 'Tags',
		summary: 'Gather notes on one thing from all over the notebook, and rename or merge tags.',
		keywords: ['tag', 'tags', 'label', 'hashtag', 'category'],
		sections: [
			{
				id: 'adding',
				title: 'Adding a tag',
				keywords: ['new', 'add', 'remove', 'take off', 'hashtag', '#', 'capitals']
			},
			{ id: 'inside', title: 'Tags inside tags', keywords: ['nested', 'slash', 'tree', 'under'] },
			{
				id: 'several',
				title: 'Tags for several notes',
				keywords: ['select', 'multiple', 'bulk', 'all']
			},
			{
				id: 'templates',
				title: 'Tags in a template',
				keywords: ['template', 'new notes', 'start']
			},
			{ id: 'page', title: 'The tags page', keywords: ['list', 'count', 'find', 'every tag'] },
			{
				id: 'changing',
				title: 'Renaming and merging a tag',
				keywords: ['rename', 'merge', 'delete', 'take off', 'undo']
			},
			{ id: 'seeing', title: 'Who can see a tag', keywords: ['private', 'share', 'hidden'] }
		],
		related: ['notes', 'unfiled', 'subnotebooks']
	},
	{
		slug: 'daily-notes',
		title: 'Daily notes',
		summary: 'A note for each day, one key away. Only you see them.',
		keywords: ['daily notes', 'today', 'journal', 'diary', 'day', 'date'],
		sections: [
			{ id: 'today', title: "Today's note", keywords: ['midnight', 'time zone', 'two devices'] },
			{ id: 'days', title: 'Other days', keywords: ['yesterday', 'earlier', 'next', 'title'] },
			{
				id: 'template',
				title: 'A template for new days',
				keywords: ['template', 'start with', 'headings']
			},
			{
				id: 'on-this-day',
				title: 'On this day',
				keywords: ['a year ago', 'earlier years', 'anniversary']
			},
			{
				id: 'where',
				title: 'Where they are',
				keywords: ['subnotebook', 'private', 'who can see', 'rename', 'trash']
			}
		],
		related: ['unfiled', 'notes', 'subnotebooks']
	},
	{
		slug: 'unfiled',
		title: 'Unfiled',
		summary: 'Write something down now, and put it in a subnotebook later. Only you see it.',
		keywords: ['unfiled', 'quick note', 'inbox', 'capture'],
		sections: [
			{
				id: 'quick',
				title: 'Writing something down',
				keywords: ['quick note', 'new note', 'fast', 'title', 'window', 'open in full', 'save']
			},
			{
				id: 'share',
				title: 'Sharing to Preston from a phone',
				keywords: ['share', 'android', 'iphone', 'phone', 'install', 'link', 'capture', 'https']
			},
			{ id: 'what', title: 'What Unfiled is', keywords: ['inbox', 'count', 'newest'] },
			{ id: 'filing', title: 'Filing a note', keywords: ['file', 'move to', 'sort'] },
			{
				id: 'email',
				title: 'Emailing a note in',
				keywords: ['email', 'mail', 'forward', 'send', 'address', 'attachment', 'sender']
			},
			{
				id: 'private',
				title: 'Only you see it',
				keywords: ['private', 'who can see', 'secret', 'share', 'history']
			},
			{
				id: 'leaving',
				title: 'If you leave',
				keywords: ['leave', 'delete account', 'my notebook', 'removed']
			}
		],
		related: ['notes', 'subnotebooks', 'offline-and-sync']
	},
	{
		slug: 'subnotebooks',
		title: 'Subnotebooks',
		summary: 'Make a subnotebook for a subject, share it, change its details and archive it.',
		keywords: ['subnotebook', 'subnotebooks', 'notebook', 'my notebook', 'group', 'subject'],
		sections: [
			{ id: 'making', title: 'Making a subnotebook', keywords: ['new', 'add', 'start'] },
			{ id: 'notebook', title: 'The notebook page', keywords: ['home', 'list', 'order', 'count'] },
			{
				id: 'favorites',
				title: 'Favorites',
				keywords: ['favorite', 'star', 'bookmark', 'at hand', 'shortcut']
			},
			{ id: 'inside', title: 'Notes and Files', keywords: ['tab', 'tabs', 'files'] },
			{
				id: 'table',
				title: 'Notes as a table',
				keywords: ['table', 'columns', 'sort', 'filter', 'fields', 'spreadsheet', 'database']
			},
			{
				id: 'details',
				title: 'Name, color, icon and language',
				keywords: ['rename', 'edit', 'color', 'description', 'language']
			},
			{
				id: 'sharing',
				title: 'Who can see a subnotebook',
				keywords: ['guest', 'invite', 'people', 'share', 'private', 'role', 'editor', 'reader']
			},
			{
				id: 'archiving',
				title: 'Archiving a subnotebook',
				keywords: ['archive', 'hide', 'put away']
			}
		],
		related: ['notes', 'unfiled', 'files', 'trash']
	},
	{
		slug: 'history',
		title: 'History',
		summary: 'Earlier versions of a note: what changed, who wrote it, and going back.',
		keywords: ['history', 'version', 'versions', 'revision', 'snapshot'],
		sections: [
			{
				id: 'versions',
				title: 'Earlier versions of a note',
				keywords: ['compare', 'changes', 'before', 'old', 'diff', 'who wrote']
			},
			{
				id: 'naming',
				title: 'Naming a version',
				keywords: ['name', 'label', 'milestone', 'keep', 'checkpoint', 'snapshot']
			},
			{
				id: 'restoring',
				title: 'Restoring a version',
				keywords: ['go back', 'bring back', 'undo', 'paragraph', 'lost words']
			},
			{ id: 'seeing', title: 'Who can see it', keywords: ['private', 'moved', 'shared'] }
		],
		related: ['notes', 'trash', 'offline-and-sync']
	},
	{
		slug: 'spelling',
		title: 'Spelling',
		summary: 'Fix misspelled words, keep names and unusual words, and choose the language.',
		keywords: ['spelling', 'spell check', 'dictionary', 'misspelled', 'underlined', 'typo'],
		sections: [
			{
				id: 'fixing',
				title: 'Fixing a word',
				keywords: ['suggestions', 'correct', 'next misspelling', 'right-click']
			},
			{
				id: 'words',
				title: 'Names and invented words',
				keywords: ['add', 'ignore', 'my words', 'names', 'places']
			},
			{
				id: 'language',
				title: 'The language of a subnotebook',
				keywords: ['english', 'british', 'american', 'code']
			}
		],
		related: ['writing', 'subnotebooks']
	},
	{
		slug: 'import-and-export',
		title: 'Import and export',
		summary:
			'Take notes out as Markdown, web pages, PDF or Word, and bring them into any notebook.',
		keywords: [
			'import',
			'export',
			'zip',
			'markdown',
			'pdf',
			'print',
			'word',
			'docx',
			'html',
			'obsidian',
			'evernote',
			'google keep',
			'notion',
			'joplin',
			'dokuwiki',
			'mila',
			'daphne',
			'html',
			'download'
		],
		sections: [
			{
				id: 'exporting',
				title: 'Exporting',
				keywords: ['save', 'take out', 'download', 'versions']
			},
			{
				id: 'kinds',
				title: 'Web pages, PDF and Word',
				keywords: ['html', 'pdf', 'print', 'docx', 'word']
			},
			{
				id: 'inside',
				title: 'What is in the Markdown export',
				keywords: ['folders', 'preston.json', 'read']
			},
			{ id: 'importing', title: 'Importing', keywords: ['bring in', 'another notebook', 'undo'] },
			{
				id: 'from',
				title: 'From other apps',
				keywords: ['obsidian', 'evernote', 'keep', 'notion', 'joplin', 'dokuwiki', 'mila', 'daphne']
			},
			{
				id: 'updating',
				title: 'Updating notes that are there',
				keywords: ['again', 'twice', 'newer', 'merge', 'both']
			}
		],
		related: ['subnotebooks', 'files', 'trash']
	},
	{
		slug: 'trash',
		title: 'The trash',
		summary: 'Where deleted notes, files and subnotebooks go, and how to restore them.',
		keywords: ['trash', 'delete', 'deleted', 'restore', 'recover', 'bin'],
		sections: [
			{ id: 'what', title: 'What goes to the trash', keywords: ['30 days', 'remove'] },
			{ id: 'restoring', title: 'Restoring something', keywords: ['bring back', 'undo'] }
		],
		related: ['notes', 'subnotebooks', 'offline-and-sync']
	},
	{
		slug: 'tidy',
		title: 'Tidy',
		summary: 'Finding links that lead nowhere, missing files and empty notes.',
		keywords: ['tidy', 'clean', 'broken', 'lost', 'dead links', 'missing', 'empty'],
		sections: [
			{ id: 'lost', title: 'Lost links and files', keywords: ['broken link', 'missing picture'] },
			{ id: 'empty', title: 'Empty notes', keywords: ['blank', 'untitled', 'trash', 'undo'] }
		],
		related: ['trash', 'files', 'notes']
	},
	{
		slug: 'drawings',
		title: 'Drawings',
		summary: 'Draw shapes, arrows and curves in a note, with layers and groups.',
		keywords: ['drawing', 'draw', 'sketch', 'whiteboard', 'shapes', 'svg', 'picture'],
		sections: [
			{ id: 'making', title: 'Making a drawing', keywords: ['new', 'insert', 'start'] },
			{
				id: 'shapes',
				title: 'Shapes and lines',
				keywords: ['box', 'arrow', 'arrows', 'connect', 'join', 'pen', 'flowchart', 'star']
			},
			{
				id: 'curves',
				title: 'Curves and their points',
				keywords: ['curve', 'path', 'point', 'points', 'handle', 'bezier', 'smooth', 'corner']
			},
			{
				id: 'placing',
				title: 'Placing, sizing and turning',
				keywords: ['rotate', 'align', 'line up', 'space', 'snap', 'grid', 'resize', 'exact']
			},
			{
				id: 'looks',
				title: 'Colors and text',
				keywords: ['fill', 'line', 'dashes', 'see-through', 'transparent', 'font', 'bold']
			},
			{ id: 'groups', title: 'Groups', keywords: ['group', 'ungroup', 'together'] },
			{
				id: 'layers',
				title: 'Layers',
				keywords: ['layer', 'hide', 'lock', 'order', 'front', 'back']
			},
			{
				id: 'saving',
				title: 'Saving as SVG or PNG',
				keywords: ['export', 'download', 'save as', 'png', 'svg', 'file']
			},
			{
				id: 'opening',
				title: 'Opening an SVG file',
				keywords: ['import', 'open', 'svg', 'inkscape', 'illustrator', 'script', 'removed']
			},
			{ id: 'keys', title: 'Without a mouse', keywords: ['keyboard', 'keys', 'screen reader'] }
		],
		related: ['writing', 'themes', 'offline-and-sync']
	},
	{
		slug: 'writing',
		title: 'Writing in notes',
		summary: 'Formatting, checklists, tables, images, diagrams, drawings, boxes and Markdown.',
		keywords: [
			'write',
			'writing',
			'editor',
			'format',
			'formatting',
			'markdown',
			'bold',
			'table',
			'checklist',
			'image',
			'picture',
			'code',
			'callout',
			'box'
		],
		sections: [
			{
				id: 'formatting',
				title: 'Formatting',
				keywords: ['bold', 'italic', 'link', 'heading', 'bar', 'highlight', 'font', 'size']
			},
			{
				id: 'toolbar',
				title: 'The toolbar in a note',
				keywords: ['toolbar', 'insert', 'buttons', 'diagram', 'svg', 'hide']
			},
			{
				id: 'blocks',
				title: 'Lists, tables and more',
				keywords: [
					'slash',
					'checklist',
					'table',
					'code',
					'quote',
					'note',
					'tip',
					'warning',
					'divider',
					'emoji',
					'smiley',
					'sort',
					'sum',
					'total',
					'add up'
				]
			},
			{
				id: 'voice',
				title: 'Voice notes and audio files',
				keywords: [
					'record',
					'voice',
					'audio',
					'sound',
					'microphone',
					'mp3',
					'dictate',
					'play',
					'speed'
				]
			},
			{
				id: 'columns',
				title: 'Columns and foldable sections',
				keywords: ['columns', 'side by side', 'fold', 'toggle', 'collapse', 'details', 'expand']
			},
			{
				id: 'folding',
				title: 'Folding under a heading',
				keywords: ['fold', 'collapse', 'hide', 'heading', 'section', 'arrow']
			},
			{
				id: 'find',
				title: 'Find and replace',
				keywords: ['find', 'replace', 'search in a note', 'change every', 'whole words']
			},
			{
				id: 'replace',
				title: 'Find and replace in many notes',
				keywords: ['replace', 'change every', 'all notes', 'bulk', 'rename']
			},
			{
				id: 'views',
				title: 'Reading view, focus mode and word count',
				keywords: [
					'read',
					'read-only',
					'focus',
					'full screen',
					'distraction',
					'count',
					'words',
					'letters',
					'characters'
				]
			},
			{
				id: 'math',
				title: 'Math',
				keywords: ['math', 'latex', 'tex', 'formula', 'equation', 'dollar']
			},
			{
				id: 'diagrams',
				title: 'Diagrams',
				keywords: [
					'diagram',
					'mermaid',
					'flowchart',
					'sequence',
					'org chart',
					'architecture',
					'mind map',
					'gantt',
					'pie'
				]
			},
			{ id: 'drawings', title: 'Drawings', keywords: ['drawing', 'draw', 'whiteboard'] },
			{
				id: 'images',
				title: 'Images',
				keywords: [
					'picture',
					'photo',
					'upload',
					'attachment',
					'caption',
					'size',
					'resize',
					'width',
					'float',
					'paste',
					'screenshot',
					'link',
					'files',
					'handles',
					'drag',
					'as it is',
					'comment'
				]
			},
			{
				id: 'web-links',
				title: 'Links to web pages',
				keywords: ['link', 'address', 'url', 'website', 'page title', 'paste']
			},
			{
				id: 'type',
				title: "A note's font and size",
				keywords: ['font', 'size', 'typeface', 'serif', 'theme']
			},
			{
				id: 'links',
				title: 'Links to notes',
				keywords: [
					'link',
					'[[',
					'backlinks',
					'linked from',
					'mention',
					'unlinked',
					'link all',
					'rename',
					'preview',
					'hover',
					'paragraph'
				]
			},
			{
				id: 'shown',
				title: 'A note inside another note',
				keywords: ['embed', 'include', 'show a note', 'inside', 'frame']
			},
			{ id: 'markdown', title: 'Markdown', keywords: ['source', 'api', 'html'] }
		],
		related: ['notes', 'spelling']
	},
	{
		slug: 'files',
		title: 'Files',
		summary:
			"Documents, pictures and other files in folders: the notebook's and each subnotebook's, with versions and viewers.",
		keywords: [
			'files',
			'notebook files',
			'folders',
			'documents',
			'upload',
			'pdf',
			'word',
			'excel',
			'pictures',
			'repository'
		],
		sections: [
			{
				id: 'where',
				title: "Notebook Files and each subnotebook's",
				keywords: ['tab', 'subnotebooks', 'guest']
			},
			{
				id: 'uploading',
				title: 'Uploading',
				keywords: ['drop', 'drag', 'folder', 'photo', 'taken', 'name']
			},
			{
				id: 'folders',
				title: 'Folders, menus and deleting',
				keywords: ['new folder', 'rename', 'delete', 'trash', 'select', 'right-click', 'menu']
			},
			{
				id: 'moving',
				title: 'Moving files and folders',
				keywords: ['move', 'drag', 'drop', 'move to', 'subnotebook', 'guest']
			},
			{
				id: 'viewing',
				title: 'Opening a file',
				keywords: ['pdf', 'image', 'video', 'viewer']
			},
			{
				id: 'editing',
				title: 'Editing and versions',
				keywords: [
					'edit',
					'markdown',
					'text',
					'version',
					'replace',
					'prune',
					'delete versions',
					'select'
				]
			},
			{
				id: 'checking-out',
				title: 'Checking a file out',
				keywords: [
					'check out',
					'check in',
					'checked out',
					'lock',
					'word',
					'excel',
					'release',
					'reminder',
					'overwrite'
				]
			},
			{
				id: 'attaching',
				title: 'Attaching files to notes',
				keywords: ['attach', 'link', 'used in', 'save to files']
			},
			{ id: 'finding', title: 'Finding a file', keywords: ['search', 'name'] },
			{ id: 'offline', title: 'Offline', keywords: ['offline', 'device', 'cache'] },
			{
				id: 'room',
				title: 'Room for files',
				keywords: ['limit', 'storage', 'quota', 'admin', 'largest', 'unused', 'old versions']
			}
		],
		related: ['notes', 'offline-and-sync']
	},
	{
		slug: 'offline-and-sync',
		title: 'Offline and sync',
		summary: 'What the sync dot means, writing without a connection, undo and new versions.',
		keywords: ['offline', 'sync', 'connection', 'pending', 'undo', 'update', 'reload'],
		sections: [
			{ id: 'dot', title: 'The sync dot', keywords: ['pending', 'syncing', 'synced'] },
			{ id: 'offline', title: 'Working offline', keywords: ['connection', 'airplane', 'device'] },
			{
				id: 'https',
				title: 'What needs HTTPS',
				keywords: ['http', 'secure', 'address', 'passkey', 'needs a connection', 'reload']
			},
			{
				id: 'notebooks',
				title: 'Switching notebooks',
				keywords: ['notebook', 'switch', 'menu', 'link', 'settings', 'picker', 'new notebook']
			},
			{
				id: 'conflicts',
				title: 'Two devices or two people',
				keywords: ['conflict', 'merge', 'together', 'live', 'same time']
			},
			{
				id: 'recovered',
				title: 'Recovered text',
				keywords: ['refused', 'could not be saved', 'lost', 'copy', 'locked', 'moved away']
			},
			{
				id: 'restored',
				title: 'When the server was restored from a backup',
				keywords: ['backup', 'restore', 'older', 'lost', 'signed out', 'no room', '30 days']
			},
			{ id: 'undo', title: 'Undo', keywords: ['undo', 'mistake', 'trash', 'restore'] },
			{ id: 'updates', title: 'New versions', keywords: ['update', 'reload', 'version'] }
		],
		related: ['trash', 'desktop-app']
	},
	{
		slug: 'notifications',
		title: 'Notifications',
		summary: 'Choose what Preston tells you about, in the app and by email.',
		keywords: ['notification', 'bell', 'email', 'alert', 'mention'],
		sections: [
			{
				id: 'channels',
				title: 'Where notifications go',
				keywords: ['email', 'settings', 'kinds', 'clear', 'clear all']
			},
			{
				id: 'hide-read',
				title: 'Hiding read notifications',
				keywords: ['read', 'unread', 'hide', 'filter']
			},
			{
				id: 'by-notebook',
				title: 'Notifications by notebook',
				keywords: ['mute', 'quiet', 'notebook', 'nothing', 'in the app only']
			},
			{ id: 'mentions', title: 'Mentioning someone', keywords: ['@', 'comment'] }
		],
		related: ['offline-and-sync']
	},
	{
		slug: 'themes',
		title: 'Themes',
		summary:
			'Make a theme of your own: colors, fonts, corners, spacing and motion, with contrast checks; use one a notebook offers.',
		keywords: [
			'theme',
			'color',
			'appearance',
			'dark',
			'dark mode',
			'light',
			'font',
			'custom',
			'look',
			'theme editor'
		],
		sections: [
			{
				id: 'choosing',
				title: 'Choosing a theme',
				keywords: ['preferences', 'switch', 'standard', 'dark mode', 'density', 'font size']
			},
			{
				id: 'omarchy',
				title: 'Themes from Omarchy',
				keywords: ['omarchy', 'tokyo night', 'catppuccin', 'gruvbox', 'nord', 'rose pine']
			},
			{ id: 'making', title: 'Making a theme', keywords: ['new', 'customize', 'copy', 'aaa'] },
			{
				id: 'editing',
				title: 'Editing a theme',
				keywords: ['theme editor', 'editor', 'accent', 'hue', 'hex', 'preview', 'scheme', 'font']
			},
			{ id: 'undo', title: 'Undo and resets', keywords: ['undo', 'redo', 'reset', 'revert'] },
			{
				id: 'contrast',
				title: 'Contrast and Fix',
				keywords: ['contrast', 'fix', 'readable', 'aa']
			},
			{ id: 'sharing', title: 'Sharing themes', keywords: ['export', 'import', 'file', 'share'] },
			{
				id: 'notebook',
				title: 'Notebook themes',
				keywords: [
					'notebook',
					'team',
					'publish',
					'suggest',
					'suggestion',
					'admin',
					'unpublish',
					'settings'
				]
			}
		],
		related: ['offline-and-sync']
	},
	{
		slug: 'touch-gestures',
		title: 'On a phone',
		summary: 'Find your way around on a phone, and hold for a menu.',
		keywords: ['phone', 'tablet', 'touch', 'gesture', 'mobile'],
		sections: [
			{
				id: 'getting-around',
				title: 'Getting around on a phone',
				keywords: ['mobile', 'tabs', 'tab bar', 'navigation', 'sidebar']
			},
			{ id: 'menus', title: 'Hold for a menu', keywords: ['long press', 'hold'] },
			{ id: 'search', title: 'Search on a phone', keywords: ['find', 'commands'] }
		],
		related: ['right-click-menus', 'notes']
	},
	{
		slug: 'right-click-menus',
		title: 'Right-click menus',
		summary: 'What a right-click or a held finger offers for a subnotebook, a note or a file.',
		keywords: ['right-click', 'context menu', 'menu', 'long press', 'hold'],
		sections: [
			{ id: 'menus', title: 'What a right-click does', keywords: ['where', 'subnotebook', 'file'] },
			{ id: 'notes', title: "A note's menu", keywords: ['rename', 'copy link'] },
			{ id: 'keys', title: 'From the keyboard', keywords: ['shift f10', 'menu key', 'keyboard'] },
			{ id: 'browser', title: "Your browser's own menu", keywords: ['inspect', 'spelling'] },
			{ id: 'phones', title: 'On a phone', keywords: ['hold', 'long press', 'touch', 'sheet'] }
		],
		related: ['touch-gestures', 'notes']
	},
	{
		slug: 'desktop-app',
		title: 'The desktop app',
		summary: 'Preston in a window of its own, connected to a server or kept on this computer.',
		keywords: [
			'desktop',
			'app',
			'windows',
			'linux',
			'appimage',
			'install',
			'local',
			'offline',
			'computer'
		],
		sections: [
			{
				id: 'places',
				title: 'Where your notes are kept',
				keywords: [
					'server',
					'computer',
					'local',
					'switch',
					'menu',
					'places',
					'choose a place',
					'rename'
				]
			},
			{
				id: 'signing-in',
				title: 'Signing in to a server',
				keywords: ['browser', 'passkey', 'sign in']
			},
			{
				id: 'quick-note',
				title: 'A quick note from any program',
				keywords: ['shortcut', 'global', 'system', 'wayland', 'x11', 'keys', 'command']
			},
			{
				id: 'note-window',
				title: 'A note in its own window',
				keywords: ['window', 'on top', 'pin', 'sticky', 'float', 'always on top', 'pop out']
			},
			{
				id: 'closing',
				title: 'Closing the window',
				keywords: ['tray', 'icon', 'background', 'quit', 'close', 'running']
			},
			{
				id: 'copy',
				title: 'A copy to read without Preston',
				keywords: ['markdown', 'folder', 'files', 'documents', 'copy', 'export']
			},
			{
				id: 'this-computer',
				title: 'Keeping it on this computer',
				keywords: ['local', 'backup', 'folder', 'delete', 'remove']
			},
			{
				id: 'move',
				title: 'Moving to a server',
				keywords: ['move', 'server', 'transfer', 'migrate', 'upload', 'set aside']
			}
		],
		related: ['offline-and-sync', 'api']
	},
	{
		slug: 'api',
		title: 'API tokens and bots',
		summary: 'Let a script or an agent work in Preston, and undo what it did.',
		keywords: [
			'api',
			'token',
			'tokens',
			'integration',
			'script',
			'bearer',
			'agent',
			'mcp',
			'bot',
			'bots'
		],
		sections: [
			{
				id: 'tokens',
				title: 'API tokens',
				keywords: [
					'bearer',
					'revoke',
					'expire',
					'expires',
					'read only',
					'notebooks',
					'reach',
					'change'
				]
			},
			{
				id: 'agents',
				title: 'An agent',
				keywords: ['mcp', 'assistant', 'tools', 'server', 'connect']
			},
			{
				id: 'bots',
				title: 'A bot',
				keywords: ['bots', 'picture', 'name', 'switch off', 'places']
			},
			{
				id: 'undo',
				title: 'Undoing what an agent did',
				keywords: ['undo', 'back', 'revert', 'run', 'bot']
			},
			{
				id: 'this-computer',
				title: 'Programs on this computer',
				keywords: ['desktop', 'local', 'address', 'port', 'script', '127.0.0.1']
			}
		],
		related: ['desktop-app', 'signing-in']
	},
	{
		slug: 'rules',
		title: 'Rules',
		summary: 'Have notes moved, tagged or pinned by themselves.',
		keywords: ['rule', 'automatic', 'automation', 'by itself'],
		sections: [
			{ id: 'make', title: 'Making a rule', keywords: ['tag', 'template', 'move', 'pin'] },
			{ id: 'works', title: 'How rules work', keywords: ['offline', 'loop', 'others', 'bots'] },
			{ id: 'undo', title: 'Undoing what a rule did', keywords: ['undo', 'back', 'switch off'] }
		],
		related: ['tags', 'api']
	},
	{
		slug: 'signing-in',
		title: 'Signing in and your second step',
		summary:
			'A code from an authenticator app, a security key, a passkey or a recovery code after the email link, and what admins can require.',
		keywords: [
			'sign in',
			'second step',
			'two-factor',
			'2fa',
			'mfa',
			'authenticator',
			'totp',
			'code',
			'microsoft authenticator',
			'google authenticator',
			'recovery',
			'passkey',
			'security key',
			'yubikey',
			'security'
		],
		sections: [
			{
				id: 'second-step',
				title: 'A second step after the email link',
				keywords: ['two-factor', '2fa', 'mfa', 'passkey']
			},
			{
				id: 'authenticator',
				title: 'Adding an authenticator app',
				keywords: ['qr', 'scan', 'key', 'microsoft', 'google', '1password', 'totp']
			},
			{
				id: 'security-key',
				title: 'Adding a security key',
				keywords: ['yubikey', 'security key', 'webauthn', 'fido', 'touch', 'usb', 'nfc']
			},
			{
				id: 'using-it',
				title: 'Signing in with it',
				keywords: ['code', 'six digits', 'passkey', 'clock', 'tries']
			},
			{
				id: 'app-code',
				title: 'Signing in with your app, no email',
				keywords: ['code', 'no email', 'without email', 'authenticator', 'totp', 'six digits']
			},
			{
				id: 'recovery',
				title: 'Recovery codes',
				keywords: ['backup codes', 'lost', 'print', 'download', 'new codes']
			},
			{
				id: 'lost',
				title: 'If you lose your phone',
				keywords: ['lost', 'phone stolen', 'reset', 'locked out', 'admin']
			},
			{
				id: 'required',
				title: 'When your Preston requires one',
				keywords: ['required', 'days', 'reminder', 'admin', 'everyone']
			},
			{
				id: 'admins',
				title: 'For admins',
				keywords: ['require', 'reset', 'remind', 'server', 'command']
			}
		],
		related: ['organization-sign-in', 'desktop-app', 'api']
	},
	{
		slug: 'locking',
		title: 'Locking Preston on a device',
		summary: 'A PIN that covers Preston on a phone or a shared computer after a while unused.',
		keywords: ['lock', 'pin', 'privacy', 'shared computer', 'phone', 'timeout', 'hide'],
		sections: [
			{
				id: 'pin',
				title: 'Locking Preston with a PIN',
				keywords: ['set', 'minutes', 'never', 'lock now', 'unused', 'idle']
			},
			{ id: 'hides', title: 'What it does not do', keywords: ['encrypt', 'encryption', 'safe'] },
			{
				id: 'fingerprint',
				title: 'Fingerprint or face',
				keywords: ['touch id', 'face id', 'windows hello', 'https', 'biometric']
			},
			{
				id: 'forgotten',
				title: 'If you forget the PIN',
				keywords: ['forgot', 'reset', 'locked out', 'sign in again']
			}
		],
		related: ['signing-in', 'offline-and-sync']
	},
	{
		slug: 'organization-sign-in',
		title: 'Signing in with your organization',
		summary: 'Okta, Microsoft Entra ID, Google Workspace or Authentik: one button to sign in.',
		keywords: [
			'okta',
			'entra',
			'azure',
			'google workspace',
			'authentik',
			'openid connect',
			'oidc',
			'sso',
			'single sign-on',
			'organization',
			'sign in'
		],
		sections: [
			{
				id: 'signing-in',
				title: 'Signing in with your organization',
				keywords: ['button', 'invite', 'desktop']
			},
			{
				id: 'email-link',
				title: 'Addresses at your organization',
				keywords: ['email link', 'domain', 'guests']
			},
			{
				id: 'linked',
				title: 'Your account there',
				keywords: ['link', 'unlink', 'subject', 'refused', 'another account', 'address']
			},
			{
				id: 'setting-up',
				title: 'Setting it up',
				keywords: ['admin', 'issuer', 'client id', 'secret', 'try signing in', 'redirect']
			},
			{
				id: 'turning-off',
				title: 'Turning it off',
				keywords: ['off', 'locked out', 'command', 'server']
			}
		],
		related: ['signing-in', 'desktop-app']
	}
];

export interface HelpGroup {
	id: string;
	title: string;
	topics: string[];
}

/** How Help lays out its topics; going through them in order is its reading order. */
export const HELP_GROUPS: HelpGroup[] = [
	{
		id: 'notes',
		title: 'Your notes',
		topics: [
			'notes',
			'unfiled',
			'daily-notes',
			'tags',
			'rules',
			'search',
			'ask-your-notes',
			'subnotebooks',
			'files'
		]
	},
	{
		id: 'writing',
		title: 'Writing',
		topics: ['writing', 'drawings', 'spelling', 'history', 'trash', 'tidy']
	},
	{ id: 'step', title: 'Staying in step', topics: ['offline-and-sync', 'notifications'] },
	{
		id: 'yours',
		title: 'Making it yours',
		topics: ['themes', 'touch-gestures', 'right-click-menus']
	},
	{
		id: 'beyond',
		title: 'Beyond the browser',
		topics: ['import-and-export', 'desktop-app', 'api']
	},
	{
		id: 'account',
		title: 'Your account',
		topics: ['signing-in', 'locking', 'organization-sign-in']
	}
];

const bySlug = new Map(HELP.map((t) => [t.slug, t]));

const loaders = import.meta.glob<{ default: Component }>('./topics/*.svelte');

/** The slug a topic file is for: ./topics/right-click-menus.svelte is right-click-menus. */
export const slugOf = (path: string) => path.replace(/^.*\//, '').replace(/\.svelte$/, '');

const loaderBySlug = new Map(Object.entries(loaders).map(([path, load]) => [slugOf(path), load]));

/** A topic by its slug, if there is one. */
export function topic(slug: string): Topic | undefined {
	return bySlug.get(slug);
}

/** The group a topic is in. */
export function groupOf(slug: string): HelpGroup | undefined {
	return HELP_GROUPS.find((g) => g.topics.includes(slug));
}

/** The topics before and after one, in reading order. */
export function neighbors(slug: string): { previous?: Topic; next?: Topic } {
	const order = HELP_GROUPS.flatMap((g) => g.topics);
	const at = order.indexOf(slug);
	if (at < 0) return {};
	return { previous: topic(order[at - 1]), next: topic(order[at + 1]) };
}

/** Loads a topic's text; undefined for a slug that names none. */
export async function loadTopic(slug: string): Promise<Component | undefined> {
	const load = bySlug.has(slug) ? loaderBySlug.get(slug) : undefined;
	return load ? (await load()).default : undefined;
}

/** The slugs of the topic files there are, for the tests. */
export const topicFiles = () => [...loaderBySlug.keys()];
