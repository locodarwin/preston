// The app's own page: the Places screen, which lists every place with how it is, and
// adds, opens, renames and removes them.
const $ = (id) => document.getElementById(id);
const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
const sections = ['home', 'first', 'server', 'local', 'move', 'moving', 'waiting', 'starting', 'clearing'];
let places = [];

function show(which) {
	for (const s of sections) $(s).hidden = s !== which;
}

function fail(message) {
	$('error').textContent = message;
	$('error').hidden = !message;
}

const STATUS = {
	checking: ['checking', 'Checking…'],
	ready: ['ready', 'Ready'],
	stopped: ['stopped', 'Stopped'],
	offline: ['offline', 'Offline'],
	signin: ['signin', 'Sign in again']
};

/** When a place was last opened, in a few words. */
function opened(seconds) {
	if (!seconds) return 'not opened yet';
	const then = new Date(seconds * 1000);
	const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
	const days = Math.round((day(new Date()) - day(then)) / 86_400_000);
	if (days <= 0) return 'opened today';
	if (days === 1) return 'opened yesterday';
	const sameYear = then.getFullYear() === new Date().getFullYear();
	return `opened ${then.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' })}`;
}

function el(tag, props = {}, ...children) {
	const node = document.createElement(tag);
	for (const [k, v] of Object.entries(props)) {
		if (k === 'class') node.className = v;
		else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
		else if (v !== undefined && v !== null) node.setAttribute(k, v);
	}
	node.append(...children.filter((c) => c !== null && c !== undefined));
	return node;
}

async function start() {
	const view = await invoke('places_list');
	places = view.places;
	$('version').textContent = `Version ${view.version}`;
	$('open-last').checked = view.open_last;
	// Only for a copy that can update itself.
	$('updates-label').hidden = !view.updates;
	if (view.updates) $('updates').value = view.updates;
	// How the last sign-out or removal went, when something of the place stayed behind.
	if (view.notice) fail(view.notice);
	const move = await invoke('move_status');
	if (move) return follow(move);
	if (location.hash === '#server') return toServer();
	if (location.hash === '#local') return toLocal();
	if (!places.length) return show('first');
	render();
	show('home');
	// The last place first in focus, so Enter opens it.
	const last = document.querySelector('.place.last .open') || document.querySelector('.place .open');
	last?.focus();
	for (const p of places) check(p);
}

function render() {
	const list = $('list');
	list.replaceChildren(...places.map(row));
}

function row(p) {
	const status = el('span', { class: 'status checking' }, 'Checking…');
	const meta = el('span', { class: 'meta' }, status, el('span', { class: 'when' }, opened(p.opened)));
	const open = el('button', { type: 'button', class: p.last ? 'open primary' : 'open', onclick: () => openPlace(p) }, 'Open');
	const more = el('button', {
		type: 'button',
		class: 'more',
		'aria-label': `More for ${p.title}`,
		title: `More for ${p.title}`,
		'aria-haspopup': 'menu',
		'aria-expanded': 'false',
		onclick: (e) => toggleMenu(e.currentTarget, p)
	}, '⋯');
	const title = el('span', { class: 'title' }, p.title);
	const item = el(
		'li',
		{ class: p.last ? 'place last' : 'place', 'data-id': p.id },
		el('span', { class: p.local ? 'icon local' : 'icon server', 'aria-hidden': 'true' }),
		el(
			'div',
			{ class: 'body' },
			el('span', { class: 'name' }, title, p.address !== p.title ? el('small', {}, p.address) : null, p.last ? el('span', { class: 'tag' }, 'Last opened') : null),
			meta
		),
		el('span', { class: 'acts' }, open, el('span', { class: 'pop' }, more))
	);
	item.status = status;
	item.meta = meta;
	item.openButton = open;
	return item;
}

function rowOf(id) {
	return [...document.querySelectorAll('.place')].find((r) => r.dataset.id === id);
}

async function check(p) {
	let s;
	try {
		s = await invoke('place_status', { id: p.id });
	} catch {
		return;
	}
	p.status = s.status;
	const r = rowOf(p.id);
	if (!r) return;
	const [kind, words] = STATUS[s.status] ?? STATUS.checking;
	r.status.className = `status ${kind}`;
	r.status.textContent = words;
	r.meta.querySelectorAll('.extra').forEach((n) => n.remove());
	const extra = [];
	if (s.who) extra.push(s.who);
	if (s.notebooks != null) extra.push(`${s.notebooks} ${s.notebooks === 1 ? 'notebook' : 'notebooks'}`);
	if (s.status === 'offline') extra.push('works from its saved copy');
	if (s.newer) extra.push('the server is newer than this app');
	r.status.after(...extra.map((t) => el('span', { class: 'extra' }, t)));
	if (s.status === 'signin') r.openButton.textContent = 'Sign in…';
}

async function openPlace(p) {
	fail('');
	closeMenus();
	if (p.status === 'signin') return connect(p.id);
	if (p.local) show('starting');
	try {
		await invoke('open_place', { id: p.id });
	} catch (e) {
		show('home');
		fail(String(e));
	}
}

// A place's ⋯ menu.
function closeMenus() {
	document.querySelectorAll('.pop ul').forEach((m) => m.remove());
	document.querySelectorAll('.more[aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
}

function toggleMenu(button, p) {
	const open = button.getAttribute('aria-expanded') === 'true';
	closeMenus();
	if (open) return;
	const item = (label, act, note, cls) =>
		el('li', { role: 'none' }, el('button', { type: 'button', role: 'menuitem', class: cls, onclick: () => { closeMenus(); act(); } }, label, note ? el('small', {}, note) : null));
	const menu = el(
		'ul',
		{ role: 'menu', 'aria-label': `More for ${p.title}` },
		item('Rename…', () => rename(p)),
		p.local ? item('Show its folder', () => invoke('show_folder', { id: p.id }).catch((e) => fail(String(e))), p.address) : null,
		p.local ? item('Move to a server…', () => toMove(p), 'Its notes stay here too') : null,
		!p.local ? item('Sign out', () => signOut(p), "Clears this computer's copy; your notes stay on the server") : null,
		item('Remove from this app…', () => askRemove(p), p.local ? 'You choose whether its notes stay' : "Signs out and clears this computer's copy", 'danger')
	);
	button.after(menu);
	button.setAttribute('aria-expanded', 'true');
	menu.querySelector('[role="menuitem"]').focus();
	menu.addEventListener('keydown', (e) => {
		const items = [...menu.querySelectorAll('[role="menuitem"]')];
		const at = items.indexOf(document.activeElement);
		if (e.key === 'ArrowDown') items[(at + 1) % items.length].focus();
		else if (e.key === 'ArrowUp') items[(at - 1 + items.length) % items.length].focus();
		else if (e.key === 'Escape') {
			closeMenus();
			button.focus();
		} else return;
		e.preventDefault();
	});
}

document.addEventListener('click', (e) => {
	if (!e.target.closest('.pop')) closeMenus();
});

function rename(p) {
	const r = rowOf(p.id);
	const title = r.querySelector('.title');
	const input = el('input', { class: 'rename', value: p.title, maxlength: '60', 'aria-label': `Name for ${p.title}` });
	title.replaceWith(input);
	input.select();
	let done = false;
	const finish = async (save) => {
		if (done) return;
		done = true;
		if (save) {
			try {
				p.title = await invoke('rename_place', { id: p.id, name: input.value });
			} catch (e) {
				fail(String(e));
			}
		}
		title.textContent = p.title;
		input.replaceWith(title);
		r.querySelector('.more').setAttribute('aria-label', `More for ${p.title}`);
		r.querySelector('.more').focus();
	};
	input.addEventListener('keydown', (e) => {
		if (e.key !== 'Enter' && e.key !== 'Escape') return;
		// Or the same key press would go on to press the button focus moves to.
		e.preventDefault();
		finish(e.key === 'Enter');
	});
	input.addEventListener('blur', () => finish(true));
}

// The window goes to the place, whose own page clears what this computer keeps of it,
// and comes back here when it's done.
async function signOut(p) {
	fail('');
	$('clearing-title').textContent = 'Signing out…';
	show('clearing');
	try {
		await invoke('sign_out_place', { id: p.id });
	} catch (e) {
		show('home');
		fail(String(e));
	}
}

// Removing a place, and for one on this computer, perhaps its work.
let removing = null;

function askRemove(p) {
	removing = p;
	$('remove-title').textContent = `Remove ${p.title} from this app?`;
	$('remove-says').textContent = p.local
		? 'It stops, and leaves the list. Its notes stay in its folder unless you choose to delete them.'
		: "It leaves the list, and the app signs you out there and clears this computer's copy of your notebooks. Your notes stay on the server, and you can connect to it again any time.";
	$('remove-local').hidden = !p.local;
	$('remove-delete').checked = false;
	$('remove-confirm').hidden = true;
	$('remove-typed').value = '';
	$('remove-typed-label').textContent = `Type ${p.title} to delete its notes for good`;
	$('remove-error').hidden = true;
	$('remove-go').textContent = 'Remove';
	$('remove').showModal();
}

$('remove-delete').addEventListener('change', () => {
	const deleting = $('remove-delete').checked;
	$('remove-confirm').hidden = !deleting;
	$('remove-go').textContent = deleting ? 'Remove and delete its notes' : 'Remove';
	if (deleting) $('remove-typed').focus();
});
$('remove-cancel').addEventListener('click', () => $('remove').close());
$('remove-form').addEventListener('submit', async (e) => {
	e.preventDefault();
	const p = removing;
	const remove = $('remove-delete').checked;
	if (remove && $('remove-typed').value.trim() !== p.title) {
		$('remove-error').textContent = `Type ${p.title} exactly, or untick Also delete its notes.`;
		$('remove-error').hidden = false;
		$('remove-typed').focus();
		return;
	}
	// A server, or a place whose work goes, clears what this computer keeps of it first,
	// in its own page, and the window comes back here when it's done.
	const clearing = !p.local || remove;
	try {
		await invoke('forget_place', { id: p.id, delete: remove, typed: remove ? $('remove-typed').value : null });
	} catch (err) {
		$('remove-error').textContent = String(err);
		$('remove-error').hidden = false;
		return;
	}
	$('remove').close();
	if (clearing) {
		$('clearing-title').textContent = p.local ? 'Deleting its notes…' : `Removing ${p.title}…`;
		return show('clearing');
	}
	places = places.filter((x) => x.id !== p.id);
	if (!places.length) show('first');
	else rowOf(p.id)?.remove();
	document.querySelector('.place .open')?.focus();
});

// Adding places.
function toServer() {
	fail('');
	show('server');
	$('address').focus();
}

function toLocal() {
	fail('');
	show('local');
	$('local-name').value = '';
	$('local-name').placeholder = places.some((p) => p.local) ? 'Another place' : 'On this computer';
	$('local-name').focus();
}

function back() {
	fail('');
	history.replaceState(null, '', location.pathname);
	if (places.length) {
		render();
		show('home');
		for (const p of places) check(p);
	} else show('first');
}

async function connect(address) {
	fail('');
	show('waiting');
	try {
		await invoke('connect_server', { address });
	} catch (err) {
		if (String(err) === 'canceled') back();
		else {
			show('server');
			$('address').value = address;
			fail(String(err));
		}
	}
}

async function addLocal(name) {
	fail('');
	show('starting');
	try {
		await invoke('add_local', { name: name || null });
	} catch (e) {
		show(places.length ? 'local' : 'first');
		fail(String(e));
	}
}

$('add-server').addEventListener('click', toServer);
$('first-server').addEventListener('click', toServer);
$('add-local').addEventListener('click', toLocal);
$('first-local').addEventListener('click', () => addLocal(''));
document.querySelectorAll('.back').forEach((b) => b.addEventListener('click', back));
$('server-form').addEventListener('submit', (e) => {
	e.preventDefault();
	connect($('address').value);
});
$('local-form').addEventListener('submit', (e) => {
	e.preventDefault();
	addLocal($('local-name').value.trim());
});
$('cancel').addEventListener('click', () => invoke('cancel_connect'));
// No webview menu (Back, Reload, Inspect) but in fields, for cut, copy and paste,
// as in Preston's own pages (onlyPrestonMenus in web/src/lib/desktop.ts).
document.addEventListener('contextmenu', (e) => {
	if (!(e.target instanceof Element) || !e.target.closest('input, textarea')) e.preventDefault();
});
$('updates').addEventListener('change', () => invoke('set_updates', { when: $('updates').value }).catch((e) => fail(String(e))));
$('open-last').addEventListener('change', () => invoke('set_open_last', { on: $('open-last').checked }).catch((e) => fail(String(e))));

// Moving a place on this computer to a server (src/moving.rs).
const KINDS = [
	['note', 'note', 'notes'],
	['subnotebook', 'subnotebook', 'subnotebooks'],
	['note_version', 'earlier version of notes', 'earlier versions of notes'],
	['note_attachment', 'picture or file in notes', 'pictures and files in notes'],
	['file', 'file in Files', 'files in Files'],
	['file_version', 'version of those files', 'versions of those files'],
	['folder', 'folder', 'folders'],
	['note_drawing', 'drawing', 'drawings'],
	['drawing_shape', 'shape in drawings', 'shapes in drawings'],
	['note_comment', 'comment', 'comments'],
	['note_field', 'field', 'fields'],
	['note_template', 'template', 'templates'],
	['saved_search', 'saved search', 'saved searches'],
	['favorite', 'favorite', 'favorites'],
	['dictionary_word', 'word in the dictionary', 'words in the dictionary'],
	['notebook_theme', 'theme', 'themes']
];
const amount = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
/** What there is, in words; the few that say most when `short`. */
function inWords(counts, short) {
	const main = ['note', 'subnotebook', 'note_attachment', 'file', 'note_drawing', 'note_version'];
	const list = KINDS.filter(([k]) => counts[k] && (!short || main.includes(k))).map(([k, one, many]) => amount(counts[k], one, many));
	return list.length ? list.join(', ') : 'Nothing in it yet';
}
function inBytes(n) {
	const units = ['KB', 'MB', 'GB'];
	let i = 0;
	for (n /= 1000; n >= 1000 && i < 2; i++) n /= 1000;
	return `${n < 10 && i ? n.toFixed(1) : Math.max(1, Math.round(n))} ${units[i]}`;
}

let mover = null;
/** The notebooks left out, for a move begun again. */
let leftOut = new Set();

async function toMove(p, to) {
	fail('');
	if (mover?.id !== p.id) leftOut = new Set();
	mover = p;
	const servers = places.filter((x) => !x.local);
	$('move-says').textContent = `From ${p.title}. Everything ticked goes there whole: notes with their history, pictures, files, drawings and comments. Your notes stay on this computer as well, set aside, until you delete them.`;
	$('move-to').replaceChildren(...servers.map((s) => el('option', { value: s.id }, s.title === s.address ? s.title : `${s.title} (${s.address})`)));
	if (to) $('move-to').value = to;
	$('move-to').hidden = !servers.length;
	$('move-connect').hidden = !!servers.length;
	document.querySelector('label[for="move-to"]').textContent = servers.length ? 'To' : 'Connect to your server first. Then come back to this list, and choose Move to a server again.';
	$('move-list').replaceChildren();
	$('move-looking').hidden = false;
	$('move-go').disabled = true;
	show('move');
	$('move-title').focus();
	let list;
	try {
		list = await invoke('move_look', { id: p.id });
	} catch (e) {
		if (mover === p && !$('move').hidden) {
			$('move-looking').hidden = true;
			fail(String(e));
		}
		return;
	}
	if (mover !== p || $('move').hidden) return;
	$('move-looking').hidden = true;
	$('move-list').replaceChildren(
		...list.map((n) => {
			const box = el('input', { type: 'checkbox', value: n.id, id: `move-${n.id}`, onchange: ready });
			box.checked = !leftOut.has(n.id);
			const where = n.own ? 'Goes into your own notebook there, and Unfiled into your Unfiled.' : 'Becomes a notebook of yours there.';
			return el('li', { class: 'notebook' }, box, el('label', { for: `move-${n.id}` }, n.name), el('small', {}, `${inWords(n.counts, true)}. ${inBytes(n.bytes)}`), el('small', {}, where));
		})
	);
	ready();
}
const ticked = () => [...document.querySelectorAll('#move-list input:checked')].map((b) => b.value);
function ready() {
	$('move-go').disabled = !$('move-to').value || !ticked().length;
}
$('move-connect').addEventListener('click', toServer);
$('move-form').addEventListener('submit', async (e) => {
	e.preventDefault();
	fail('');
	leftOut = new Set([...document.querySelectorAll('#move-list input:not(:checked)')].map((b) => b.value));
	try {
		await invoke('move_start', { id: mover.id, to: $('move-to').value, notebooks: ticked() });
		follow(await invoke('move_status'));
	} catch (err) {
		fail(String(err));
	}
});

function went(n) {
	const lacks = Object.keys(n.here).filter((k) => (n.there[k] ?? 0) !== n.here[k]);
	const words = (k) => {
		const [, one, many] = KINDS.find(([x]) => x === k) ?? [k, k, k];
		return `${(n.there[k] ?? 0).toLocaleString()} of ${amount(n.here[k], one, many)}`;
	};
	return el(
		'li',
		{ class: 'notebook went' },
		el('b', {}, n.name),
		el('small', {}, lacks.length ? 'Compared with what is here, not everything arrived:' : `All of it is there: ${inWords(n.here)}.`),
		...lacks.map((k) => el('small', { class: 'lacks' }, words(k))),
		...n.notices.map((t) => el('small', {}, t))
	);
}

/** Shows how a move goes, until it ends. */
async function follow(m) {
	show('moving');
	$('moving-title').focus();
	for (;;) {
		const ended = !m.running;
		const stopped = m.problem === 'stopped';
		$('moving-title').textContent = !ended ? `Moving your notes to ${m.to_title}` : m.aside ? `Your notes are on ${m.to_title}` : stopped ? 'The move was stopped' : 'The move did not finish';
		$('moving-step').textContent = ended ? '' : m.part == null ? `${m.step}…` : `${m.step}, ${Math.floor(m.part * 100)}%`;
		$('moving-part').hidden = ended;
		if (m.part == null) $('moving-part').removeAttribute('value');
		else $('moving-part').value = m.part;
		if ($('moving-done').childElementCount !== m.done.length) $('moving-done').replaceChildren(...m.done.map(went));
		$('moving-open').hidden = !m.aside;
		$('moving-open').textContent = `Open ${m.to_title}`;
		$('moving-again').hidden = !ended || !!m.aside;
		$('moving-end').textContent = ended ? 'Back to all places' : 'Stop';
		$('moving-end').disabled = false;
		$('moving-after').textContent = !ended
			? 'You can stop at any time and start again later. Nothing is lost, and nothing is there twice.'
			: m.aside
				? `What was here stays on this computer, as it was, and is called ${m.aside} in the list. What you write from now on goes to the server. When you no longer need the old notes, choose Remove from this app in that place's menu.`
				: 'Everything is still on this computer. Notebooks listed here have arrived. Start again to go on: nothing is there twice.';
		if (ended) {
			if (m.problem && !stopped) fail(m.problem);
			$('moving-open').onclick = () => invoke('move_end').then(() => invoke('open_place', { id: m.to })).catch((e) => fail(String(e)));
			$('moving-again').onclick = async () => {
				await invoke('move_end');
				const p = places.find((x) => x.id === m.from);
				if (p) toMove(p, m.to);
			};
			$('moving-title').focus();
			return;
		}
		await new Promise((r) => setTimeout(r, 400));
		m = await invoke('move_status');
		if (!m) return;
	}
}
$('moving-end').addEventListener('click', async () => {
	const ended = $('moving-part').hidden;
	$('moving-end').disabled = !ended;
	await invoke('move_end').catch((e) => fail(String(e)));
	if (!ended) return;
	fail('');
	places = (await invoke('places_list')).places;
	back();
});

start().catch((e) => fail(String(e)));
