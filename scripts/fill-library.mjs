// Fills a new, empty Preston with a large made-up library for the performance budgets, as
// an app would: the first account, from the setup link the server printed, then novels of
// chapters and scenes through the sync API. The same shape as the server's own budget test
// fills (server/internal/httpapi/budget_test.go). It prints the library's ID.
//   node scripts/fill-library.mjs <address> <setup token> [sections, default 5000]
import { randomBytes, randomUUID } from 'node:crypto';

const [base, token, count = '5000'] = process.argv.slice(2);
if (!base || !token) {
	console.error('fill-library: an address and a setup token');
	process.exit(1);
}
const cookies = new Map();
async function post(path, body) {
	const res = await fetch(`${base}/api/v1${path}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Origin: base, Cookie: [...cookies].map((c) => c.join('=')).join('; ') },
		body: JSON.stringify(body)
	});
	if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
	for (const c of res.headers.getSetCookie()) {
		const [name, value] = c.split(';')[0].split(/=(.*)/);
		if (value) cookies.set(name, value);
		else cookies.delete(name);
	}
	return res.json();
}

await post('/auth/setup', { token, name: 'Perf', email: 'perf@example.com' });
const library = (await post('/libraries', { name: 'Shelf' })).id;

const node = randomBytes(4).toString('hex');
let clock = Date.now();
let ops = [];
async function flush() {
	if (!ops.length) return;
	const { results } = await post(`/libraries/${library}/sync/push`, { schema: 1, ops });
	const bad = results.find((r) => r.status !== 'applied');
	if (bad) throw new Error(`a row was not taken: ${JSON.stringify(bad)}`);
	ops = [];
}
async function add(entity, fields) {
	if (ops.length === 200) await flush();
	const id = randomUUID();
	const hlc = `${String(++clock).padStart(13, '0')}-0000-${node}`;
	ops.push({ opId: randomUUID(), entity, id, hlc, fields });
	return id;
}
const key = (i) =>
	`a${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}V`;
const synopsis = 'The rain does not stop, and nobody says why. '.repeat(5);
const wanted = Number(count);
for (let made = 0, book = 0; made < wanted; book++) {
	const project_id = await add('project', { name: `Book ${book}`, type: 'novel', sort_key: key(book) });
	for (let ch = 0; ch < 20 && made < wanted; ch++) {
		const title = `Chapter ${ch + 1}`;
		const parent_id = await add('section', { project_id, kind: 'chapter', title, sort_key: key(ch) });
		made++;
		for (let sc = 0; sc < 5 && made < wanted; sc++, made++) {
			const scene = { kind: 'scene', title: `Scene ${ch + 1}.${sc + 1}`, synopsis, sort_key: key(sc) };
			await add('section', { project_id, parent_id, ...scene });
		}
	}
}
await flush();
console.log(library);
