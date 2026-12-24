// Notes from elsewhere as a file like the ones this app exports (docs/architecture.md, "Export
// and import"): rows in preston.json, a live document for each text, and the files. The server
// holds what is in it to its rules once more, as it does for any file somebody sends.
import type { JSONContent } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import { prosemirrorJSONToYXmlFragment } from '@tiptap/y-tiptap';
import JSZip from 'jszip';
import * as Y from 'yjs';
import { writeMarkdown } from '../docs/writeMarkdown';
import { keyBetween } from '../sync/sortkey';
import { uuid } from '../uuid';
import type { SourceFile } from './archive';
import { ImportError, Notices, typeOf, type Pace } from './common';
import type { DetailedNote } from './details';
import type { Foreign } from './index';
import { editorSchema } from './markdownText';
import { docOf, plain, text } from './nodes';

interface Row {
	id: string;
	made?: string;
	changed?: string;
	path?: string;
	doc?: string;
	fields: Record<string, unknown>;
}

/** The most characters a note holds here; a longer text goes on in notes under it. */
const LONGEST = 600_000;
/** Pictures and the like, which are as small as they get. */
const PACKED = /\.(?:png|jpe?g|gif|webp|avif|zip|docx|xlsx|pptx|pdf|mp3|mp4|webm|ogg|gz|7z)$/i;

const packing = (name: string) => ({
	compression: PACKED.test(name) ? ('STORE' as const) : ('DEFLATE' as const)
});

const finish = (zip: JSZip, pace: Pace) =>
	zip.generateAsync({ type: 'blob', mimeType: 'application/zip' }, (m) => {
		void pace.step(m.percent / 100).catch(() => {});
	});

/** An export of this app that somebody unpacked, or packed another way. */
export async function packFiles(files: SourceFile[], pace: Pace): Promise<Blob> {
	const zip = new JSZip();
	for (const [i, f] of files.entries()) {
		await pace.step((0.8 * i) / files.length);
		zip.file(f.path, await f.read(), packing(f.path));
	}
	return finish(zip, pace.part(0.8, 1));
}

/** How long a block is as text, near enough and never less. */
const lengthOf = (n: JSONContent): number =>
	(n.text?.length ?? 0) * 1.1 +
	20 +
	(n.marks ?? []).reduce((sum, m) => sum + 12 + String(m.attrs?.href ?? '').length, 0) +
	String(n.attrs?.src ?? '').length +
	(n.content ?? []).reduce((sum, c) => sum + lengthOf(c), 0);

/** A long text in parts that are each no longer than a note can be. */
function partsOf(body: JSONContent): JSONContent[][] {
	const parts: JSONContent[][] = [[]];
	let size = 0;
	const put = (n: JSONContent, length: number) => {
		if (size + length > LONGEST && parts.at(-1)!.length) {
			parts.push([]);
			size = 0;
		}
		parts.at(-1)!.push(n);
		size += length;
	};
	for (const n of body.content ?? []) {
		const length = lengthOf(n);
		if (length <= LONGEST) put(n, length);
		else if (n.content && !['paragraph', 'heading', 'codeBlock', 'table'].includes(n.type!))
			for (const c of n.content) put({ ...n, content: [c] }, lengthOf(c));
		else {
			// One block too long for a note: its words, in pieces.
			const words = plain(n);
			for (let i = 0; i < words.length; i += LONGEST / 2) {
				const said = words.slice(i, i + LONGEST / 2);
				put({ type: 'paragraph', content: [text(said)] }, said.length);
			}
		}
	}
	return parts;
}

function liveText(body: JSONContent, schema: Schema): Uint8Array {
	const doc = new Y.Doc();
	try {
		prosemirrorJSONToYXmlFragment(schema, body, doc.getXmlFragment('default'));
		return Y.encodeStateAsUpdate(doc);
	} finally {
		doc.destroy();
	}
}

const ONE_LINE = 500;
function fieldKind(value: string): string {
	if (/^-?\d{1,30}(?:\.\d{1,30})?$/.test(value)) return 'number';
	if (/^\d{4}-\d\d-\d\d$/.test(value)) return 'date';
	return value.includes('\n') || value.length > ONE_LINE ? 'long_text' : 'short_text';
}

export async function pack(
	from: Foreign,
	pace: Pace
): Promise<{ zip: Blob; notices: Foreign['notices'] }> {
	const zip = new JSZip();
	const schema = editorSchema();
	const notices = new Notices();
	const rows: Record<string, Row[]> = {};
	const add = (entity: string, row: Row) => ((rows[entity] ??= []).push(row), row.id);
	const by = uuid();
	const home = uuid();
	let key: string | null = null;
	const next = () => (key = keyBetween(key, null));

	const places = new Map<string, string>();
	const placeOf = (name: string) => {
		let id = places.get(name);
		if (!id) {
			id = add('subnotebook', { id: uuid(), fields: { name, sort_key: next(), owner_id: by } });
			places.set(name, id);
		}
		return id;
	};
	const subnotebookOf = (n: Pick<DetailedNote, 'place'>) =>
		n.place ? placeOf(n.place) : from.single ? null : placeOf(from.name);

	const ids = new Map(from.notes.map((n) => [n.path, uuid()]));
	const files = new Map(from.files.map((f) => [f.name, f]));
	const drawings = new Map((from.drawings ?? []).map((d) => [d.id, d]));
	for (const f of from.files) zip.file(`files/${f.name}`, f.bytes, packing(f.name));

	let lost = 0;
	const address = (href: string, fileOf: (name: string) => string | null): string | null => {
		if (href.startsWith('import-note:')) {
			const [path, at = ''] = href.slice(12).split('#', 2);
			const id = ids.get(path);
			if (!id) lost++;
			return id ? `/notes?note=${id}${at && `#${at}`}` : null;
		}
		if (href.startsWith('import:')) return fileOf(href.slice(7));
		return href.startsWith('import-') ? null : href;
	};

	for (const [i, n] of from.notes.entries()) {
		await pace.step((0.8 * i) / from.notes.length);
		const id = ids.get(n.path)!;
		const subnotebook = subnotebookOf(n);
		const times = {
			...(n.made ? { made: n.made } : {}),
			...((n.changed ?? n.made) ? { changed: n.changed ?? n.made } : {})
		};
		const parts = partsOf(n.body);
		if (parts.length > 1)
			notices.add(
				'changed',
				n.title,
				'A text longer than a note can be goes on in notes under it.'
			);
		for (const [k, blocks] of parts.entries()) {
			const own = k ? uuid() : id;
			const held = new Map<string, string>();
			const fileOf = (name: string): string | null => {
				const f = files.get(name);
				if (!f) return null;
				let at = held.get(name);
				if (!at) {
					at = add('note_attachment', {
						id: uuid(),
						path: `files/${name}`,
						...times,
						fields: { note_id: own, filename: name, mime: f.mime, uploaded_by: by }
					});
					held.set(name, at);
				}
				return `/api/v1/notebooks/${home}/attachments/${at}/file`;
			};
			const settle = (node: JSONContent): JSONContent[] => {
				if (node.type === 'image') {
					const src = address(String(node.attrs?.src ?? ''), fileOf);
					return src ? [{ ...node, attrs: { ...node.attrs, src }, ...marked(node) }] : [];
				}
				if (node.type === 'text') return [{ ...node, ...marked(node) }];
				if (!node.content) return [node];
				const only = node.type === 'paragraph' && node.content.length === 1 && node.content[0];
				const href = only && only.marks?.find((m) => m.type === 'link')?.attrs?.href;
				if (typeof href === 'string' && href.startsWith('import-drawing:')) {
					const d = drawings.get(href.slice(15));
					// Each drawing is on one note.
					drawings.delete(href.slice(15));
					if (!d) return [];
					return [drawingOn(own, d, fileOf)];
				}
				return [{ ...node, content: node.content.flatMap(settle) }];
			};
			const marked = (node: JSONContent) => {
				if (!node.marks) return {};
				const marks = node.marks.flatMap((m) => {
					if (m.type !== 'link') return [m];
					const href = address(String(m.attrs?.href ?? ''), fileOf);
					return href ? [{ ...m, attrs: { ...m.attrs, href } }] : [];
				});
				return { marks };
			};
			const drawingOn = (
				note: string,
				d: NonNullable<Foreign['drawings']>[number],
				fileOf: (name: string) => string | null
			): JSONContent => {
				const drawing = uuid();
				const shapes = new Map(d.shapes.map((s) => [s.id, uuid()]));
				const { name = '', grid = true, snap = true } = d.fields;
				add('note_drawing', {
					id: drawing,
					fields: { note_id: note, name, grid, snap, made_by: by }
				});
				for (const s of d.shapes) {
					const { box, points = null, kind, text = '', style = {}, sort_key } = s.fields;
					const end = (v: unknown) => shapes.get(String(v)) ?? null;
					const picture = d.pictures.get(String(s.fields.image_id));
					const image = picture ? /attachments\/([^/]+)/.exec(fileOf(picture) ?? '')?.[1] : null;
					add('drawing_shape', {
						id: shapes.get(s.id)!,
						fields: {
							...{ note_id: note, drawing_id: drawing, kind, box, points, text, style, sort_key },
							...{ from_id: end(s.fields.from_id), to_id: end(s.fields.to_id) },
							image_id: image ?? null
						}
					});
				}
				return {
					type: 'drawingEmbed',
					attrs: { id: drawing, name: String(name), src: '', size: null }
				};
			};

			const doc = `preston/text/${own}.yjs`;
			let body = docOf(blocks.flatMap(settle));
			try {
				schema.nodeFromJSON(body).check();
			} catch {
				// No reader makes such a text. Its words are worth more than its look.
				body = docOf(blocks.map((b) => ({ type: 'paragraph', content: [text(plain(b) || ' ')] })));
			}
			zip.file(doc, liveText(body, schema));
			if (!k) for (const name of n.attached ?? []) fileOf(name);
			const parent = n.parent === null ? null : (ids.get(n.parent) ?? null);
			add('note', {
				id: own,
				doc,
				...times,
				fields: {
					subnotebook_id: subnotebook,
					unfiled_by: subnotebook ? null : by,
					parent_id: k ? id : parent,
					created_by: by,
					title: k ? `${n.title.slice(0, 180)}, part ${k + 1}` : n.title,
					aliases: (!k && n.details?.aliases) || [],
					tags: n.details?.tags ?? [],
					sort_key: next(),
					pinned_at: n.pinned ? (n.changed ?? new Date().toISOString()) : null,
					archived_at: n.archived ? (n.changed ?? new Date().toISOString()) : null
				}
			});
			if (k) continue;
			const fields = [...(n.details?.fields ?? [])];
			if (n.details?.template) fields.unshift({ name: 'Type', value: n.details.template });
			for (const f of fields) {
				const to = f.link ? ids.get(f.link) : undefined;
				add('note_field', {
					id: uuid(),
					fields: {
						note_id: id,
						field_id: null,
						name: f.name,
						kind: to ? 'link' : fieldKind(f.value),
						value: to ?? f.value,
						sort_key: next()
					}
				});
			}
		}
	}
	notices.add('changed', '', 'Links to notes that aren’t there are now plain words.', lost);

	for (const t of from.templates ?? [])
		add('note_template', {
			id: uuid(),
			fields: { name: t.name, body: writeMarkdown(t.body), fields: [], tags: [], sort_key: next() }
		});

	const folders = new Map<string, string>();
	for (const f of from.loose ?? []) {
		const parts = f.path.split('/');
		const name = parts.pop()!;
		const place = places.get(parts[0]) ? parts.shift() : undefined;
		const subnotebook = subnotebookOf({ place });
		let folder: string | null = null;
		let at = subnotebook ?? '';
		for (const part of parts) {
			at += `/${part}`;
			const had = folders.get(at);
			const above: string | null = folder;
			folder =
				had ??
				add('folder', {
					id: uuid(),
					fields: { subnotebook_id: subnotebook, parent_id: above, name: part, made_by: by }
				});
			folders.set(at, folder);
		}
		const id = add('file', {
			id: uuid(),
			fields: { subnotebook_id: subnotebook, folder_id: folder, name, uploaded_by: by }
		});
		const path = `Files/${id}/${name}`;
		zip.file(path, f.bytes, packing(name));
		add('file_version', {
			id: uuid(),
			path,
			fields: { file_id: id, number: 1, mime: f.mime || typeOf(name), uploaded_by: by }
		});
	}
	if (!rows.note) throw new ImportError('There are no notes in that.');

	// What it is comes before its rows, which the server reads as they come.
	zip.file(
		'preston.json',
		JSON.stringify({
			format: 'preston',
			version: 1,
			made: new Date().toISOString(),
			what: from.single ? 'notes' : 'subnotebook',
			name: from.name,
			notebook: { id: home, name: from.name },
			by: { id: by, name: '' },
			people: {},
			history: false,
			rows
		}),
		packing('.json')
	);
	const out = await finish(zip, pace.part(0.8, 1));
	return { zip: out, notices: [...from.notices, ...notices.list()] };
}
