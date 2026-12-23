// Settings' pages in their three sections: about
// you, about a library (the one the picker in the Library heading
// chooses), and
// about this Preston (Admin, for its admins). Each page has an icon, so a page never reads as a
// heading. The rail draws this; roles and the desktop app's local mode leave
// out what they cannot use, as the tabs did.
import { resolve } from '$app/paths';
import type { RailIconName } from './railIcons';
import type { Schemas } from './api/client';
import { librarySettings, type LibraryPage } from './settingsAddress';
export { librarySettings, type LibraryPage };
import { canViewMembers } from './roles';

export interface NavItem {
	label: string;
	href: string;
	/** Its icon in the rail (railIcons.ts). */
	icon: RailIconName;
	/** A library's page, for keeping to the same page when the picker changes. */
	page?: LibraryPage;
}

export interface NavGroup {
	id: 'you' | 'library' | 'preston';
	/** What the rail shows: a section's name. */
	label: string;
	/** What a screen reader hears for the list, when the label leans on the heading. */
	listLabel?: string;
	items: NavItem[];
}

export interface NavFor {
	/** The library the picker chooses, if any. */
	library: Schemas['Library'] | null;
	/** The desktop app's mode on this computer: no sign-in, nobody else, nothing leaving it. */
	local: boolean;
	instanceAdmin: boolean;
}

/** Settings' groups and their pages, for this person, library and mode. */
export function settingsNav({ library: w, local, instanceAdmin }: NavFor): NavGroup[] {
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
		{ label: 'API tokens', icon: 'tokens', href: resolve('/(app)/settings/tokens') }
	];
	const groups: NavGroup[] = [{ id: 'you', label: 'You', items: you }];
	if (w) {
		const at = (label: string, page: LibraryPage): NavItem => ({
			label,
			page,
			icon: page,
			href: librarySettings(w.id, page)
		});
		const shared = !w.isPersonal;
		groups.push({
			id: 'library',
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
