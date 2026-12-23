// How much recovered text this device has for whoever is signed in, for the
// link beside the sync status. It follows every tab.
import { follow } from '../sync/follow';
import { recoveredDB } from './store';

class RecoveredCount {
	count = $state(0);

	/** Follows a person's; returns how to stop. */
	follow(user: string | undefined): () => void {
		this.count = 0;
		if (!user) return () => {};
		return follow(
			async () => recoveredDB.texts.where('user').equals(user).count(),
			(n) => (this.count = n),
			(err) => console.warn('Preston: recovered text could not be read:', err)
		);
	}
}

export const recovered = new RecoveredCount();
