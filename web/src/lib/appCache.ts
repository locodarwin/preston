// The service worker's cache of the app itself: built files and the shell
// page, nobody's data. Named for the build, so a new version replaces it.
import { version } from '$app/env';

export const APP_CACHE = `preston-${version}`;

/** What a page without the service worker asks it: to take that page too. */
export const CLAIM = 'preston:claim';
