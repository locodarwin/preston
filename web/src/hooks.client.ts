import type { HandleClientError } from '@sveltejs/kit/hooks';
import { isPartError, NEEDS_CONNECTION } from '#lib/part.js';

/** What the error page (routes/+error.svelte) says of a page that could not be shown. */
export const handleError: HandleClientError = ({ error }) => {
	console.error(error);
	if (isPartError(error)) return { message: NEEDS_CONNECTION };
};
