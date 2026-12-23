// The help topics: their titles, summaries, sections and the words people
// search for. Each topic's text is a Svelte component in ./topics, loaded
// only when it is read, so none of it costs a page that shows no help.
// help/index.spec.ts holds the sections here to the headings in the files.
import type { Component } from 'svelte';
import { folderApp } from '../markdownFolder/made.svelte';

export interface Section {
	/** The heading's id in the topic, and the link's #fragment. */
	id: string;
	title: string;
	keywords?: string[];
	/** Only for the desktop app, where it keeps a Markdown folder. */
	folder?: true;
}

export interface Topic {
	slug: string;
	title: string;
	summary: string;
	keywords: string[];
	sections: Section[];
	related?: string[];
	/**
	 * Left out of the topics listed and searched, though links still open it:
	 * what it is about has no place in the navigation yet.
	 */
	unlisted?: true;
}

export const HELP: Topic[] = [
	{
		slug: 'projects',
		title: 'Writing projects',
		summary: 'Make a writing project, change its details and status, share it and archive it.',
		keywords: [
			'writing project',
			'project',
			'book',
			'novel',
			'story',
			'essay',
			'script',
			'new project',
			'library'
		],
		sections: [
			{
				id: 'making',
				title: 'Making a project',
				keywords: ['new', 'type', 'add', 'start', 'title']
			},
			{
				id: 'library',
				title: 'The library page',
				keywords: ['home', 'covers', 'list', 'resume writing', 'words']
			},
			{
				id: 'details',
				title: 'Details and status',
				keywords: ['rename', 'edit', 'author', 'color', 'cover', 'language', 'order']
			},
			{
				id: 'sharing',
				title: 'Sharing a project',
				keywords: ['guest', 'invite', 'people', 'share']
			},
			{ id: 'archiving', title: 'Archiving a project', keywords: ['archive', 'hide', 'put away'] }
		],
		related: ['contents', 'series', 'trash']
	},
	{
		slug: 'series',
		title: 'Series',
		summary: 'Group books that belong together and number them.',
		keywords: ['series', 'trilogy', 'saga', 'sequel'],
		sections: [
			{ id: 'making', title: 'Making a series', keywords: ['new', 'add'] },
			{ id: 'books', title: 'Putting books in it', keywords: ['number', 'order', 'volume'] },
			{ id: 'deleting', title: 'Deleting a series', keywords: ['trash', 'remove', 'restore'] }
		],
		related: ['projects']
	},
	{
		slug: 'contents',
		title: 'Parts, chapters and scenes',
		summary: "Add, move, rename and fold the sections in a writing project's contents.",
		keywords: ['contents', 'part', 'chapter', 'scene', 'section', 'outline', 'structure'],
		sections: [
			{
				id: 'kinds',
				title: 'What a project holds',
				keywords: ['front matter', 'back matter', 'prologue', 'epilogue', 'number', 'numbered']
			},
			{ id: 'adding', title: 'Adding a section', keywords: ['new', 'add chapter', 'add scene'] },
			{
				id: 'moving',
				title: 'Moving and renaming',
				keywords: ['drag', 'reorder', 'order', 'rename', 'title']
			},
			{
				id: 'finding',
				title: 'Folding and finding',
				keywords: ['fold', 'collapse', 'hide', 'search', 'sidebar']
			},
			{ id: 'exports', title: 'Leaving a section out', keywords: ['export', 'include', 'exclude'] }
		],
		related: ['manuscript', 'projects', 'trash', 'right-click-menus']
	},
	{
		slug: 'manuscript',
		title: 'Writing your book',
		summary:
			'The page you write on, new scenes, formatting, pictures, find and replace, focus mode.',
		keywords: ['write', 'writing', 'editor', 'text', 'manuscript', 'type', 'save', 'words'],
		sections: [
			{
				id: 'page',
				title: 'One page for the whole book',
				keywords: ['save', 'saved', 'word count', 'words', 'scroll']
			},
			{
				id: 'scenes',
				title: 'A new scene as you write',
				keywords: ['split', 'divide', 'backspace', 'slash']
			},
			{
				id: 'formatting',
				title: 'Formatting',
				keywords: [
					'bold',
					'italic',
					'underline',
					'highlight',
					'link',
					'scene break',
					'table',
					'bar'
				]
			},
			{
				id: 'typography',
				title: 'Quotes, dashes and ellipses',
				keywords: ['smart quotes', 'curly', 'em dash', 'apostrophe', 'straight']
			},
			{ id: 'pictures', title: 'Pictures', keywords: ['image', 'photo', 'paste', 'drop'] },
			{
				id: 'find',
				title: 'Find and replace',
				keywords: ['search', 'match', 'regular expression', 'pattern', 'change all']
			},
			{ id: 'focus', title: 'Focus mode', keywords: ['full screen', 'distraction', 'dim'] }
		],
		related: ['history', 'contents', 'spelling', 'exporting', 'offline-and-sync']
	},
	{
		slug: 'history',
		title: 'History and drafts',
		summary:
			'Earlier versions of a scene, named drafts of the whole book, comparing them and going back.',
		keywords: [
			'history',
			'draft',
			'drafts',
			'version',
			'versions',
			'revision',
			'snapshot',
			'backup'
		],
		sections: [
			{
				id: 'versions',
				title: 'Earlier versions of a scene',
				keywords: ['compare', 'changes', 'before', 'old', 'diff']
			},
			{
				id: 'restoring',
				title: 'Restoring a version',
				keywords: ['go back', 'bring back', 'undo', 'paragraph', 'lost words']
			},
			{
				id: 'drafts',
				title: 'Drafts of the whole book',
				keywords: ['save draft', 'name', 'note', 'freeze', 'milestone', 'rename', 'delete']
			},
			{
				id: 'comparing',
				title: 'Reading and comparing drafts',
				keywords: ['read', 'what changed', 'moved', 'renamed', 'removed', 'added']
			},
			{
				id: 'restoring-drafts',
				title: 'Going back to a draft',
				keywords: ['restore the book', 'undo restore', 'scene', 'revert']
			}
		],
		related: ['manuscript', 'contents', 'trash', 'offline-and-sync']
	},
	{
		slug: 'spelling',
		title: 'Spelling',
		summary: 'Fix misspelled words, keep names and invented words, and choose the language.',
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
				keywords: ['add', 'ignore', 'my words', 'characters', 'places']
			},
			{
				id: 'language',
				title: 'The language of a book',
				keywords: ['english', 'british', 'american', 'code']
			}
		],
		related: ['manuscript', 'projects']
	},
	{
		slug: 'exporting',
		title: 'Exporting a book',
		summary: 'Make an EPUB, a Word file, a standard manuscript or a copy to keep.',
		keywords: ['export', 'download', 'epub', 'word', 'docx', 'print', 'publish', 'backup', 'ebook'],
		sections: [
			{ id: 'making', title: 'Exporting a book', keywords: ['download', 'one chapter', 'some'] },
			{
				id: 'formats',
				title: 'Which format to choose',
				keywords: ['html', 'markdown', 'plain text', 'submission', 'agent', 'preview']
			},
			{
				id: 'options',
				title: 'What goes in the file',
				keywords: ['front matter', 'title page', 'table of contents', 'chapter numbers', 'cover']
			},
			{
				id: 'keeping',
				title: 'A copy to keep',
				keywords: ['backup', 'book file', 'zip', 'whole library', 'every project']
			}
		],
		related: ['importing', 'contents', 'desktop-app']
	},
	{
		slug: 'importing',
		title: 'Importing a book',
		summary: 'Bring in a Word file, Markdown or text, or restore a Preston book file.',
		keywords: ['import', 'word', 'docx', 'markdown', 'text file', 'upload', 'move', 'restore'],
		sections: [
			{
				id: 'book',
				title: 'Bringing in a book',
				keywords: ['new project', 'file', 'folder', 'zip']
			},
			{
				id: 'dividing',
				title: 'How it is divided',
				keywords: ['chapters', 'scenes', 'headings', 'breaks', 'split']
			},
			{ id: 'into', title: 'Adding to a project', keywords: ['add', 'existing', 'series', 'undo'] },
			{
				id: 'book-file',
				title: 'Restoring a Preston book file',
				keywords: ['backup', 'bring back', 'zip', 'another server']
			}
		],
		related: ['exporting', 'projects', 'contents']
	},
	{
		slug: 'trash',
		title: 'The trash',
		summary: 'Where deleted writing projects and sections go, and how to restore them.',
		keywords: ['trash', 'delete', 'deleted', 'restore', 'recover', 'bin'],
		sections: [
			{ id: 'what', title: 'What goes to the trash', keywords: ['30 days', 'remove'] },
			{ id: 'restoring', title: 'Restoring something', keywords: ['bring back', 'undo'] }
		],
		related: ['projects', 'contents', 'offline-and-sync']
	},
	{
		slug: 'writing',
		title: 'Writing in pages',
		summary: 'Formatting, checklists, tables, images, diagrams, drawings, boxes and Markdown.',
		keywords: [
			'notes',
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
				title: 'The toolbar in a page',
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
					'divider'
				]
			},
			{
				id: 'columns',
				title: 'Columns and foldable sections',
				keywords: ['columns', 'side by side', 'fold', 'toggle', 'collapse', 'details', 'expand']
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
			{
				id: 'drawings',
				title: 'Drawings',
				keywords: [
					'drawing',
					'draw',
					'sketch',
					'whiteboard',
					'shapes',
					'arrows',
					'flowchart',
					'org chart',
					'pen'
				]
			},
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
				id: 'type',
				title: "A page's font and size",
				keywords: ['font', 'size', 'typeface', 'serif', 'theme', 'pages']
			},
			{
				id: 'links',
				title: 'Links to pages and sections',
				keywords: ['link', '[[', 'backlinks', 'linked from', 'mention', 'rename']
			},
			{ id: 'markdown', title: 'Markdown', keywords: ['source', 'export', 'api', 'html'] }
		],
		related: ['compendium', 'offline-and-sync']
	},
	{
		slug: 'compendium',
		title: 'Compendium and notes',
		summary: "Pages for a book's or a series' people, places and plans.",
		keywords: [
			'compendium',
			'series compendium',
			'bible',
			'story bible',
			'series bible',
			'notes',
			'pages',
			'page',
			'wiki',
			'world',
			'worldbuilding',
			'character',
			'place',
			'research',
			'codex'
		],
		sections: [
			{ id: 'where', title: 'Where they are', keywords: ['tab', 'series', 'guest'] },
			{
				id: 'pages',
				title: 'Making and arranging pages',
				keywords: ['new page', 'tree', 'list', 'move', 'fold', 'subpage', 'menu']
			},
			{
				id: 'templates',
				title: 'Templates',
				keywords: ['template', 'character sheet', 'fields', 'headings', 'start from']
			},
			{
				id: 'details',
				title: 'Fields, other names and a picture',
				keywords: ['field', 'alias', 'nickname', 'also called', 'date', 'portrait']
			},
			{
				id: 'sharing',
				title: 'One compendium for several books',
				keywords: ['share', 'another book', 'spin-off', 'move into the series']
			},
			{
				id: 'writing',
				title: 'Writing',
				keywords: ['markdown', 'together', 'live', 'width', 'panel']
			},
			{
				id: 'comments',
				title: 'Comments on a page',
				keywords: ['comment', 'discuss', 'highlight', 'thread', 'resolve', 'reopen', 'review']
			},
			{
				id: 'locking',
				title: 'Locking a page',
				keywords: ['lock', 'unlock', 'locked', 'read-only', 'protect', 'freeze', 'finished']
			},
			{ id: 'history', title: 'History', keywords: ['versions', 'restore', 'changes', 'undo'] },
			{ id: 'deleting', title: 'Deleting pages', keywords: ['delete', 'trash', 'restore', 'undo'] },
			{
				id: 'finding',
				title: 'Finding and linking',
				keywords: ['search', 'palette', 'link', 'copy', '[[']
			}
		],
		related: ['writing', 'series', 'trash']
	},
	{
		slug: 'files',
		unlisted: true,
		title: 'Files',
		summary:
			"Documents, pictures and other files in folders: the library's and each project's, with versions and viewers.",
		keywords: [
			'files',
			'library files',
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
				title: "Library Files and each project's",
				keywords: ['tab', 'projects', 'guest']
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
				keywords: ['move', 'drag', 'drop', 'move to', 'project', 'guest']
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
				title: 'Attaching files to pages',
				keywords: ['attach', 'link', 'used in', 'save to files']
			},
			{ id: 'finding', title: 'Finding a file', keywords: ['search', 'name'] },
			{ id: 'offline', title: 'Offline', keywords: ['offline', 'device', 'cache'] },
			{
				id: 'room',
				title: 'Room for files',
				keywords: ['limit', 'storage', 'quota', 'admin']
			}
		],
		related: ['compendium', 'offline-and-sync']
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
				id: 'libraries',
				title: 'Switching libraries',
				keywords: ['library', 'switch', 'menu', 'link', 'settings', 'picker', 'new library']
			},
			{
				id: 'conflicts',
				title: 'Two devices or two people',
				keywords: ['conflict', 'merge', 'together', 'live', 'same time']
			},
			{
				id: 'recovered',
				title: 'Recovered text',
				keywords: ['refused', 'could not be saved', 'lost', 'copy', 'locked']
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
				id: 'by-library',
				title: 'Notifications by library',
				keywords: ['mute', 'quiet', 'library', 'nothing', 'in the app only']
			},
			{ id: 'mentions', title: 'Mentioning someone', keywords: ['@', 'comment'] }
		],
		related: ['offline-and-sync']
	},
	{
		slug: 'themes',
		title: 'Themes',
		summary:
			'Make a theme of your own: colors, fonts, corners, spacing and motion, with contrast checks; use one a library offers.',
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
				id: 'library',
				title: 'Library themes',
				keywords: [
					'library',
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
			{ id: 'search', title: 'Search', keywords: ['find', 'commands'] }
		],
		related: ['right-click-menus', 'contents']
	},
	{
		slug: 'right-click-menus',
		title: 'Right-click menus',
		summary: 'What a right-click or a held finger offers for a writing project, series or section.',
		keywords: ['right-click', 'context menu', 'menu', 'long press', 'hold'],
		sections: [
			{ id: 'menus', title: 'What a right-click does', keywords: ['where', 'project', 'series'] },
			{ id: 'sections', title: "A section's menu", keywords: ['chapter', 'scene', 'copy link'] },
			{ id: 'keys', title: 'From the keyboard', keywords: ['shift f10', 'menu key', 'keyboard'] },
			{ id: 'browser', title: "Your browser's own menu", keywords: ['inspect', 'spelling'] },
			{ id: 'phones', title: 'On a phone', keywords: ['hold', 'long press', 'touch', 'sheet'] }
		],
		related: ['touch-gestures', 'contents']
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
				title: 'Where your work lives',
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
				id: 'this-computer',
				title: 'Keeping it on this computer',
				keywords: ['local', 'backup', 'folder', 'delete', 'remove']
			},
			{
				id: 'markdown-folder',
				title: 'A Markdown copy of your projects',
				keywords: ['markdown folder', 'documents', 'files', 'copy', 'backup', 'export'],
				folder: true
			}
		],
		related: ['offline-and-sync', 'api']
	},
	{
		slug: 'api',
		title: 'API tokens',
		summary: 'Let a script or another app use Preston as you.',
		keywords: ['api', 'token', 'tokens', 'integration', 'script', 'bearer'],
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
					'libraries',
					'reach',
					'change'
				]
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
const GROUPS: HelpGroup[] = [
	{ id: 'library', title: 'Your library', topics: ['projects', 'series', 'trash'] },
	{
		id: 'writing',
		title: 'Writing',
		topics: [
			'manuscript',
			'history',
			'contents',
			'compendium',
			'writing',
			'spelling',
			'exporting',
			'importing',
			'files'
		]
	},
	{ id: 'step', title: 'Staying in step', topics: ['offline-and-sync', 'notifications'] },
	{
		id: 'yours',
		title: 'Making it yours',
		topics: ['themes', 'touch-gestures', 'right-click-menus']
	},
	{ id: 'beyond', title: 'Beyond the browser', topics: ['desktop-app', 'api'] },
	{ id: 'account', title: 'Your account', topics: ['signing-in', 'organization-sign-in'] }
];

const bySlug = new Map(HELP.map((t) => [t.slug, t]));

/** The groups as they are shown: only the topics listed. */
export const HELP_GROUPS: HelpGroup[] = GROUPS.map((g) => ({
	...g,
	topics: g.topics.filter((slug) => !bySlug.get(slug)?.unlisted)
}));

const loaders = import.meta.glob<{ default: Component }>('./topics/*.svelte');

/** The slug a topic file is for: ./topics/right-click-menus.svelte is right-click-menus. */
export const slugOf = (path: string) => path.replace(/^.*\//, '').replace(/\.svelte$/, '');

const loaderBySlug = new Map(Object.entries(loaders).map(([path, load]) => [slugOf(path), load]));

/** A topic by its slug, if there is one. */
export function topic(slug: string): Topic | undefined {
	return bySlug.get(slug);
}

/** A topic's sections, but for those about what can't be had here. */
export const sectionsOf = (t: Topic | null | undefined): Section[] =>
	(t?.sections ?? []).filter((s) => !s.folder || folderApp.known);

/** The group a topic is in. */
export function groupOf(slug: string): HelpGroup | undefined {
	return GROUPS.find((g) => g.topics.includes(slug));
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
