// Named drafts of a whole book, without a screen: freezing one on this
// device, sending it, reading and comparing drafts, and putting one back.
export * from './types';
export { bookRole, mayDeleteDrafts, mayMakeDrafts, mayReadDrafts } from './role';
export {
	bringBackDraft,
	deleteDraft,
	discardDraft,
	draftById,
	draftsInTrash,
	draftsOf,
	freezeBook,
	nextDraftName,
	renameDraft,
	retryDraft,
	setDraftNote
} from './drafts.svelte';
export { bookNow, draftSections, loadDraft } from './read';
export { compareBooks, wordsChanged } from './compare';
export { restoreBook, restoreScene } from './restore';
