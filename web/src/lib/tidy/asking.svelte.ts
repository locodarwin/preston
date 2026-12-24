// Asks the server something of a notebook while a page is open: at once, and again each
// time the server is reached after it was not.
import { untrack } from 'svelte';
import { engine } from '../sync/engine.svelte';

/** For a component's script. `away` is that it didn't answer, and nothing it said is there. */
export function askServer<T>(ws: () => string, ask: (ws: string) => Promise<T | null>) {
	let said = $state.raw<T | null>(null);
	let away = $state(false);
	let of = '';
	$effect(() => {
		const at = ws();
		void engine.reached;
		let over = false;
		// Only those two ask again, and not all that sending the edits looks at.
		untrack(() => {
			if (of !== at) {
				said = null;
				away = false;
				of = at;
			}
			void ask(at)
				.catch(() => null)
				.then((answer) => {
					if (over) return;
					if (answer) said = answer;
					away = !said;
				});
		});
		return () => (over = true);
	});
	return {
		get said() {
			return said;
		},

		get away() {
			return away;
		}
	};
}
