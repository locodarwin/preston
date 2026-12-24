// The other windows of Preston in this browser. Signing out in one ends them all, so it asks
// each first for what only that window has, as this device had no room for it.

/** What only one window has, by ID. */
export interface OnlyThere {
	changes: string[];
	comments: string[];
}
type Message =
	| { ask: string; user: string }
	| { here: string; from: string }
	| { has: string; from: string; what: OnlyThere }
	| { agreed: string[]; user: string };

const NAME = 'preston.windows';
/** How long a window has to say that it is there, and then to say what it has. */
const HERE = 200;
const ANSWER = 4000;

const open = () => (typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(NAME));
const id = () => `${Date.now()}.${Math.random()}`;

/** What the person agreed to lose as they signed out in another window. */
const agreed = new Set<string>();
export const agreedElsewhere = (what: string) => agreed.has(what);

/** Has this window say what only it has, whenever another asks. */
export function answerOthers(user: () => string | null, mine: () => Promise<OnlyThere>) {
	const channel = open();
	if (!channel) return () => {};
	const me = id();
	channel.onmessage = async ({ data }: MessageEvent<Message>) => {
		if (!('user' in data) || data.user !== user()) return;
		if ('agreed' in data) return data.agreed.forEach((x) => agreed.add(x));
		channel.postMessage({ here: data.ask, from: me } satisfies Message);
		const what = await mine();
		channel.postMessage({ has: data.ask, from: me, what } satisfies Message);
	};
	return () => channel.close();
}

/** Has every other window save what is being typed in it, and says what only they have. */
export async function askOthers(user: string): Promise<OnlyThere> {
	const all: OnlyThere = { changes: [], comments: [] };
	const channel = open();
	if (!channel) return all;
	const ask = id();
	const waiting = new Set<string>();
	await new Promise<void>((done) => {
		let isLate = false;
		channel.onmessage = ({ data }: MessageEvent<Message>) => {
			if ('here' in data && data.here === ask) waiting.add(data.from);
			if (!('has' in data) || data.has !== ask) return;
			waiting.delete(data.from);
			all.changes.push(...data.what.changes);
			all.comments.push(...data.what.comments);
			if (isLate && !waiting.size) done();
		};
		channel.postMessage({ ask, user } satisfies Message);
		setTimeout(() => {
			isLate = true;
			if (!waiting.size) done();
		}, HERE);
		setTimeout(done, ANSWER);
	});
	channel.close();
	return all;
}

/** Tells the other windows what the person agreed to lose, so that they don't show it. */
export function tellAgreed(user: string, what: Iterable<string>) {
	const channel = open();
	channel?.postMessage({ agreed: [...what], user } satisfies Message);
	channel?.close();
}
