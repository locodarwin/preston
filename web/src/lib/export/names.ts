// What the boxes are called, without the editor they are made in (docs/extensions.ts).
export const CALLOUT_NAMES = {
	note: 'Note',
	tip: 'Tip',
	important: 'Important',
	warning: 'Warning',
	caution: 'Caution'
};
export type CalloutKind = keyof typeof CALLOUT_NAMES;

/** A name that a file can have anywhere. */
export const fileName = (s: string) =>
	s
		// eslint-disable-next-line no-control-regex
		.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 100)
		.replace(/^[. ]+|[. ]+$/g, '') || 'Notes';
