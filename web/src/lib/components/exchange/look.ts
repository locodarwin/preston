// What an import would make, in words.
import type { ImportLook } from '../../sync/exchange';

/** What is counted, by the server's names, in the order it is said. The rest comes along unsaid. */
const COUNTED: [kinds: string[], one: string, many: string][] = [
	[['subnotebook'], 'subnotebook', 'subnotebooks'],
	[['note'], 'note', 'notes'],
	[['note_attachment', 'file'], 'picture or file', 'pictures and files'],
	[['note_drawing'], 'drawing', 'drawings'],
	[['note_comment'], 'comment', 'comments'],
	[['note_template'], 'template', 'templates'],
	[['saved_search'], 'saved search', 'saved searches'],
	[['notebook_theme'], 'theme', 'themes']
];

const say = (n: number, one: string, many: string) =>
	n ? [`${n.toLocaleString('en-US')} ${n === 1 ? one : many}`] : [];

/** "2 subnotebooks, 120 notes, 14 pictures and files; 3 notes changed". */
export function lookSummary(look: Pick<ImportLook, 'new' | 'changed' | 'beside'>): string {
	const made = COUNTED.flatMap(([kinds, one, many]) =>
		say(
			kinds.reduce((sum, k) => sum + (look.new[k] ?? 0), 0),
			one,
			many
		)
	).join(', ');
	return (
		[
			...(made ? [`${made} new`] : []),
			...say(look.changed, 'note changed', 'notes changed'),
			...say(look.beside, 'note beside the one that is here', 'notes beside those that are here')
		].join('; ') || 'Nothing new'
	);
}
