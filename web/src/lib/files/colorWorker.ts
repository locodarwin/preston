// Colors a text file apart from the page, which stops waiting after a while (TextView.svelte):
// highlight.js reads some text at a cost that grows with the square of its length.
import { common, createLowlight } from 'lowlight';

const port = self as unknown as {
	onmessage: ((e: MessageEvent<{ language: string; text: string }>) => void) | null;
	postMessage(message: unknown): void;
};
port.onmessage = ({ data: { language, text } }) => {
	const all = createLowlight(common);
	port.postMessage(all.registered(language) ? all.highlight(language, text) : null);
};
