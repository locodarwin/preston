// What someone wrote that this device had no room to keep as they were signed out: it is
// in this page and nowhere else, so the page shows it (LeftOnPage.svelte) until they have
// copied or saved it. Small, as every page loads it.
import type { Recovered } from './store';

const ask = (e: BeforeUnloadEvent) => e.preventDefault();

class LeftOnPage {
	items = $state.raw<Recovered[]>([]);
	#waiting: (() => void)[] = [];

	show(items: Recovered[]) {
		if (!items.length) return;
		this.items = [...this.items, ...items];
		window.addEventListener('beforeunload', ask);
	}

	/** They have it, or don't want it. */
	done() {
		this.items = [];
		window.removeEventListener('beforeunload', ask);
		for (const go of this.#waiting.splice(0)) go();
	}

	/** Once nothing is shown, so the page may go. */
	seen(): Promise<void> {
		return this.items.length ? new Promise((go) => this.#waiting.push(go)) : Promise.resolve();
	}
}

export const leftOnPage = new LeftOnPage();
