// What day it is where this person is, by the device's own zone and by a clock the server
// has set right. It changes at midnight, and when a clock that was wrong is set.
import { dayNow, untilMidnight } from './days';

/** How often it is looked at, in milliseconds: a timer sleeps with the device, and a clock can be set. */
const LOOK_EVERY = 15_000;

class Today {
	day = $state(dayNow());

	/** Looks again, now. */
	look(): string {
		const now = dayNow();
		if (now !== this.day) this.day = now;
		return now;
	}

	/** Follows it while something shows it. For an effect. */
	follow(): () => void {
		const look = () => void this.look();
		look();
		let atMidnight: ReturnType<typeof setTimeout>;
		const wait = () => {
			atMidnight = setTimeout(() => {
				look();
				wait();
			}, untilMidnight() + 20);
		};
		wait();
		const often = setInterval(look, LOOK_EVERY);
		addEventListener('focus', look);
		document.addEventListener('visibilitychange', look);
		return () => {
			clearTimeout(atMidnight);
			clearInterval(often);
			removeEventListener('focus', look);
			document.removeEventListener('visibilitychange', look);
		};
	}
}

export const today = new Today();
