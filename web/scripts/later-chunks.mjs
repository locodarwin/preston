// Tells the service worker which of the app's files to leave out of what it
// keeps for offline use when it installs: the large parts few pages need,
// each kept once it is first used instead (src/service-worker/index.ts).
//
// - Mermaid, which draws diagrams in pages and notes, is several megabytes
//   in all; the worker keeps its core and the kinds most used (flowchart,
//   sequence, state, class and entity relationship) with the app, and each
//   of the rest once it is first drawn.
// - Files' viewers of PDFs, with pdf.js and its worker, and of Word documents,
//   with docx-preview: neither is kept until one of its files is opened.
//
// And writes _app/parts.json, the list of the rest.
//
// Run by `npm run build`, after vite build, since only the build's manifest
// says which hashed file holds what.

import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const web = fileURLToPath(new URL('..', import.meta.url));
const build = join(web, 'build');
const manifest = JSON.parse(
	readFileSync(join(web, '.svelte-kit/output/client/.vite/manifest.json'), 'utf8')
);
const keys = Object.keys(manifest);

const MERMAID = keys.find((k) => /node_modules\/mermaid\/dist\/mermaid\.core\.mjs$/.test(k));
if (!MERMAID) throw new Error('later-chunks.mjs: no Mermaid in the build');
// The kinds kept with the app, and the layout the flowchart draws with.
const COMMON =
	/node_modules\/mermaid\/dist\/chunks\/[^/]+\/(flowDiagram|sequenceDiagram|stateDiagram(-v2)?|classDiagram(-v2)?|erDiagram|dagre)-[A-Z0-9]+\.mjs$/;
// Files' viewers that load their own libraries.
const VIEWERS = keys.filter((k) =>
	/src\/lib\/components\/files\/viewers\/(Pdf|Word)View\.svelte$/.test(k)
);

/** Every module reached from these, by static imports and, if asked, dynamic ones. */
function reached(from, dynamic, stop = new Set()) {
	const seen = new Set();
	const next = [...from];
	while (next.length) {
		const k = next.pop();
		if (seen.has(k) || stop.has(k) || !manifest[k]) continue;
		seen.add(k);
		next.push(...(manifest[k].imports ?? []));
		if (dynamic) next.push(...(manifest[k].dynamicImports ?? []));
	}
	return seen;
}

const roots = new Set([MERMAID, ...VIEWERS]);
// Whatever the rest of the app reaches stays, whoever else uses it.
const app = reached(
	keys.filter((k) => manifest[k].isEntry),
	true,
	roots
);
// Mermaid's core and common kinds stay too.
const kept = reached([MERMAID, ...keys.filter((k) => COMMON.test(k))], false, app);

/** A module's files: its chunk, its styles and what it imports as files (pdf.js's worker). */
const filesOf = (k, withAssets) => [
	manifest[k].file,
	...(manifest[k].css ?? []),
	...(withAssets ? (manifest[k].assets ?? []) : [])
];
const laterOf = (from) => {
	// Not through the app's own files, which lead everywhere.
	const mods = [...reached(from, true, app)].filter((k) => !kept.has(k));
	return new Set(mods.flatMap((k) => filesOf(k, true)));
};
// A file the app still loads elsewhere (a shared chunk, a font) is never left out.
const stays = new Set([...app, ...kept].flatMap((k) => filesOf(k, true)));
const diagrams = [...laterOf([MERMAID])].filter((f) => !stays.has(f)).sort();
const viewers = [...laterOf(VIEWERS)].filter((f) => !stays.has(f)).sort();
const later = [...new Set([...diagrams, ...viewers])].sort();

const swPath = join(build, 'service-worker.js');
const marker = 'preston:later';
const sw = readFileSync(swPath, 'utf8');
if (sw.split(marker).length !== 2) throw new Error(`service-worker.js has no single ${marker}`);
const patched = sw.replace(marker, later.join(','));
writeBoth(swPath, patched);

/** Writes a file with its compressed copies. */
function writeBoth(path, text) {
	writeFileSync(path, text);
	const params = { [constants.BROTLI_PARAM_QUALITY]: 11 };
	writeFileSync(path + '.br', brotliCompressSync(text, { params }));
	writeFileSync(path + '.gz', gzipSync(text, { level: 9 }));
}

// The rest once more as a list, for a page with no service worker to hold them (src/lib/ahead.ts):
// first what the notebook and a subnotebook's page lead to. No fonts, which a page loads as it
// draws, but for those of math, and nothing of the pages under dev/.
const dictionary = JSON.parse(
	readFileSync(join(web, '.svelte-kit/generated/build/client-optimized/app.js'), 'utf8').match(
		/export const dictionary = (\{[\s\S]*?\});/
	)[1]
);
const nodesOf = ([page, layouts = []]) =>
	[...layouts, page].map((n) => `.svelte-kit/generated/build/client-optimized/nodes/${n}.js`);
const routes = Object.keys(dictionary).filter((r) => !r.startsWith('/dev'));
const first = ['/(app)', '/(app)/subnotebooks/[id]'];
const queue = [...first, ...routes].flatMap((r) => nodesOf(dictionary[r]));
const ahead = new Set();
// It grows as it is read: nearest first.
for (const k of queue) {
	if (ahead.has(k) || !manifest[k]) continue;
	ahead.add(k);
	queue.push(...(manifest[k].imports ?? []), ...(manifest[k].dynamicImports ?? []));
}
const list = [...new Set([...ahead].flatMap((k) => filesOf(k, true)))].filter(
	(f) => (/\.(js|css)$/.test(f) || /\/KaTeX_[^/]+\.woff2$/.test(f)) && !later.includes(f)
);
// Diagrams, styles and the workers are not modules of the page, or large ones that it may never
// draw with: the browser's cache keeps them.
const cached = new Set([...kept].filter((k) => !app.has(k)).flatMap((k) => filesOf(k, false)));
const isModule = (f) => f.endsWith('.js') && !f.includes('/workers/') && !cached.has(f);
const parts = {
	modules: list.filter(isModule).map((f) => '/' + f),
	files: list.filter((f) => !isModule(f)).map((f) => '/' + f)
};
const { version } = JSON.parse(readFileSync(join(build, '_app/version.json'), 'utf8'));
writeBoth(join(build, '_app/parts.json'), JSON.stringify({ version, ...parts }));

const kb = (n) => `${Math.round(n / 1024)} KB`;
const size = (list) => list.reduce((n, f) => n + statSync(join(build, f)).size, 0);
const keptFiles = [...new Set([...kept].flatMap((k) => filesOf(k, false)))];
console.log(
	`later-chunks.mjs: ${keptFiles.length} of Mermaid's files (${kb(size(keptFiles))}) kept with the app, ${diagrams.length} (${kb(size(diagrams))}) when first drawn; ` +
		(VIEWERS.length
			? `${viewers.length} files of ${VIEWERS.length} file viewers (${kb(size(viewers))}) when first opened`
			: 'no file viewers in the build')
);
