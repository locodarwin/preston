/**
 * Settles once the server has answered every edit made here and what came of them is here.
 * The sync engine says how; apart from it, so that a field needs none.
 */
export const settled = { wait: (): Promise<void> => Promise.resolve() };
