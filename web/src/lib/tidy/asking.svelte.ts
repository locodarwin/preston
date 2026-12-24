// Asks the server what there is to tidy while a page is open: at once, and again each
// time the server is reached after it was not.
import { untrack } from 'svelte';
import { engine } from '../sync/engine.svelte';
import { untidy, type Untidy } from './untidy';

/** For a component's script. `away` is that it didn't answer, and nothing it said is there. */
export function askServer(ws: () => string) {
	let said = $state.raw<Untidy | null>(null);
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
			untidy(at).then(
				(answer) => {
					if (over) return;
					said = answer;
					away = false;
				},
				() => {
					if (!over && !said) away = true;
				}
			);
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
