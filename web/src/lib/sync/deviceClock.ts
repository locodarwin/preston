// The clock of this browser's edits, which all its windows share. Each window sees that
// what it writes comes after what the others wrote, and names itself in it, so no two
// edits have the same clock, even of two windows that write at the same moment.
import { uuid } from '../uuid';
import { Clock } from './hlc';

const DEVICE_KEY = 'preston.device';
const CLOCK_KEY = 'preston.clock';

const random = (length: number) => uuid().replaceAll('-', '').slice(0, length);

function deviceId(): string {
	try {
		let id = localStorage.getItem(DEVICE_KEY);
		if (!id) {
			id = random(12);
			localStorage.setItem(DEVICE_KEY, id);
		}
		return id;
	} catch {
		return random(12);
	}
}

export class DeviceClock extends Clock {
	constructor(readonly device = deviceId()) {
		super(`${device}_${random(6)}`);
	}

	override tick(now?: number, after?: string): string {
		try {
			this.observe(localStorage.getItem(CLOCK_KEY) ?? '');
		} catch {
			// Storage blocked: the windows know nothing of each other's edits.
		}
		const hlc = super.tick(now, after);
		try {
			localStorage.setItem(CLOCK_KEY, hlc);
		} catch {
			// As above, or no room.
		}
		return hlc;
	}
}

/** Whether an edit was made on a device, in any of its windows. */
export function isFrom(hlc: string | undefined, device: string): boolean {
	const node = hlc?.slice(19) ?? '';
	return node === device || node.startsWith(`${device}_`);
}
