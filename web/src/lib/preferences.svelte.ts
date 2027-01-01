// The user's preferences: theme (a built-in, and the custom theme in use),
// dates, keyboard shortcuts and the rest.
// The server keeps them with the user (users.settings), so they follow the
// person to every device. This device keeps a copy in localStorage, which
// the app uses before it hears from the server and while offline, along
// with which preferences were changed here and not yet saved, and for whom:
// those win over the server's copy until they are, and every other one
// follows it.
import { api, ApiError, call, type Schemas } from './api/client';
import { valid as validBinding } from './keys/chord';
import { openText } from './sync/openTexts';

export type Preferences = Schemas['Preferences'];
type Key = keyof Preferences;

export const DEFAULT_PREFERENCES: Preferences = {
	theme: 'standard',
	scheme: 'system',
	accentHue: null,
	density: 'comfortable',
	fontSize: 'm',
	weekStart: 'auto',
	dateFormat: 'auto',
	clock: 'auto',
	singleKeyShortcuts: true,
	shortcuts: {},
	customTheme: null,
	themeAnswers: [],
	noteToolbar: true,
	spellCheck: true,
	hideRead: false,
	linkTitles: false,
	voiceText: false,
	dailyTemplates: {}
};

// The choices of each preference that has a list of them, as the server
// allows them.
const CHOICES: Partial<Record<Key, readonly unknown[]>> = {
	theme: ['standard', 'calm', 'playful', 'contrast'],
	scheme: ['system', 'light', 'dark'],
	density: ['comfortable', 'dense'],
	fontSize: ['s', 'm', 'l', 'xl', 'xxl'],
	weekStart: ['auto', 'sunday', 'monday', 'saturday'],
	dateFormat: ['auto', 'month-day', 'day-month', 'iso'],
	clock: ['auto', '12', '24']
};

/** Whether a value is allowed for a preference. */
function valid(key: Key, v: unknown): boolean {
	const choices = CHOICES[key];
	if (choices) return choices.includes(v);
	switch (key) {
		case 'accentHue':
			return v === null || (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 360);
		case 'customTheme':
			// Only the shape: a theme deleted, or not loaded yet, falls back to its base.
			return v === null || (typeof v === 'string' && THEME_ID.test(v));
		case 'themeAnswers':
			return (
				Array.isArray(v) &&
				v.length <= MAX_ANSWERS &&
				v.every((x) => typeof x === 'string' && THEME_ID.test(x))
			);
		case 'singleKeyShortcuts':
		case 'noteToolbar':
		case 'spellCheck':
		case 'hideRead':
		case 'linkTitles':
		case 'voiceText':
			return typeof v === 'boolean';
		case 'dailyTemplates':
			return (
				!!v &&
				typeof v === 'object' &&
				!Array.isArray(v) &&
				Object.entries(v).every(([ws, id]) => THEME_ID.test(ws) && THEME_ID.test(String(id)))
			);
		case 'shortcuts':
			// Only the shape: parsePreferences cleans it entry by entry.
			return !!v && typeof v === 'object' && !Array.isArray(v);
	}
	return false;
}

// The suggested notebook themes answered, kept (accounts/preferences.go).
const MAX_ANSWERS = 100;

const THEME_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const MAX_SHORTCUTS = 200;
const MAX_BINDINGS = 4;
const SHORTCUT_ID = /^[a-z][a-z0-9.-]{0,47}$/;

/**
 * The shortcuts map with what the server would refuse taken out: entries
 * past 200, ids that are not ids, values that are not lists, and bindings
 * that are not bindings, repeated, or past the fourth. One bad binding
 * drops only itself, never the person's other keys; an entry left with
 * none goes, so the command has its defaults again.
 */
function cleanShortcuts(v: Record<string, unknown>): Preferences['shortcuts'] {
	const out: Preferences['shortcuts'] = {};
	let n = 0;
	for (const [id, keys] of Object.entries(v)) {
		if (n === MAX_SHORTCUTS) break;
		if (!SHORTCUT_ID.test(id) || !Array.isArray(keys)) continue;
		const good = keys.filter((b): b is string => typeof b === 'string' && validBinding(b));
		// Nothing usable left is not the same as no key: the defaults come back.
		if (keys.length && !good.length) continue;
		out[id] = [...new Set(good)].slice(0, MAX_BINDINGS);
		n++;
	}
	return out;
}

/** Preferences from anything: the defaults, with each valid value on top. */
export function parsePreferences(v: unknown): Preferences {
	const out: Record<string, unknown> = { ...DEFAULT_PREFERENCES };
	if (v && typeof v === 'object') {
		for (const key of Object.keys(DEFAULT_PREFERENCES) as Key[]) {
			const x = (v as Record<string, unknown>)[key];
			if (x !== undefined && valid(key, x)) out[key] = x;
		}
	}
	const p = out as unknown as Preferences;
	p.shortcuts = cleanShortcuts(p.shortcuts);
	return p;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const STORAGE_KEY = 'preston.preferences';

interface Stored {
	preferences: Preferences;
	unsaved: Key[];
	/** Whose unsaved changes they are; null for ones made before anyone signed in. */
	user: string | null;
}

function read(): Stored {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw) {
			const v = JSON.parse(raw) as Partial<Stored>;
			const unsaved = (v.unsaved ?? []).filter((k) => k in DEFAULT_PREFERENCES);
			const user = typeof v.user === 'string' ? v.user : null;
			return { preferences: parsePreferences(v.preferences), unsaved, user };
		}
	} catch {
		// unreadable: start from the defaults
	}
	return { preferences: { ...DEFAULT_PREFERENCES }, unsaved: [], user: null };
}

/**
 * Whether the server turned the values down, rather than failing to take
 * them for now (offline, restarting behind a proxy, busy, signed out).
 */
function refused(err: unknown): boolean {
	return err instanceof ApiError && (err.status === 400 || err.status === 422);
}

/** How long a change waits before it is saved, at most, so that a slider saves twice a second. */
const SAVE_DELAY = 500;

class PreferencesState {
	current = $state<Preferences>(DEFAULT_PREFERENCES);
	#unsaved = new Set<Key>();
	// Whose the unsaved changes are, so they never go to someone else's account.
	#owner: string | null = null;
	// The signed-in user, while connected.
	#user: string | null = null;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#saving: Promise<void> | null = null;
	#refused = false;
	// A save failed for now: wait for a reconnect or a new change rather
	// than trying again and again.
	#waiting = false;

	constructor() {
		const stored = read();
		this.current = stored.preferences;
		this.#unsaved = new Set(stored.unsaved);
		this.#owner = stored.user;
		this.#noteWritten();
		openText({ save: () => this.#leave(), leaving: true });
	}

	/**
	 * The page may be going, with what waits to be saved or is on its way: that is sent in a
	 * request that outlives the page. If the page stays, it is saved in its time all the same.
	 */
	#leave() {
		if (!this.#user || this.#waiting) return;
		this.#theirs();
		if (!this.#unsaved.size) return;
		const body = this.#those([...this.#unsaved]);
		call(api.PATCH('/me/settings/preferences', { body, keepalive: true })).catch(() => {});
	}
	#those(keys: Key[]) {
		return Object.fromEntries(keys.map((k) => [k, this.current[k]])) as Partial<Preferences>;
	}

	/** What this window last wrote down as unsaved. */
	#wrote = new Map<Key, unknown>();
	#noteWritten() {
		this.#wrote = new Map([...this.#unsaved].map((k) => [k, this.current[k]]));
	}

	/**
	 * Takes up what another window changed after this one wrote, and has not saved: that is
	 * the later choice, which this window neither sends nor writes over, but for what is
	 * `changed` in it now. Returns which those are.
	 */
	#theirs(changed: readonly Key[] = []): Key[] {
		const had = read();
		if (had.user !== this.#owner) return [];
		const theirs = had.unsaved.filter(
			(k) => !changed.includes(k) && !same(had.preferences[k], this.#wrote.get(k))
		);
		if (theirs.length)
			this.current = {
				...this.current,
				...Object.fromEntries(theirs.map((k) => [k, had.preferences[k]]))
			};
		for (const k of theirs) this.#unsaved.delete(k);
		return theirs;
	}

	#write(changed?: readonly Key[]) {
		const unsaved = [...this.#theirs(changed), ...this.#unsaved];
		try {
			const stored: Stored = {
				preferences: this.current,
				unsaved,
				user: unsaved.length ? this.#owner : null
			};
			localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
			this.#noteWritten();
		} catch {
			// private mode or storage blocked: preferences last for this visit
		}
	}

	/** Changes preferences here at once, and saves them for the user's other devices. */
	set(patch: Partial<Preferences>) {
		const next = parsePreferences({ ...this.current, ...patch });
		const changed = Object.keys(patch) as Key[];
		for (const key of changed) this.#unsaved.add(key);
		if (this.#user) this.#owner = this.#user;
		this.current = next;
		this.#waiting = false;
		this.#write(changed);
		this.#schedule();
	}

	/**
	 * Takes the server's copy, keeping what was changed here and not yet
	 * saved. Copies only from the server: a cached one may be older than
	 * what this device already has.
	 */
	adopt(server: Preferences) {
		const next = parsePreferences(server);
		for (const key of this.#unsaved) (next as Record<Key, unknown>)[key] = this.current[key];
		if (!same(next, this.current)) this.current = next;
		this.#write();
	}

	/**
	 * Starts saving for a signed-in user, adopting their preferences when
	 * they come from the server (null when the app opened offline).
	 * Changes someone else left unsaved here are dropped, never sent to
	 * this user's account.
	 */
	connect(userId: string, server: Preferences | null) {
		if (this.#owner !== null && this.#owner !== userId) this.#unsaved.clear();
		this.#user = userId;
		this.#owner = userId;
		this.#waiting = false;
		if (server) this.adopt(server);
		else this.#write();
		this.#schedule(0);
	}

	/**
	 * Stops saving, and forgets what was not saved, which belonged to the
	 * user who signed out. The look stays, for the sign-in page.
	 */
	disconnect() {
		this.#user = null;
		this.#owner = null;
		this.#waiting = false;
		this.#stopTimer();
		this.#unsaved.clear();
		this.#write();
	}

	#stopTimer() {
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	#schedule(delay = SAVE_DELAY) {
		const isWanted = !!this.#user && this.#unsaved.size > 0 && !this.#waiting;
		if (!isWanted || !delay) this.#stopTimer();
		if (!isWanted) return;
		this.#timer ??= setTimeout(() => {
			this.#timer = undefined;
			void this.save();
		}, delay);
	}

	/**
	 * Sends what changed here. Offline, or when the server cannot take it
	 * now, it stays unsaved until the next reconnect or change; a value the
	 * server refuses is dropped for the server's.
	 */
	async save(): Promise<void> {
		if (this.#saving) return this.#saving;
		this.#stopTimer();
		if (!this.#user) return;
		this.#theirs();
		if (!this.#unsaved.size) return;
		const keys = [...this.#unsaved];
		const sent = this.#those(keys);
		this.#saving = (async () => {
			try {
				const saved = await call(api.PATCH('/me/settings/preferences', { body: sent }));
				// Changed again while this was on its way: that change still counts.
				for (const k of keys) if (same(this.current[k], sent[k])) this.#unsaved.delete(k);
				this.adopt(saved);
			} catch (err) {
				if (!refused(err)) {
					this.#waiting = true;
					return;
				}
				console.warn('Preston: preferences refused:', err instanceof Error ? err.message : err);
				for (const k of keys) this.#unsaved.delete(k);
				this.#write();
				this.#refused = true;
			} finally {
				this.#saving = null;
			}
		})();
		await this.#saving;
		this.#schedule();
		if (this.#refused) {
			this.#refused = false;
			await this.refresh();
		}
	}

	/** Saves anything unsaved, then takes the server's copy: on reconnect, and when told they changed. */
	async refresh() {
		if (!this.#user) return;
		this.#waiting = false;
		// What is being changed right now goes in its own time: each save is answered with a
		// word that settings changed, and saving again at once would go round and round.
		if (this.#timer === undefined) await this.save();
		try {
			const me = await call(api.GET('/me'));
			this.adopt(me.preferences);
		} catch {
			// offline: the next reconnect tries again
		}
	}
}

export const preferences = new PreferencesState();
