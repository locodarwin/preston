// What the language model that this Preston's admin set up does for the person here, and
// which of their notebooks it may read. Asked of the server when something that needs it is
// opened, and kept until then.
import { api, call, type Schemas } from '../api/client';
import { session } from '../session.svelte';

export type About = Schemas['Asking'];

const NONE: About = {
	answers: false,
	meaning: false,
	speech: false,
	to: '',
	own: false,
	notebooks: []
};

class Asked {
	now = $state.raw<About>(NONE);
	/** Whether it is known. */
	known = $state(false);

	async load(): Promise<About> {
		this.now = await call(api.GET('/asking'));
		this.known = true;
		return this.now;
	}

	/** Loads it where there may be something, and otherwise leaves it as it was. */
	async look(): Promise<void> {
		// Nothing leaves this computer.
		if (session.local) return;
		await this.load().catch(() => {});
	}

	/** Whether a notebook may be read. */
	isOn(ws: string): boolean {
		return !!this.now.notebooks.find((n) => n.id === ws)?.on;
	}
}

export const about = new Asked();
