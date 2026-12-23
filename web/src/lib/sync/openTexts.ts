// The texts open in an editor in this window, and the fields that save a
// moment after the last key, for the rest of the app: saving what has been typed
// before something reads the rows or the page goes. Small, and loads neither Yjs
// nor the editor.

interface OpenText {
	save: () => void;
	/** Saved when the field is left, and so only as the note or the person goes. */
	leaving?: boolean;
}

const open = new Set<OpenText>();

/** Says that a text or a field is open. Returns how to say it no longer is. */
export function openText(text: OpenText): () => void {
	open.add(text);
	return () => void open.delete(text);
}

/**
 * Puts what has been typed and not saved yet into the texts' rows. It is
 * done when it returns: call it before reading the rows, as an export does.
 * With `leaving`, fields still being written in are saved too.
 */
export function saveTyping(leaving = false) {
	for (const text of [...open]) if (leaving || !text.leaving) text.save();
}

// A page going away (a reload, a closed tab, a phone putting it aside) never gets
// to the next save. The desktop app says so too as it closes (main.rs).
if (typeof document !== 'undefined') {
	window.addEventListener('pagehide', () => saveTyping(true));
	document.addEventListener(
		'visibilitychange',
		() => document.visibilityState === 'hidden' && saveTyping(true)
	);
}
