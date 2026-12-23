// Stands in for SvelteKit's $app modules, which some of what the dialog uses
// asks for. This page has no other to go to.
export const goto = async () => {};
export const afterNavigate = () => {};
export const beforeNavigate = () => {};
export const resolve = (path: string) => path;
export const base = '';
export const browser = true;
export const dev = false;
export const page = { url: new URL(location.href), params: {}, state: {} };
export const navigating = { to: null };
export const updated = { current: false };
export const version = 'test';
