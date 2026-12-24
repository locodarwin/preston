// Puts what every page starts with into a few files. Left alone, the bundler
// makes a file of each module that two pages share: some ninety for one page,
// each with its own response headers (a quarter of what was sent), and, where
// nothing in front of Preston speaks HTTP/2, fetched six at a time.
//
// These files, so a page loads little it doesn't need and an update of Preston
// leaves the libraries in the browser's cache:
//   start       what SvelteKit's entry needs to take in the page's details
//   vendor      libraries every page uses, the sign-in page too
//   base        Preston's own code every page uses
//   app-vendor  libraries of the app's pages, once signed in
//   app         the app's frame (sync, the sidebar, preferences), and what the
//               notebook and a subnotebook's page share with others, such as buttons
//   first       the rest of those two: from one, people go to the other
//   fields      what the sign-in page shares with some of the app's, such as text boxes
//   sign-in     what only the sign-in page needs
//
// Which modules these are is read from the build's own graph.
//
// "start" must hold nothing else. The entry runs first, takes in the details
// index.html gives it (the build's version among them), and only then loads
// the rest, which reads them as it starts. Anything else in a file the entry
// imports would run before they are there, and read nothing: signing out would
// then no longer know which cache is the app's, and delete it.

/** SvelteKit's entry. */
const ENTRY = /\/@sveltejs\/kit\/src\/runtime\/client\/entry\.js$/;
/** SvelteKit's entry, which loads its client, its list of routes, and its file for the root layout. */
const ROOT = [
	ENTRY,
	/\/@sveltejs\/kit\/src\/runtime\/client\/client-entry\.js$/,
	/\/client-optimized\/app\.js$/,
	/\/client-optimized\/nodes\/0\.js$/
];
/** The app's layout, src/routes/(app)/+layout.svelte and .ts. */
const APP = [/\/src\/routes\/\(app\)\/\+layout\.svelte$/, /\/src\/routes\/\(app\)\/\+layout\.ts$/];
/** The first page someone signed out sees, and its layout. */
const SIGN_IN = [
	/\/src\/routes\/\(auth\)\/\+layout\.svelte$/,
	/\/src\/routes\/\(auth\)\/login\/\+page\.svelte$/
];
/** The two pages the app is opened on. */
const FIRST = [
	/\/src\/routes\/\(app\)\/\+page\.svelte$/,
	/\/src\/routes\/\(app\)\/subnotebooks\/\[id\]\/\+page\.svelte$/
];
/** Every other page of Preston; those under dev/ are nobody's first visit. */
const PAGE = /\/src\/routes\/(?!dev\/).*\+(page|layout)\.svelte$/;
const LIBRARY = /\/node_modules\//;
/** What asks the browser for a passkey. */
const PASSKEYS = /\/node_modules\/@simplewebauthn\//;
/** The bundler's own helpers, which read nothing. */
const RUNTIME = '\0rolldown/runtime.js';

/**
 * What these modules import, and what those do, by static imports alone.
 * @param {Iterable<string>} from
 * @param {(id: string) => readonly string[]} importsOf
 * @returns {Set<string>}
 */
export function reached(from, importsOf) {
	/** @type {Set<string>} */
	const seen = new Set();
	const next = [...from];
	while (next.length) {
		const id = /** @type {string} */ (next.pop());
		if (seen.has(id)) continue;
		seen.add(id);
		next.push(...importsOf(id));
	}
	return seen;
}

/** @returns {import('vite').Plugin} */
export function startupChunks() {
	/** @type {Set<string>} */
	let start = new Set();
	/** @type {Set<string>} */
	let base = new Set();
	/** @type {Set<string>} */
	let app = new Set();
	/** @type {Set<string>} */
	let opening = new Set();
	/** @type {Set<string>} */
	let signIn = new Set();
	/** @type {Set<string>} */
	let fields = new Set();
	// A file takes along what its modules import, unless a group before it has
	// it: so each comes after the ones it is built on.
	/** @type {{ name: string, test: (id: string) => boolean }[]} */
	const sets = [
		{ name: 'start', test: (id) => start.has(id) && !ENTRY.test(id) },
		{ name: 'vendor', test: (id) => base.has(id) && LIBRARY.test(id) },
		{ name: 'base', test: (id) => base.has(id) },
		{ name: 'app-vendor', test: (id) => app.has(id) && LIBRARY.test(id) },
		{ name: 'app', test: (id) => app.has(id) },
		{ name: 'first', test: (id) => opening.has(id) },
		{ name: 'fields', test: (id) => fields.has(id) },
		{ name: 'sign-in', test: (id) => signIn.has(id) }
	];
	const groups = sets.map((set, i) => ({ ...set, priority: sets.length - i }));
	return {
		name: 'preston:startup-chunks',
		apply: 'build',
		applyToEnvironment: (environment) => environment.name === 'client',
		configEnvironment(name) {
			if (name !== 'client') return;
			return { build: { rolldownOptions: { output: { codeSplitting: { groups } } } } };
		},
		renderStart() {
			const ids = [...this.getModuleIds()];
			/** @param {string} id */
			const importsOf = (id) => this.getModuleInfo(id)?.importedIds ?? [];
			/** @param {RegExp[]} patterns */
			const find = (patterns) =>
				patterns.map(
					(pattern) =>
						ids.find((id) => pattern.test(id)) ??
						// Everything would still work without it, and slowly.
						this.error(`startup-chunks: no module matches ${pattern}`)
				);
			const root = find(ROOT);
			const first = [...find(SIGN_IN), ...find(APP), ...find(FIRST)];
			start = reached(find([ENTRY]), importsOf);
			signIn = reached(find(SIGN_IN), importsOf);
			app = reached(find(APP), importsOf);
			opening = reached(find(FIRST), importsOf);
			base = reached(root, importsOf);
			for (const id of signIn) if (app.has(id) || opening.has(id)) base.add(id);
			const elsewhere = reached(
				ids.filter((id) => PAGE.test(id) && !first.includes(id) && !base.has(id)),
				importsOf
			);
			for (const id of opening) if (elsewhere.has(id)) app.add(id);
			const shared = [...signIn].filter((id) => elsewhere.has(id));
			for (const id of signIn) if (elsewhere.has(id)) signIn.delete(id);
			// Left in no file, they would be taken along with the sign-in page, and it with them
			// by each page that has a text box. Passkeys are for few of them, and stay apart.
			fields = new Set(
				[...shared].filter(
					(id) =>
						!base.has(id) &&
						!app.has(id) &&
						![...reached([id], importsOf)].some((on) => PASSKEYS.test(on))
				)
			);
			// These stay files of their own: SvelteKit looks for them.
			for (const id of root) base.delete(id);
		},
		generateBundle(_, bundle) {
			const chunk = (/** @type {string} */ file) => {
				const it = bundle[file];
				return it?.type === 'chunk' ? it : undefined;
			};
			const entry = Object.values(bundle).find(
				(it) => it.type === 'chunk' && it.moduleIds.some((id) => ENTRY.test(id))
			);
			if (!entry) this.error("startup-chunks: SvelteKit's entry is in no file");
			const files = reached([entry.fileName], (file) => chunk(file)?.imports ?? []);
			const early = [...files]
				.flatMap((file) => chunk(file)?.moduleIds ?? [])
				.filter((id) => !start.has(id) && id !== RUNTIME);
			if (early.length)
				this.error(
					`startup-chunks: ${early.length} modules would run before the page's details are in, such as ${early[0]}`
				);
		}
	};
}
