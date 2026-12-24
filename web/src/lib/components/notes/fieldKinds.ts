// The kinds of field a note has, as they are named to people.
import type { FieldKind } from '../../sync/entities';

export const KIND_LABELS: Record<FieldKind, string> = {
	short_text: 'Short text',
	long_text: 'Longer text',
	number: 'Number',
	// Written any way one likes: "early spring" is one too.
	date: 'Date in words',
	choice: 'Choice',
	link: 'Link to a note',
	picture: 'Picture'
};

/** The kinds a note's own field can be: what a choice offers is in a template. */
export const OWN_KINDS: FieldKind[] = [
	'short_text',
	'long_text',
	'number',
	'date',
	'link',
	'picture'
];
