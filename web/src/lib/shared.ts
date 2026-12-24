// What another app on a phone shares to Preston (manifest.json, share_target), which
// arrives as the address /share?title=&text=&url=. The service worker answers that
// address itself, so what was shared does not go to the server but in a note.

export interface Given {
	title: string;
	text: string;
}

/** The longest text taken from an address; anybody can write one. */
const MOST = 100_000;

/** What was shared, as the title and text of a note; null when there is nothing. */
export function givenIn(params: Pick<URLSearchParams, 'get'>): Given | null {
	const [title, text, url] = ['title', 'text', 'url'].map((k) =>
		(params.get(k) ?? '').replace(/\r\n?/g, '\n').trim()
	);
	const name = title.replace(/\s+/g, ' ').slice(0, 200);
	// Most apps put the address in the text. Some send the title as the text too.
	const body = [text === title ? '' : text, text.includes(url) ? '' : url]
		.filter(Boolean)
		.join('\n')
		.slice(0, MOST);
	return name || body ? { title: name, text: body } : null;
}
