// The kinds of field a page has, as they are named to people.
import type { FieldKind } from '../../sync/entities';

export const KIND_LABELS: Record<FieldKind, string> = {
	short_text: 'Short text',
	long_text: 'Longer text',
	number: 'Number',
	date: 'Date in the story',
	choice: 'Choice',
	link: 'Link to a page',
	picture: 'Picture'
};

/** The kinds a page's own field can be: what a choice offers is in a template. */
export const OWN_KINDS: FieldKind[] = [
	'short_text',
	'long_text',
	'number',
	'date',
	'link',
	'picture'
];
