// Settings' pages in their three sections: about
// you, about a notebook (the one the picker in the Notebook heading
// chooses), and
// about this Preston (Admin, for its admins). Each page has an icon, so a page never reads as a
// heading. The rail draws this; roles and the desktop app's local mode leave
// out what they cannot use, as the tabs did.
import { resolve } from '$app/paths';
import type { RailIconName } from './railIcons';
import type { Schemas } from './api/client';
import { notebookSettings, type NotebookPage } from './settingsAddress';
export { notebookSettings, type NotebookPage };
import { canViewMembers } from './roles';

export interface NavItem {
	label: string;
	href: string;
	/** Its icon in the rail (railIcons.ts). */
	icon: RailIconName;
	/** A notebook's page, for keeping to the same page when the picker changes. */
	page?: NotebookPage;
}

export interface NavGroup {
	id: 'you' | 'notebook' | 'preston';
	/** What the rail shows: a section's name. */
	label: string;
	/** What a screen reader hears for the list, when the label leans on the heading. */
	listLabel?: string;
	items: NavItem[];
}

export interface NavFor {
	/** The notebook the picker chooses, if any. */
	notebook: Schemas['Notebook'] | null;
	/** The desktop app's mode on this computer: no sign-in, nobody else, nothing leaving it. */
	local: boolean;
	instanceAdmin: boolean;
	/** Whether this is the desktop app's window. */
	desktop?: boolean;
}

/** Settings' groups and their pages, for this person, notebook and mode. */
export function settingsNav({ notebook: w, local, instanceAdmin, desktop }: NavFor): NavGroup[] {
	const you: NavItem[] = [
		{ label: 'Profile', icon: 'profile', href: resolve('/(app)/settings/profile') },
		{ label: 'Appearance', icon: 'appearance', href: resolve('/(app)/settings/appearance') },
		{ label: 'Preferences', icon: 'preferences', href: resolve('/(app)/settings/preferences') },
		{ label: 'Keyboard', icon: 'keyboard', href: resolve('/(app)/settings/keyboard') },
		{
			label: 'Notifications',
			icon: 'notifications',
			href: resolve('/(app)/settings/notifications')
		},
		// On this computer, Security is its Recent activity alone: tokens made
		// and revoked, for a program working there.
		{ label: 'Security', icon: 'security', href: resolve('/(app)/settings/security') },
		{ label: 'API tokens', icon: 'tokens', href: resolve('/(app)/settings/tokens') },
		{ label: 'Bots', icon: 'bots', href: resolve('/(app)/settings/bots') },
		{ label: 'Rules', icon: 'rules', href: resolve('/(app)/settings/rules') },
		// Nothing leaves this computer, and nobody emails it.
		...(local
			? []
			: [
					{
						label: 'Ask your notes',
						icon: 'asking' as const,
						href: resolve('/(app)/settings/asking')
					},
					{
						label: 'Email to notes',
						icon: 'email' as const,
						href: resolve('/(app)/settings/email')
					}
				]),
		...(desktop
			? [{ label: 'Desktop app', icon: 'app' as const, href: resolve('/(app)/settings/app') }]
			: [])
	];
	const groups: NavGroup[] = [{ id: 'you', label: 'You', items: you }];
	if (w) {
		const at = (label: string, page: NotebookPage): NavItem => ({
			label,
			page,
			icon: page,
			href: notebookSettings(w.id, page)
		});
		const shared = !w.isPersonal;
		groups.push({
			id: 'notebook',
			label: 'Notebook',
			listLabel: w.name,
			items: [
				at('General', 'general'),
				...(shared && canViewMembers(w.role) ? [at('People', 'people')] : []),
				...(shared ? [at('Notebook themes', 'themes')] : [])
			]
		});
	}
	if (instanceAdmin && !local)
		groups.push({
			id: 'preston',
			label: 'This Preston',
			items: [{ label: 'Admin', icon: 'admin', href: resolve('/(app)/settings/admin') }]
		});
	return groups;
}
