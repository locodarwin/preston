// Addresses of images, pure: where Preston serves a note's file, and
// telling those from other sites' images. Small, for the comments' reader
// and the editor alike.

/** Where a note's file is served. */
export const fileUrl = (ws: string, attachmentId: string) =>
	`/api/v1/notebooks/${ws}/attachments/${attachmentId}/file`;

/** The attachment an address of this Preston serves, as fileUrl writes it, or null. */
export function attachmentOf(src: string): { ws: string; id: string } | null {
	const m =
		/^\/api\/v1\/notebooks\/([A-Za-z0-9-]{1,64})\/attachments\/([A-Za-z0-9-]{1,64})\/file$/.exec(
			src
		);
	return m ? { ws: m[1], id: m[2] } : null;
}

/** Which row an address of this Preston's files is that of: a note's file, or a version of one in Files. */
export function keptAt(
	src: string
): { ws: string; id: string; entity: 'note_attachment' | 'file_version' } | null {
	const m =
		/^\/api\/v1\/notebooks\/([\w-]{1,64})\/(attachments|file-versions)\/([\w-]{1,64})\/file$/.exec(
			src
		);
	if (!m) return null;
	return {
		ws: m[1],
		id: m[3],
		entity: m[2] === 'attachments' ? 'note_attachment' : 'file_version'
	};
}

/** A note's file, as far as replacing its picture goes: whose note, and whether it is gone. */
export interface PictureRow {
	note_id?: unknown;
	deleted_at?: unknown;
}

/**
 * The note file a drawing's picture is, when it is one of this note's own in
 * this notebook, or null. The block's address is only what the document says,
 * which anyone who edits the note can set; only such a file is fetched to
 * compare, and taken out when the picture is made again.
 */
export function ownPicture(
	ws: string,
	noteId: string,
	src: string,
	rowOf: (id: string) => PictureRow | undefined
): string | null {
	const file = attachmentOf(src);
	if (!file || file.ws !== ws) return null;
	const row = rowOf(file.id);
	return row && row.note_id === noteId && row.deleted_at == null ? file.id : null;
}

/** An image's alt text to start with: its file name without the extension. */
export const altOf = (filename: string) => filename.replace(/\.[a-z0-9]+$/i, '');

/** Whether an address is another site's image, by how it ends: what pasting it puts in as one. */
export function imageAddress(text: string): string | null {
	const t = text.trim();
	if (!/^https?:\/\/\S+$/i.test(t)) return null;
	try {
		const u = new URL(t);
		return /\.(png|jpe?g|gif|webp|svg)$/i.test(u.pathname) ? u.href : null;
	} catch {
		return null;
	}
}

/**
 * Where an image's address leads, read as the browser reads it (so `\\host`,
 * `http:host` and tabs inside it go where the browser would go): `own` for
 * this Preston's, `outside` for another site's, which Preston never loads, and
 * `none` for anything that is not a web address, never drawn as a picture.
 * href is the address as read, the one to use.
 */
export function imageSource(
	src: string,
	base = globalThis.location?.href ?? 'http://localhost/'
): { kind: 'own' | 'outside' | 'none'; href: string } {
	let u: URL;
	try {
		u = new URL(src, base);
	} catch {
		return { kind: 'none', href: '' };
	}
	if (u.protocol !== 'http:' && u.protocol !== 'https:') return { kind: 'none', href: u.href };
	return { kind: u.origin === new URL(base).origin ? 'own' : 'outside', href: u.href };
}

/** Whether an image's address is another site's, which Preston never loads. */
export const outsideImage = (src: string, base?: string) =>
	imageSource(src, base).kind === 'outside';
