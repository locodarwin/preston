// What was last asked of search, for as long as the app is open: opening it again
// goes on from there.
import type { Filter } from './match';

class Asking {
	/** The notebook it was asked of; another one starts afresh. */
	ws = '';
	words = $state('');
	filters = $state.raw<Filter[]>([]);

	clear() {
		this.words = '';
		this.filters = [];
	}
}
export const asking = new Asking();
