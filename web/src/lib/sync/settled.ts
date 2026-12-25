/**
 * Settles once the server has answered every edit made here and what came of them is here.
 * The sync engine says how; apart from it, so that a field needs none.
 */
export const settled = {
	wait: (): Promise<void> => Promise.resolve(),
	/** When this window sent edits, the last few times: what was made since is not on the server. */
	sent: undefined as number[] | undefined
};
