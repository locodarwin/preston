// What the commands that work anywhere do. The window's key handler and
// the command palette both run them from here. Commands on a note in the list
// are run by the list's own handler.
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { today } from '../daily/today.svelte';
import { lock } from '../lock.svelte';
import { quickNote } from '../quickNote.svelte';
import { canOrganize } from '../roles';
import { session } from '../session.svelte';
import { engine } from '../sync/engine.svelte';
import { appearance } from '../theme/appearance.svelte';
import { toasts } from '../toasts.svelte';
import { ui } from '../ui.svelte';
import { dayHref, tagHref } from '../notes';
import { way } from '../opened.svelte';
import type { CommandId } from './commands';
import { here } from './here.svelte';

export const ACTIONS: Partial<Record<CommandId, () => unknown>> = {
	palette: () => ui.open('palette'),
	search: () => ui.search(),
	// Nothing leaves this computer.
	ask: () => !session.local && ui.ask(),
	'note.quick': quickNote,
	'note.today': () => {
		today.look();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- dayHref resolves it
		return goto(dayHref(null));
	},
	// A guest makes no subnotebooks.
	'subnotebook.new': () =>
		(!session.notebook || canOrganize(session.notebook.role)) && ui.newSubnotebook(),
	'note.tag': () => here.tag?.(),
	'note.back': () => way.go(-1),
	'note.forward': () => way.go(1),
	'note.tree': () => here.tree?.(),
	help: () => ui.open('help'),
	'go.notebook': () => goto(resolve('/(app)')),
	'go.unfiled': () => goto(resolve('/(app)/unfiled')),
	'go.files': () => goto(resolve('/(app)/files')),
	'go.space': () => goto(resolve('/(app)/files/space')),
	'go.replace': () => goto(resolve('/(app)/replace')),
	'go.tidy': () => goto(resolve('/(app)/tidy')),
	// eslint-disable-next-line svelte/no-navigation-without-resolve -- tagHref resolves it
	'go.tags': () => goto(tagHref()),
	'go.archive': () => goto(resolve('/(app)/archive')),
	'go.trash': () => goto(resolve('/(app)/trash')),
	'go.help': () => goto(resolve('/(app)/help')),
	'go.settings': () => goto(resolve('/(app)/settings')),
	'go.preferences': () => goto(resolve('/(app)/settings/preferences')),
	'go.keyboard': () => goto(resolve('/(app)/settings/keyboard')),
	// With no PIN yet, where to set one.
	// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved, with the part of the page
	lock: () => lock.now() || goto(`${resolve('/(app)/settings/security')}#lock`),
	'scheme.light': () => appearance.set({ scheme: 'light' }),
	'scheme.dark': () => appearance.set({ scheme: 'dark' }),
	'scheme.system': () => appearance.set({ scheme: 'system' }),
	undo: () => engine.undo().then((done) => done && toasts.show('Undone'))
};
