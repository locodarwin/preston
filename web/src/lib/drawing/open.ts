// Opens an SVG file as shapes: a new drawing of its own, or a group put in one that is open.
// Its pictures, and the parts that can't be taken apart, go with the drawing's pictures first.
import { union } from './geometry';
import type { DrawingHost } from './host';
import { cleanName, shapeFrom, type Point, type Shape } from './model';
import { openAway } from './svg/away';
import { whyNot, type Opened } from './svg/read';
import { WHITE } from './svg/color';
import type { Removed } from './svg/file';
import { MAX_LETTERS } from './svg/xml';

/** What is said of a file once it is open. */
export interface Notice {
	removed: Removed;
	pieces: number;
	whole: boolean;
}
type Files = Pick<DrawingHost, 'newId' | 'keyBetween' | 'addPictures' | 'fail'>;

export const isSvg = (file: File) =>
	file.type === 'image/svg+xml' || (!file.type && /\.svg$/i.test(file.name));

/** Reads a file. Null when it can't be opened, which it has said then. */
async function read(file: File, host: Files): Promise<Opened | null> {
	let opened: Opened;
	try {
		if (file.size > MAX_LETTERS * 3) {
			host.fail('This SVG is too large to open here.');
			return null;
		}
		opened = await openAway(file);
	} catch (err) {
		host.fail(whyNot(err));
		return null;
	}
	if (!opened.shapes.length) {
		host.fail('There is nothing to see in this SVG.');
		return null;
	}
	const files = opened.pictures.map(({ type, base64, svg }, i) => {
		const data = svg ?? Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
		const end = type === 'image/svg+xml' ? 'svg' : type.slice(6);
		return new File([data], `${titleFrom(file)} part ${i + 1}.${end}`, { type });
	});
	const ids = files.length ? await host.addPictures(files) : [];
	if (!ids) return null;
	const own = new Map(opened.shapes.map((s) => [s.id, host.newId()]));
	let key: string | null = null;
	const shapes = opened.shapes.map((s): Shape => ({
		...s,
		id: own.get(s.id)!,
		sortKey: (key = host.keyBetween(key, null)),
		imageId: s.imageId && (ids[Number(s.imageId.slice('picture:'.length))] ?? null),
		style: { ...s.style, ...(s.style.in && { in: own.get(s.style.in) }) }
	}));
	return { ...opened, shapes };
}

const titleFrom = (file: File) => cleanName(file.name.replace(/\.svg$/i, '')) || 'Drawing';
const noticeOf = ({ removed, pieces, whole }: Opened): Notice => ({ removed, pieces, whole });

/** A new drawing of a file, on white paper: files are drawn for it, and the app may be dark. */
export async function drawingOfFile(
	file: File,
	host: Files
): Promise<{ name: string; made: Shape[]; notice: Notice } | null> {
	const opened = await read(file, host);
	if (!opened) return null;
	const { page } = opened;
	const [first] = opened.shapes;
	const isPaper =
		first.kind === 'rect' &&
		!first.style.turn &&
		/^#[0-9a-f]{6}$/.test(first.style.fill ?? '') &&
		first.box.x <= 1 &&
		first.box.y <= 1 &&
		first.box.w >= page.w - 2 &&
		first.box.h >= page.h - 2;
	const paper = { name: 'Paper', locked: true };
	const made = isPaper
		? opened.shapes.map((s) => (s === first ? { ...s, style: { ...paper, ...s.style } } : s))
		: [
				shapeFrom({
					...{ id: host.newId(), kind: 'rect', box: page },
					sortKey: host.keyBetween(null, first.sortKey),
					style: { ...paper, fill: WHITE, stroke: 'none', radius: 0 }
				}),
				...opened.shapes
			];
	return { name: opened.title || titleFrom(file), made, notice: noticeOf(opened) };
}

/** A file as one group, with its middle at a point. Its layers are groups in it. */
export async function groupOfFile(
	file: File,
	host: Files,
	at: Point
): Promise<{ made: Shape[]; notice: Notice } | null> {
	const opened = await read(file, host);
	if (!opened) return null;
	const { shapes, page } = opened;
	const box = page.w && page.h ? page : union(shapes.map((s) => s.box))!;
	const [dx, dy] = [at[0] - box.x - box.w / 2, at[1] - box.y - box.h / 2];
	const placed = shapes.map((s): Shape => ({
		...s,
		kind: s.kind === 'layer' ? 'group' : s.kind,
		box: { ...s.box, x: s.box.x + dx, y: s.box.y + dy }
	}));
	const loose = placed.filter((s) => !s.style.in);
	if (loose.length === 1) return { made: placed, notice: noticeOf(opened) };
	const group = shapeFrom({
		...{ id: host.newId(), kind: 'group' },
		box: { x: at[0], y: at[1], w: 0, h: 0 },
		sortKey: host.keyBetween(shapes.at(-1)!.sortKey, null),
		style: { name: opened.title || titleFrom(file) }
	});
	return {
		made: [
			...placed.map((s) => (s.style.in ? s : { ...s, style: { ...s.style, in: group.id } })),
			group
		],
		notice: noticeOf(opened)
	};
}

const KINDS: { of: keyof Removed; one: string; many: string; why: string }[] = [
	{
		...{ of: 'scripts', one: 'a script', many: 'scripts' },
		why: 'Programs that would have run in the page.'
	},
	{
		...{ of: 'links', one: 'a link to another site', many: 'links to other sites' },
		why: 'What they were on is still here.'
	},
	{
		...{ of: 'outside', one: 'something kept elsewhere', many: 'things kept elsewhere' },
		why: 'Pictures, fonts or styles that would have been loaded from another site.'
	},
	{
		...{ of: 'html', one: 'a piece of a web page', many: 'pieces of web pages' },
		why: 'They can hold anything a web page can.'
	},
	{
		...{ of: 'motion', one: 'an animation', many: 'animations' },
		why: 'Drawings here stand still.'
	}
];
/** What was taken out of a file, a line for each kind. */
export const removedFrom = (removed: Removed) =>
	KINDS.filter((k) => removed[k.of]).map((k) => ({
		what: removed[k.of] === 1 ? k.one : `${removed[k.of].toLocaleString('en-US')} ${k.many}`,
		why: k.why
	}));

const listed = (words: string[]) =>
	words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
const sentence = (s: string) => s && s[0].toUpperCase() + s.slice(1);

/** What there is to say of a file from elsewhere, or nothing. */
export function noticeWords({ removed, pieces, whole }: Notice): string {
	const gone = removedFrom(removed).map((r) => r.what);
	const out: string[] = [];
	if (gone.length) {
		const isOne = gone.length === 1 && !/^\d/.test(gone[0]);
		out.push(`${sentence(listed(gone))} ${isOne ? 'was' : 'were'} taken out.`);
		if (!removed.outside && !removed.html && !whole) out.push('The shapes are all here.');
	}
	if (whole)
		out.push(
			'It has more in it than a drawing holds, so it is one picture: move it, but not edit it.'
		);
	else if (pieces)
		out.push(
			pieces === 1
				? 'A part with effects stays as it looks. You can move it, but not edit it.'
				: `${pieces} parts with effects stay as they look. You can move them, but not edit them.`
		);
	return out.join(' ');
}
