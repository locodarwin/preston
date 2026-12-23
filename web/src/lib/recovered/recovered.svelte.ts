// How much recovered text this device has for whoever is signed in, for the
// link beside the sync status. It follows every tab.
import { liveQuery } from 'dexie';
import { recoveredDB } from './store';

class RecoveredCount {
	count = $state(0);

	/** Follows a person's; returns how to stop. */
	follow(user: string | undefined): () => void {
		this.count = 0;
		if (!user) return () => {};
		const sub = liveQuery(() => recoveredDB.texts.where('user').equals(user).count()).subscribe({
			next: (n) => (this.count = n),
			error: (err) => console.warn('Preston: recovered text could not be read:', err)
		});
		return () => sub.unsubscribe();
	}
}

export const recovered = new RecoveredCount();
