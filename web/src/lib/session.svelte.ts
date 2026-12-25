// Who is signed in, and which notebook they are looking at. Loaded by the
// app layout before anything renders.
import { api, ApiError, call, type Role, type User, type Notebook } from './api/client';
import { early, forgetEarly } from './api/early';
import { saysNobody } from './owner';
import { deviceClock, deviceDateOrder, deviceWeekStart } from './dates';
import { pictures } from './pictures.svelte';
import { preferences } from './preferences.svelte';
import { themes } from './theme/themes.svelte';
import { notebookThemes } from './theme/notebookThemes.svelte';

export const NOTEBOOK_KEY = 'preston.notebook';
// The last known user and notebooks, so the app opens with no network.
// Forgotten on sign-out along with everything else on the device.
const CACHE_KEY = 'preston.session';

interface Cached {
	user: User;
	passkeys: boolean;
	notebooks: Notebook[];
}

function readCache(): Cached | null {
	try {
		return JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null');
	} catch {
		return null;
	}
}

function writeCache(c: Cached | null) {
	try {
		if (c) localStorage.setItem(CACHE_KEY, JSON.stringify(c));
		else localStorage.removeItem(CACHE_KEY);
	} catch {
		// the app still works online
	}
}

// What this device last told the server about its time zone and how it
// writes dates, so it is said again only when it changes.
const REPORTED_KEY = 'preston.reported';

function readReported(): string | null {
	try {
		return localStorage.getItem(REPORTED_KEY);
	} catch {
		return null;
	}
}

function writeReported(v: string | null) {
	try {
		if (v) localStorage.setItem(REPORTED_KEY, v);
		else localStorage.removeItem(REPORTED_KEY);
	} catch {
		// said again next time
	}
}

// The people of each notebook last loaded (members, and those who left),
// so an app opened with no network still knows who is who and which
// picture to ask the browser's cache for. Kept apart from preston.session,
// which loadNotebooks rewrites whole.
const PEOPLE_KEY = 'preston.people';

/** A member of a notebook, as the app keeps them. */
export interface Member {
	userId: string;
	name: string;
	email: string;
	role?: Role;
	avatar: string | null;
}

/** A person as the app shows them. */
export interface Shown {
	name: string;
	avatar: string | null;
}

/** Someone who worked in a notebook and is no member: they left it, or are a member's bot. */
interface Former {
	userId: string;
	name: string;
	/** A bot's. */
	avatar?: string | null;
}

interface People {
	user: string;
	members: Record<string, Member[]>;
	former: Record<string, Former[]>;
	/** By notebook, the subnotebooks each guest is given, as far as this person may know. */
	guests?: Record<string, Record<string, string[]>>;
}

function readPeople(userId: string): People | null {
	try {
		const p = JSON.parse(localStorage.getItem(PEOPLE_KEY) ?? 'null') as People | null;
		return p?.user === userId ? p : null;
	} catch {
		return null;
	}
}

function writePeople(p: People | null) {
	try {
		if (p) localStorage.setItem(PEOPLE_KEY, JSON.stringify(p));
		else localStorage.removeItem(PEOPLE_KEY);
	} catch {
		// loaded again next time
	}
}

const offline = (err: unknown) => err instanceof ApiError && err.code === 'network';

function readNotebook(): string | null {
	try {
		return localStorage.getItem(NOTEBOOK_KEY);
	} catch {
		return null;
	}
}

class Session {
	loaded = $state(false);
	setupRequired = $state(false);
	passkeys = $state(true);
	/** The organization sign-in button's words; empty while that sign-in is off. */
	organization = $state('');
	/** The server sends no email: links are handed over, and are in its log. */
	noEmail = $state(false);
	/** The desktop app's mode: one person on this computer, no sign-in, nobody else. */
	local = $state(false);
	/**
	 * The server itself answered, at the last load, that this browser holds
	 * no session: never so offline, or for a page from something in between.
	 */
	noSession = $state(false);
	/** The server's sync epoch at the last load, or empty when it did not answer: another one once it was restored. */
	epoch = '';
	user = $state<User | null>(null);
	notebooks = $state<Notebook[]>([]);
	#selected = $state<string | null>(readNotebook());

	/** The notebook in view: the one last picked, else the personal one. */
	notebook = $derived(
		this.notebooks.find((w) => w.id === this.#selected) ?? this.notebooks[0] ?? null
	);

	async load() {
		this.noSession = false;
		this.epoch = '';
		try {
			const state = await call(early('/auth/state') ?? api.GET('/auth/state'));
			this.noSession = saysNobody(state);
			this.setupRequired = state.setupRequired;
			this.passkeys = state.passkeys;
			this.organization = state.organizationButton ?? '';
			this.local = state.local ?? false;
			this.noEmail = state.noEmail ?? false;
			this.epoch = state.epoch ?? '';
			this.user = state.user ?? null;
			if (!this.user) {
				writeCache(null);
				writePeople(null);
				forgetEarly();
			} else {
				preferences.connect(this.user.id, this.user.preferences);
				themes.connect(this.user.id);
				notebookThemes.connect(this.user.id);
			}
		} catch (err) {
			const cached = readCache();
			if (!offline(err) || !cached) throw err;
			this.setupRequired = false;
			this.passkeys = cached.passkeys;
			this.user = cached.user;
			this.notebooks = cached.notebooks;
			// This device's copy of the preferences is at least as new as the cache's.
			preferences.connect(cached.user.id, null);
			themes.connect(cached.user.id);
			notebookThemes.connect(cached.user.id);
		}
		if (this.user) {
			const people = readPeople(this.user.id);
			if (people) {
				this.#members = people.members;
				this.#former = people.former;
				this.#guests = people.guests ?? {};
			}
		}
		this.loaded = true;
	}

	/** Takes the user's record as the server now has it, and keeps it on the device. */
	setUser(u: User) {
		this.user = u;
		writeCache({ user: u, passkeys: this.passkeys, notebooks: this.notebooks });
	}

	/** Takes how much each notebook may tell the person (their notification settings), for the notebook menu. */
	setNotifications(levels: Record<string, 'app' | 'off'>) {
		this.notebooks = this.notebooks.map((w) => ({ ...w, notifications: levels[w.id] }));
		if (this.user)
			writeCache({ user: this.user, passkeys: this.passkeys, notebooks: this.notebooks });
	}

	async loadNotebooks() {
		try {
			this.notebooks = await call(early('/notebooks') ?? api.GET('/notebooks'));
		} catch (err) {
			const cached = readCache();
			if (!offline(err) || !cached) throw err;
			this.notebooks = cached.notebooks;
			this.#prunePeople();
			return;
		}
		if (this.user)
			writeCache({ user: this.user, passkeys: this.passkeys, notebooks: this.notebooks });
		this.#prunePeople();
	}

	select(id: string) {
		this.#selected = id;
		try {
			localStorage.setItem(NOTEBOOK_KEY, id);
		} catch {
			// remembered for this visit only
		}
	}

	#members = $state<Record<string, Member[]>>({});
	/** By notebook, the subnotebooks each guest is given, for who can be mentioned where. */
	#guests = $state<Record<string, Record<string, string[]>>>({});

	/** Notebooks whose people were loaded since the app opened and are not stale. */
	#loaded = new Set<string>();

	/**
	 * Who belongs to a notebook, for mentions and for naming who
	 * wrote a comment. Until loadMembers has run, and for personal notebooks, that
	 * is just the user. A guest gets names and pictures with no addresses,
	 * and only the other guests they share a subnotebook with.
	 */
	members(ws: string): Member[] {
		const me = this.user
			? [
					{
						userId: this.user.id,
						name: this.user.name,
						email: this.user.email,
						// A record cached before pictures has none.
						avatar: this.user.avatar ?? null
					}
				]
			: [];
		return this.#members[ws] ?? me;
	}

	/**
	 * Who can be told about something in a subnotebook: everyone but the user who can
	 * reach it, which is the members, and the guests it was shared with. What is
	 * in no subnotebook reaches no guest. The server checks again before telling anyone.
	 */
	mentionable(ws: string, subnotebookId: string | null): Member[] {
		return this.reachable(ws, subnotebookId).filter((m) => m.userId !== this.user?.id);
	}

	/** Everyone who can reach a subnotebook, the user included. */
	reachable(ws: string, subnotebookId: string | null): Member[] {
		const guests = this.#guests[ws] ?? {};
		return this.members(ws).filter(
			(m) => m.role !== 'guest' || (!!subnotebookId && !!guests[m.userId]?.includes(subnotebookId))
		);
	}

	/** People who worked in a notebook and left it, or deleted their account. */
	#former = $state<Record<string, Former[]>>({});

	/**
	 * Loads a shared notebook's members, and the people who have left it,
	 * so their comments keep a name: once, and again after refreshPeople
	 * marked them stale. The lists are replaced in place, never emptied
	 * first, so names never flash to "Someone". Needs a connection.
	 */
	loadMembers(ws: string) {
		if (this.#isPersonal(ws)) {
			if (this.#loaded.has(ws)) return;
			this.#loaded.add(ws);
			this.#loadFormer(ws);
			return;
		}
		if (!this.#seesPeople(ws)) {
			this.#forgetPeople(ws);
			return;
		}
		if (this.#loaded.has(ws)) return;
		this.#loaded.add(ws);
		const path = { params: { path: { notebookId: ws } } };
		if (this.#seesMembers(ws)) {
			call(api.GET('/notebooks/{notebookId}/members', path))
				.then((list) => {
					// Not if they became a guest meanwhile.
					if (!this.#seesMembers(ws)) return;
					this.#members[ws] = list;
					this.#keepPeople();
				})
				.catch(() => this.#loaded.delete(ws));
		}
		call(api.GET('/notebooks/{notebookId}/people', path))
			.then((list) => {
				if (!this.#seesPeople(ws)) return;
				this.#guests[ws] = Object.fromEntries(
					list.filter((p) => p.guest).map((p) => [p.userId, p.subnotebooks])
				);
				if (!this.#seesMembers(ws)) {
					this.#members[ws] = list.map((p) => ({
						userId: p.userId,
						name: p.name,
						email: '',
						role: p.guest ? 'guest' : 'member',
						avatar: p.avatar ?? null
					}));
				}
				this.#keepPeople();
			})
			.catch(() => this.#loaded.delete(ws));
		this.#loadFormer(ws);
	}

	/** Who worked in a notebook and is no member. In a personal one, that is the user's bots. */
	#loadFormer(ws: string) {
		call(
			api.GET('/notebooks/{notebookId}/former-members', { params: { path: { notebookId: ws } } })
		)
			.then((list) => {
				if (!this.#seesPeople(ws) && !this.#isPersonal(ws)) return;
				this.#former[ws] = list.map((m) => ({ userId: m.userId, name: m.name, avatar: m.avatar }));
				this.#keepPeople();
			})
			.catch(() => this.#loaded.delete(ws));
	}

	/** Those with no name here, each asked about once. */
	#asked = new Set<string>();

	/** Asks who someone is who worked here since the names were loaded, such as a new bot. */
	#ask(ws: string, userId: string) {
		const who = `${ws} ${userId}`;
		if (!this.#loaded.has(ws) || this.#asked.has(who)) return;
		this.#asked.add(who);
		// Not while something is being drawn.
		setTimeout(() => this.#loadFormer(ws), 1000);
	}

	#isPersonal(ws: string): boolean {
		return !!this.notebooks.find((x) => x.id === ws)?.isPersonal;
	}

	/**
	 * Whether the user may list a notebook's members, addresses included: a shared one they are
	 * more than a guest in.
	 */
	#seesMembers(ws: string): boolean {
		const w = this.notebooks.find((x) => x.id === ws);
		return !!w && !w.isPersonal && w.role !== 'guest';
	}

	/** Whether a notebook has others the user may know of: any shared one. */
	#seesPeople(ws: string): boolean {
		const w = this.notebooks.find((x) => x.id === ws);
		return !!w && !w.isPersonal;
	}

	/** Forgets a notebook's people, here and on the device: they left it. */
	#forgetPeople(ws: string) {
		this.#loaded.delete(ws);
		if (!(ws in this.#members) && !(ws in this.#former) && !(ws in this.#guests)) return;
		delete this.#members[ws];
		delete this.#former[ws];
		delete this.#guests[ws];
		this.#keepPeople();
	}

	/**
	 * Forgets the people of every notebook the user left. Someone who became a
	 * guest keeps the names they may still know, and no addresses or other
	 * guests, until their people load again.
	 */
	#prunePeople() {
		for (const ws of new Set([...Object.keys(this.#members), ...Object.keys(this.#former)])) {
			if (this.#isPersonal(ws)) continue;
			if (!this.#seesPeople(ws)) {
				this.#forgetPeople(ws);
			} else if (!this.#seesMembers(ws) && this.#members[ws]?.some((m) => m.email)) {
				this.#loaded.delete(ws);
				delete this.#guests[ws];
				this.#members[ws] = this.#members
					[ws]!.filter((m) => m.role !== 'guest')
					.map((m) => ({
						...m,
						email: ''
					}));
				this.#keepPeople();
			}
		}
	}

	#keepPeople() {
		if (this.user)
			writePeople({
				user: this.user.id,
				members: $state.snapshot(this.#members),
				former: $state.snapshot(this.#former),
				guests: $state.snapshot(this.#guests)
			});
	}

	#peopleWait: Promise<void> | null = null;

	/**
	 * Loads people afresh after someone changed their name or picture, or
	 * joined or left: the user's own record, the notebook in view's people
	 * now, and every other notebook's when it is next shown. Calls within
	 * a quarter of a second make one load, so a burst of nudges costs one.
	 * Fails quietly offline.
	 */
	refreshPeople(): Promise<void> {
		this.#peopleWait ??= new Promise((done) =>
			setTimeout(() => {
				this.#peopleWait = null;
				void this.#refreshPeople().finally(done);
			}, 250)
		);
		return this.#peopleWait;
	}

	async #refreshPeople() {
		if (!this.user) return;
		try {
			this.setUser(await call(api.GET('/me')));
		} catch {
			return;
		}
		this.#loaded.clear();
		if (this.notebook) this.loadMembers(this.notebook.id);
		pictures.retry();
	}

	/** A person's name and picture in a notebook, as nameOf names them. */
	personOf(ws: string, userId: string): Shown {
		if (this.user && userId === this.user.id)
			return { name: this.user.name, avatar: this.user.avatar ?? null };
		const m = this.#members[ws]?.find((x) => x.userId === userId);
		if (m) return { name: m.name, avatar: m.avatar ?? null };
		return {
			name: this.nameOf(ws, userId),
			avatar: this.#former[ws]?.find((x) => x.userId === userId)?.avatar ?? null
		};
	}

	/** A name to show: a member's, someone who left ("Deleted user" for a deleted account), else "Someone". */
	nameOf(ws: string, userId: string): string {
		const name =
			this.memberName(ws, userId) ?? this.#former[ws]?.find((m) => m.userId === userId)?.name;
		if (name === undefined) this.#ask(ws, userId);
		return name ?? 'Someone';
	}

	/** A member's name now, or undefined for someone not (or no longer) known. */
	memberName(ws: string, userId: string): string | undefined {
		return this.members(ws).find((m) => m.userId === userId)?.name;
	}

	/**
	 * Tells the server this device's time zone when it differs, and how the device
	 * writes dates and times and starts its week, which emails follow for
	 * "auto" preferences. Fails quietly offline.
	 */
	syncTimezone() {
		let zone: string;
		try {
			zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		} catch {
			return;
		}
		const user = this.user;
		if (!zone || !user) return;
		const body = {
			timezone: zone,
			clock: deviceClock(),
			dateOrder: deviceDateOrder(),
			weekStart: deviceWeekStart()
		};
		const said = `${user.id} ${body.timezone} ${body.clock} ${body.dateOrder} ${body.weekStart}`;
		if (user.timezone === zone && readReported() === said) return;
		call(api.PUT('/me/timezone', { body }))
			.then((u) => {
				this.user = u;
				writeReported(said);
			})
			.catch(() => {});
	}

	/** Forgets the user on this device. */
	forget() {
		this.user = null;
		this.notebooks = [];
		this.#members = {};
		this.#former = {};
		this.#guests = {};
		this.#loaded.clear();
		writeCache(null);
		writePeople(null);
		writeReported(null);
		preferences.disconnect();
		themes.disconnect();
	}

	signedIn(user: User) {
		this.user = user;
		this.noSession = false;
		this.setupRequired = false;
		this.loaded = true;
		// Answers asked for before signing in say nobody is.
		forgetEarly();
	}

	/** Ends the session at the server. The person is forgotten here once their last words are kept. */
	async signOut() {
		await call(api.POST('/auth/sign-out'));
	}
}

export const session = new Session();
