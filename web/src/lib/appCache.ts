// The service worker's cache of the app itself: built files and the shell
// page, nobody's data. Named for the build, so a new version replaces it.
import { version } from '$app/env';
import { FILES_CACHE } from './fileCache';

export const APP_CACHE = `preston-${version}`;

/** Whether a cache is the app's, of this build or another. */
export const isAppCache = (key: string) => key.startsWith('preston-') && key !== FILES_CACHE;

/** What a page without the service worker asks it: to take that page too. */
export const CLAIM = 'preston:claim';
