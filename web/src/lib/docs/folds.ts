// Opening the foldable sections around something in a note, so that what a link,
// a comment or the caret goes to is there to see. Each
// fold's node (nodeviews.ts) listens for the event. Small, so a note loads it
// without the editor.

/** The event a fold's node opens on. */
export const OPEN_FOLD = 'preston-open-fold';

/** Opens every closed fold that holds an element, and what a folded heading hides of it (headingFolds.ts). */
export function revealInFolds(el: Element | null) {
	for (let at = el?.parentElement?.closest('.fold'); at; at = at.parentElement?.closest('.fold'))
		if (!at.classList.contains('open')) at.dispatchEvent(new CustomEvent(OPEN_FOLD));
	el?.closest('.folded-away')?.dispatchEvent(new CustomEvent(OPEN_FOLD, { bubbles: true }));
}
