// Sign out, as its button does wherever it is: warns of edits not sent yet,
// forgets this device's copy and goes to the sign-in page.
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { messageOf } from './api/client';
import { folderApp } from './markdownFolder/made.svelte';
import { signOutHere, warnOfUnsent } from './signout';
import { toasts } from './toasts.svelte';

export async function leave(anyway = false): Promise<void> {
	try {
		if (!anyway && (await warnOfUnsent(() => void leave(true)))) return;
		const { hasFiles } = folderApp;
		await signOutHere();
		await goto(resolve('/(auth)/login'), { replaceState: true });
		// The device's copy is gone, and this one isn't: on a shared computer that matters.
		if (hasFiles)
			toasts.show(
				'You are signed out. The readable copies in Documents/Preston stay on this computer.',
				{ sticky: true, closable: true }
			);
	} catch (err) {
		toasts.error(messageOf(err));
	}
}
