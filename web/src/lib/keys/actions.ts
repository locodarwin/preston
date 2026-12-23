// What the commands that work anywhere do. The window's key handler and
// the command palette both run them from here. Commands on a focused
// section are run by the contents' own handler.
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { canOrganize } from '../roles';
import { session } from '../session.svelte';
import { engine } from '../sync/engine.svelte';
import { appearance } from '../theme/appearance.svelte';
import { toasts } from '../toasts.svelte';
import { ui } from '../ui.svelte';
import type { CommandId } from './commands';

export const ACTIONS: Partial<Record<CommandId, () => unknown>> = {
	palette: () => ui.open('palette'),
	search: () => ui.open('palette'),
	// A guest makes no projects.
	'project.new': () => (!session.library || canOrganize(session.library.role)) && ui.newProject(),
	help: () => ui.open('help'),
	'go.library': () => goto(resolve('/(app)')),
	'go.archive': () => goto(resolve('/(app)/archive')),
	'go.trash': () => goto(resolve('/(app)/trash')),
	'go.help': () => goto(resolve('/(app)/help')),
	'go.settings': () => goto(resolve('/(app)/settings')),
	'go.preferences': () => goto(resolve('/(app)/settings/preferences')),
	'go.keyboard': () => goto(resolve('/(app)/settings/keyboard')),
	'scheme.light': () => appearance.set({ scheme: 'light' }),
	'scheme.dark': () => appearance.set({ scheme: 'dark' }),
	'scheme.system': () => appearance.set({ scheme: 'system' }),
	undo: () => engine.undo().then((done) => done && toasts.show('Undone'))
};
