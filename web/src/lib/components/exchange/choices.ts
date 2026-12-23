// What a person last chose when exporting a project, kept on this device, and
// those choices as the options each format takes.
import { NUMBER_STYLES, type ExportFormat, type ExportOptions } from '../../export';
import type { JobOptions } from '../../export/job';

/** What a project can be exported as: the formats of a book, or all of it (bookfile/). */
export type Format = ExportFormat | 'preston';

export const FORMATS = [
	'epub',
	'docx',
	'manuscript',
	'markdown',
	'html',
	'text',
	'preston'
] as const;

export const FORMAT_NAMES: Record<Format, string> = {
	epub: 'EPUB',
	docx: 'Word',
	manuscript: 'Standard manuscript',
	markdown: 'Markdown',
	html: 'HTML',
	text: 'Plain text',
	preston: 'Preston book file'
};
export const FORMAT_HINTS: Record<Format, string> = {
	epub: 'E-readers and stores',
	docx: 'Editors and agents',
	manuscript: 'Double-spaced Word file for submissions',
	markdown: 'One file or one per scene',
	html: 'A single web page',
	text: 'Words only',
	preston: 'Everything, to keep or to open in Preston'
};

export interface Choices {
	format: Format;
	/** The whole book, or the sections below. */
	whole: boolean;
	sections: string[];
	matter: boolean;
	/** A manuscript goes without front and back matter unless asked for. */
	manuscriptMatter: boolean;
	cover: boolean;
	numbers: (typeof NUMBER_STYLES)[number];
	numberWords: boolean;
	titles: boolean;
	sceneTitles: boolean;
	separator: string;
	titlePage: boolean;
	contents: boolean;
	paragraphs: 'indented' | 'spaced';
	page: 'auto' | 'letter' | 'a4';
	layout: 'file' | 'folder';
	wrap: boolean;
	form: 'novel' | 'story';
	name: string;
	contact: string;
	penName: string;
	surname: string;
	shortTitle: string;
	endMark: string;
}

export const DEFAULTS: Choices = {
	format: 'epub',
	whole: true,
	sections: [],
	matter: true,
	manuscriptMatter: false,
	cover: true,
	numbers: 'words',
	numberWords: true,
	titles: true,
	sceneTitles: false,
	separator: '* * *',
	titlePage: true,
	contents: true,
	paragraphs: 'indented',
	page: 'auto',
	layout: 'file',
	wrap: false,
	form: 'novel',
	name: '',
	contact: '',
	penName: '',
	surname: '',
	shortTitle: '',
	endMark: 'END'
};

/** The values a choice may have, where not any of its kind will do. */
const ALLOWED: { [K in keyof Choices]?: readonly Choices[K][] } = {
	format: FORMATS,
	numbers: NUMBER_STYLES,
	paragraphs: ['indented', 'spaced'],
	page: ['auto', 'letter', 'a4'],
	layout: ['file', 'folder'],
	form: ['novel', 'story']
};
/** Who the writer is, which is the same in their next project. */
const WRITER = ['name', 'contact', 'penName', 'surname'] as const;
/** The longest any text here is, contact details and all. */
const LONGEST = 2000;

/** What was kept, with anything that is not as it should be left at its default. */
export function readChoices(kept: unknown): Choices {
	const out: Record<string, unknown> = { ...DEFAULTS };
	if (!kept || typeof kept !== 'object') return DEFAULTS;
	for (const [key, value] of Object.entries(kept)) {
		if (!Object.hasOwn(DEFAULTS, key)) continue;
		const allowed = ALLOWED[key as keyof Choices] as readonly unknown[] | undefined;
		const fits =
			key === 'sections'
				? Array.isArray(value) && value.every((id) => typeof id === 'string')
				: typeof value === typeof out[key] && (!allowed || allowed.includes(value));
		if (fits) out[key] = typeof value === 'string' ? value.slice(0, LONGEST) : value;
	}
	return out as unknown as Choices;
}

const KEY = 'preston.export';
/** How many projects are remembered, the latest of them. */
const KEEP = 100;

interface Kept {
	projects: Record<string, unknown>;
	writer: Record<string, unknown>;
}

function kept(): Kept {
	const plain = (v: unknown) =>
		v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
	try {
		const all = plain(JSON.parse(localStorage.getItem(KEY) ?? '{}'));
		return { projects: plain(all.projects), writer: plain(all.writer) };
	} catch {
		return { projects: {}, writer: {} };
	}
}

/** The choices last made for a project; in one never exported, only who the writer is. */
export function lastChoices(projectId: string): Choices {
	const { projects, writer } = kept();
	return readChoices(Object.hasOwn(projects, projectId) ? projects[projectId] : writer);
}

export function keepChoices(projectId: string, choices: Choices): void {
	const { projects } = kept();
	// Put last, as the latest used.
	delete projects[projectId];
	projects[projectId] = choices;
	const writer = Object.fromEntries(WRITER.map((k) => [k, choices[k]]));
	try {
		localStorage.setItem(
			KEY,
			JSON.stringify({
				projects: Object.fromEntries(Object.entries(projects).slice(-KEEP)),
				writer
			})
		);
	} catch {
		// Not remembered, then.
	}
}

/** The options a format takes, from the choices that matter to it. */
export function optionsFor<F extends ExportFormat>(
	format: F,
	c: Choices,
	job: JobOptions = {}
): ExportOptions[F] {
	const { signal, onProgress } = job;
	const sections = c.whole ? undefined : [...c.sections];
	const order = {
		sections,
		signal,
		onProgress,
		matter: c.matter,
		numbers: c.numbers,
		numberWords: c.numberWords,
		titles: c.titles,
		sceneTitles: c.sceneTitles,
		separator: c.separator,
		titlePage: c.titlePage,
		contents: c.contents
	};
	const page = c.page === 'auto' ? undefined : c.page;
	const options: ExportOptions = {
		epub: { ...order, cover: c.cover, paragraphs: c.paragraphs },
		docx: { ...order, cover: c.cover, paragraphs: c.paragraphs, page },
		html: { ...order, cover: c.cover, paragraphs: c.paragraphs },
		markdown: { ...order, cover: c.cover, layout: c.layout },
		text: { ...order, wrap: c.wrap ? 72 : 0 },
		manuscript: {
			sections,
			signal,
			onProgress,
			matter: c.manuscriptMatter,
			numbers: c.numbers,
			numberWords: c.numberWords,
			titles: c.titles,
			sceneTitles: c.sceneTitles,
			form: c.form,
			name: c.name,
			contact: c.contact,
			penName: c.penName,
			surname: c.surname,
			shortTitle: c.shortTitle,
			endMark: c.endMark,
			page
		}
	};
	return options[format];
}
