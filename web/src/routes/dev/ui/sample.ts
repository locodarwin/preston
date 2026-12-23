// A small library for the style guide: a series of two books with a few
// sections, a bible, notes and files. It lives in memory only
// (engine.sample): what is done to it on the page is never saved.
import { DEFAULTS, type Entity } from '#lib/sync/entities.js';
import type { Row } from '#lib/sync/replica.svelte.js';
import { builtInTemplateId, spaceId } from '#lib/sync/spaces.js';

export const SAMPLE_WS = 'style-guide';
export const SAMPLE_ME = 'u-sample';
export const SAMPLE_PROJECT = 'p-garden';
/** The series' bible, which both books show, and the first page of it. */
const BIBLE = spaceId('se-garden', 'bible');
export const GARDEN_PAGE = '7c2b9f10-4d1e-4b57-8a3c-91d0e5f6a7b8';
const PERSON = builtInTemplateId(SAMPLE_WS, 'character');
/** A page under it, linked to from it, as the app's links need an ID of this shape. */
export const PLANTING = '5a1e0c3e-2b7d-4f6a-9c1e-3d8b2a7f4e10';
const pageLink = (id: string) => `/pages?page=${id}`;

/** A moment some days from now, at an hour of that day, as the server keeps them. */
function at(offset: number, hour = 12): string {
	const d = new Date();
	d.setDate(d.getDate() + offset);
	d.setHours(hour, 0, 0, 0);
	return d.toISOString();
}

const row = (entity: Entity, id: string, values: Record<string, unknown>): Row => ({
	entity,
	id,
	values: { ...DEFAULTS[entity], ...values },
	clocks: {}
});

const section = (id: string, kind: string, parent: string | null, title: string, body = '') =>
	row('section', id, {
		project_id: SAMPLE_PROJECT,
		parent_id: parent,
		kind,
		title,
		body,
		sort_key: `a${id.slice(-1)}`
	});

export function sampleRows(): Row[] {
	return [
		row('series', 'se-garden', { name: 'The Walled Garden', sort_key: 'a0' }),
		row('project', SAMPLE_PROJECT, {
			name: 'The Walled Garden',
			type: 'novel',
			status: 'drafting',
			author_name: 'Sam Rivera',
			series_id: 'se-garden',
			series_number: '1',
			color: 'green',
			sort_key: 'a0'
		}),
		row('project', 'p-orchard', {
			name: 'Windfall',
			type: 'novel',
			status: 'planning',
			author_name: 'Sam Rivera',
			series_id: 'se-garden',
			series_number: '2',
			color: 'orange',
			sort_key: 'a1'
		}),
		section('sc-part0', 'part', null, 'Spring'),
		section('sc-1', 'chapter', 'sc-part0', 'The gate'),
		section('sc-frost0', 'scene', 'sc-1', 'Frost', 'The key would not turn. She tried again.'),
		section('sc-grew1', 'scene', 'sc-1', 'What grew there', 'Nothing, at first. Then crocuses.'),
		section('sc-2', 'chapter', 'sc-part0', 'The gardener'),
		row('space', BIBLE, { series_id: 'se-garden', kind: 'bible' }),
		row('page_template', PERSON, {
			name: 'Character',
			color: 'teal',
			recognized: true,
			fields: [{ id: 'f-age', name: 'Age', kind: 'short_text' }],
			body: '## Who they are',
			sort_key: 'a0'
		}),
		row('page', GARDEN_PAGE, {
			space_id: BIBLE,
			title: 'The garden',
			body: [
				`Everything about the garden that is not in the book. Sowing dates are in the [Planting calendar](${pageLink(PLANTING)}).`,
				'## This year',
				'- [x] Tomatoes along the south fence\n- [ ] **Beans** where the squash was last year',
				'> [!TIP]\n> Water in the morning, before the heat.',
				'| Bed | Size | Sun |\n| --- | ---: | --- |\n| North | 4 x 8 | Full |\n| South | 4 x 4 | Half |',
				'```python\n# Soil test, in parts per million\nreadings = {"N": 40, "P": 22}\n```'
			].join('\n\n'),
			sort_key: 'a0'
		}),
		row('page_thread', 'th-beans', {
			page_id: GARDEN_PAGE,
			created_by: 'u-pia',
			quote: 'where the squash was last year',
			anchor: ''
		}),
		row('page_comment', 'pc-beans', {
			page_id: GARDEN_PAGE,
			thread_id: 'th-beans',
			author_id: 'u-pia',
			body: 'Should we rest this bed instead?'
		}),
		row('page_thread', 'th-fence', {
			page_id: GARDEN_PAGE,
			created_by: SAMPLE_ME,
			quote: 'along the south fence',
			anchor: '',
			resolved_at: '2026-10-20T12:00:00Z'
		}),
		row('page_comment', 'pc-fence', {
			page_id: GARDEN_PAGE,
			thread_id: 'th-fence',
			author_id: SAMPLE_ME,
			body: 'Or the north one? It gets less wind.'
		}),
		row('page', PLANTING, {
			space_id: BIBLE,
			parent_id: GARDEN_PAGE,
			title: 'Planting calendar',
			body: `Start peppers indoors in *late February*. Back to the [Garden](${pageLink(GARDEN_PAGE)}).`,
			sort_key: 'a0'
		}),
		row('page', 'pg-frost', {
			space_id: BIBLE,
			parent_id: PLANTING,
			title: 'Frost dates',
			sort_key: 'a0',
			// Locked, so the tree shows how a locked page looks.
			locked_by: SAMPLE_ME,
			locked_at: '2026-03-01T09:00:00Z'
		}),
		row('page', 'pg-suppliers', {
			space_id: BIBLE,
			parent_id: GARDEN_PAGE,
			title: 'Suppliers',
			sort_key: 'a1'
		}),
		row('page', 'pg-hale', {
			space_id: BIBLE,
			title: 'Mr. Hale',
			template_id: PERSON,
			aliases: ['the gardener'],
			body: 'He came with the house.',
			sort_key: 'a1'
		}),
		row('page_field', 'pf-hale-age', {
			page_id: 'pg-hale',
			field_id: 'f-age',
			name: 'Age',
			kind: 'short_text',
			value: '71',
			sort_key: 'a0'
		}),
		// The Garden's files: a folder, and files with their versions.
		row('folder', 'fo-photos', { project_id: SAMPLE_PROJECT, name: 'Photos', made_by: SAMPLE_ME }),
		...sampleFile('fi-plan', 'Bed plan.pdf', 'application/pdf', 184_320, 2, null),
		...sampleFile(
			'fi-seeds',
			'Seed order.xlsx',
			'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
			21_504,
			1,
			null,
			'u-dana'
		),
		...sampleFile('fi-notes', 'Notes.md', 'text/markdown', 2_048, 3, null, SAMPLE_ME),
		...sampleFile('fi-beds', 'beds.png', 'image/png', 412_000, 1, 'fo-photos')
	];
}

/**
 * A file in the Garden's files with its versions, the last one changed a day
 * ago, and checked out since then by heldBy when given.
 */
function sampleFile(
	id: string,
	name: string,
	mime: string,
	size: number,
	versions: number,
	folder: string | null,
	heldBy: string | null = null
): Row[] {
	const out = [
		row('file', id, {
			project_id: SAMPLE_PROJECT,
			folder_id: folder,
			name,
			uploaded_by: SAMPLE_ME,
			...(heldBy ? { checked_out_by: heldBy, checked_out_at: at(-1) } : {})
		})
	];
	for (let n = 1; n <= versions; n++) {
		const hlc = `${String(Date.parse(at(n - versions - 1))).padStart(13, '0')}-0000-sample`;
		const v = row('file_version', `${id}-v${n}`, {
			file_id: id,
			number: n,
			mime,
			size: size + n * 100,
			storage_key: 'sample',
			uploaded_by: SAMPLE_ME
		});
		out.push({ ...v, clocks: { storage_key: hlc, file_id: hlc } });
	}
	return out;
}
