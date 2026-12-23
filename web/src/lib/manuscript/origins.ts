// Where a change to a section's document comes from, as its Yjs transaction
// says. Anything else is from elsewhere: the source, or undo.

/** Typed here: the page has it already, and undo takes it back. */
export const TYPED = Symbol('typed');
/** Written here by a change to the sections, and not for the page to follow. */
export const WRITTEN = Symbol('written');
/** Written here and not on the page yet. */
export const REDRAWN = Symbol('redrawn');
