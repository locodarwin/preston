// Makes index.html draw as soon as it is there, and ask at once for what its
// page needs. Run by `npm run build`, after vite build, since only the
// build says which hashed file holds what. It fills in src/app.html:
//
// - the theme's tokens that the app's frame is drawn with, so the frame waits
//   for no stylesheet. The stylesheets themselves are asked for early, and the
//   app waits for them before it draws anything.
// - the scripts and styles of the app's layout and of the page asked for.
//   They would otherwise be asked for by the first scripts, once those run.
// - the font files to preload for the saved theme, so text does not reflow
//   when its font arrives after it was drawn.

import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('..', import.meta.url));
const build = join(web, 'build');
const read = (path) => readFileSync(join(web, path), 'utf8');
const indexPath = join(build, 'index.html');
let index = readFileSync(indexPath, 'utf8');

/** Puts something in place of a marker, which must be there once. */
function fill(marker, text) {
	if (index.split(marker).length !== 2) throw new Error(`index.html has no single ${marker}`);
	index = index.replace(marker, () => text);
}

// The Latin files of each family, which the app's text uses.
const assets = readdirSync(join(build, '_app/immutable/assets'));
const font = (family) => {
	const file = assets.find(
		(f) => f.startsWith(`${family}-latin-wght-normal.`) && f.endsWith('.woff2')
	);
	if (!file) throw new Error(`no ${family} font in the build`);
	return `/_app/immutable/assets/${file}`;
};
const fonts = { inter: font('inter'), serif: font('source-serif-4'), nunito: font('nunito') };
fill('/* preston:fonts */ {}', JSON.stringify(fonts));

// Each page's files beyond those index.html names itself.
const manifest = JSON.parse(read('.svelte-kit/output/client/.vite/manifest.json'));
const table = read('.svelte-kit/generated/build/client-optimized/app.js').match(
	/export const dictionary = (\{[\s\S]*?\});/
);
if (!table) throw new Error('no route table; has SvelteKit changed its output?');
const routes = JSON.parse(table[1]);
function filesOf(nodes) {
	const seen = new Set();
	const next = nodes.map((n) => `.svelte-kit/generated/build/client-optimized/nodes/${n}.js`);
	while (next.length) {
		const key = next.pop();
		if (seen.has(key)) continue;
		if (!manifest[key]) throw new Error(`${key} is not in the Vite manifest`);
		seen.add(key);
		next.push(...(manifest[key].imports ?? []));
	}
	const files = [...seen].flatMap((key) => [manifest[key].file, ...(manifest[key].css ?? [])]);
	return [...new Set(files)].map((f) => '/' + f).filter((f) => !index.includes(`"${f}"`));
}
const page = (route) => {
	if (!routes[route]) throw new Error(`no route ${route}`);
	return routes[route];
};
const layout = filesOf(page('/(app)')[1]);
const beyond = (route) => filesOf([page(route)[0]]).filter((f) => !layout.includes(f));
const [signIn, signInLayout] = page('/(auth)/login');
const first = {
	app: layout,
	notebook: beyond('/(app)'),
	subnotebook: beyond('/(app)/subnotebooks/[id]'),
	signIn: filesOf([signIn, ...signInLayout])
};
fill('/* preston:first */ {}', JSON.stringify(first));

// The tokens the frame's own styles use, and those they are made of.
const css = read('src/lib/styles/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
const used = (text) => [...text.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
const rules = [...css.matchAll(/^([^\s@}][^{}]*)\{([^{}]*)\}/gm)].map(([, selector, body]) => ({
	selector: selector.trim().replace(/\s+/g, ' '),
	tokens: [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => ({ name, value }))
}));
const frame = index.match(/\/\* preston:tokens \*\/[\s\S]*?<\/style>/)?.[0] ?? '';
const wanted = new Set();
const next = used(frame);
while (next.length) {
	const name = next.pop();
	if (wanted.has(name)) continue;
	wanted.add(name);
	for (const { tokens } of rules)
		for (const t of tokens) if (t.name === name) next.push(...used(t.value));
}
const inline = rules
	.map(({ selector, tokens }) => ({ selector, kept: tokens.filter((t) => wanted.has(t.name)) }))
	.filter(({ kept }) => kept.length)
	.map(({ selector, kept }) => `${selector}{${kept.map((t) => `${t.name}:${t.value}`).join(';')}}`)
	.join('');
if (!inline.includes('--surface-0'))
	throw new Error('no page color among the tokens for the frame');
fill('/* preston:tokens */', inline);

// The app's own loader adds each stylesheet to the page, and waits for it. It
// asks with crossorigin, so this must too, or the file would be fetched twice.
const sheets = index.match(/<link href="[^"]+" rel="stylesheet">/g) ?? [];
if (!sheets.length) throw new Error('index.html names no stylesheet');
for (const s of sheets)
	fill(s, s.replace('rel="stylesheet"', 'rel="preload" as="style" crossorigin'));

writeFileSync(indexPath, index);
// The precompressed copies are of the page before; the server sends
// index.html itself.
for (const ext of ['.br', '.gz']) if (existsSync(indexPath + ext)) rmSync(indexPath + ext);
console.log(
	`first-paint.mjs: ${(inline.length / 1024).toFixed(1)} KB of tokens, ${sheets.length} stylesheets not waited for, ` +
		Object.entries(first)
			.map(([name, files]) => `${files.length} files for ${name}`)
			.join(', ')
);
