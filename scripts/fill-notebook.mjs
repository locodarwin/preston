// Fills a new, empty Preston with a large made-up notebook for the performance budgets, as
// an app would: the first account, from the setup link the server printed, then
// subnotebooks of notes, with notes under notes and 500 tags among them, through the sync API. It prints the
// notebook's ID.
//   node scripts/fill-notebook.mjs <address> <setup token> [notes, default 5000]
import { randomBytes, randomUUID } from 'node:crypto';

const [base, token, count = '5000'] = process.argv.slice(2);
if (!base || !token) {
	console.error('fill-notebook: an address and a setup token');
	process.exit(1);
}
const cookies = new Map();
async function call(method, path, body) {
	const res = await fetch(`${base}/api/v1${path}`, {
		method,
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
const post = (path, body) => call('POST', path, body);

await post('/auth/setup', { token, name: 'Perf', email: 'perf@example.com' });
const me = (await call('GET', '/auth/state')).user.id;
const notebook = (await post('/notebooks', { name: 'Workshop' })).id;

const node = randomBytes(4).toString('hex');
let clock = Date.now();
let ops = [];
async function flush() {
	if (!ops.length) return;
	const { results } = await post(`/notebooks/${notebook}/sync/push`, { schema: 1, ops });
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
const body = 'The rain does not stop, and nobody says why. '.repeat(5);
const wanted = Number(count);
// Twenty tags with some 24 in each, one of them and one of a few others on every note.
const tags = (i) => [`area-${i % 20}/part-${(i % 480) + 1}`, `kind-${i % 7}`];
for (let made = 0, n = 0; made < wanted; n++) {
	const subnotebook_id = await add('subnotebook', { name: `Subnotebook ${n + 1}`, sort_key: key(n) });
	for (let top = 0; top < 20 && made < wanted; top++) {
		const note = { subnotebook_id, created_by: me, body };
		const parent_id = await add('note', { ...note, title: `Note ${top + 1}`, tags: tags(made), sort_key: key(top) });
		made++;
		for (let under = 0; under < 5 && made < wanted; under++, made++) {
			await add('note', { ...note, parent_id, title: `Note ${top + 1}.${under + 1}`, tags: tags(made), sort_key: key(under) });
		}
	}
}
await flush();
console.log(notebook);
