// Sign out, as its button does wherever it is: warns of edits not sent yet,
// forgets this device's copy and goes to the sign-in page.
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { messageOf } from './api/client';
import { signOutHere, warnOfUnsent, type Agreed } from './signout';
import { toasts } from './toasts.svelte';

export async function leave(agreed?: Agreed): Promise<void> {
	try {
		if (await warnOfUnsent((ids) => void leave(ids), { agreed })) return;
		await signOutHere(agreed);
		await goto(resolve('/(auth)/login'), { replaceState: true });
	} catch (err) {
		toasts.error(messageOf(err));
	}
}
