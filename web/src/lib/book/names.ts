// The words the app has for project types, statuses, and the parts of a book.
import { writeNumber } from './writeNumber';
import type { ProjectStatus, ProjectType } from '../sync/entities';
import type { SectionKind, SectionRole } from './types';

export const TYPE_NAMES: Record<ProjectType, string> = {
	novel: 'Novel',
	novella: 'Novella',
	short_story: 'Short story',
	collection: 'Collection',
	memoir: 'Memoir',
	nonfiction: 'Nonfiction',
	essay: 'Essay',
	poetry: 'Poetry',
	screenplay: 'Screenplay',
	stage_play: 'Stage play',
	comic: 'Comic script',
	other: 'Other'
};

export const STATUS_NAMES: Record<ProjectStatus, string> = {
	idea: 'Idea',
	planning: 'Planning',
	drafting: 'Drafting',
	revising: 'Revising',
	finished: 'Finished',
	published: 'Published'
};

export const KIND_NAMES: Record<SectionKind, string> = {
	part: 'Part',
	chapter: 'Chapter',
	scene: 'Scene',
	matter: 'Page'
};

export const ROLE_NAMES: Record<Exclude<SectionRole, ''>, string> = {
	'title-page': 'Title page',
	copyright: 'Copyright',
	dedication: 'Dedication',
	epigraph: 'Epigraph',
	contents: 'Contents',
	foreword: 'Foreword',
	preface: 'Preface',
	introduction: 'Introduction',
	prologue: 'Prologue',
	interlude: 'Interlude',
	epilogue: 'Epilogue',
	afterword: 'Afterword',
	acknowledgments: 'Acknowledgments',
	'about-author': 'About the author',
	'also-by': 'Also by the author',
	other: 'Other page'
};

/** The pages offered before and after a book's text, in the order they usually come. */
export const FRONT_MATTER = [
	'title-page',
	'copyright',
	'dedication',
	'epigraph',
	'contents',
	'foreword',
	'preface',
	'introduction'
] as const satisfies SectionRole[];
export const BACK_MATTER = [
	'afterword',
	'acknowledgments',
	'about-author',
	'also-by',
	'other'
] as const satisfies SectionRole[];

/**
 * The sections a new project of a type starts with, each inside the one
 * before: a chapter with a scene in it, or one scene to write in.
 */
export function starterSections(type: ProjectType): SectionKind[] {
	switch (type) {
		case 'novel':
		case 'novella':
		case 'memoir':
		case 'nonfiction':
			return ['chapter', 'scene'];
		default:
			return ['scene'];
	}
}

/**
 * What to call a section where its name is shown: its title, with a
 * chapter's number before it, or what it is when it has no title. A chapter
 * known by its number alone is written as its heading in the text is
 * (Chapter One; in digits where the book is not in English).
 */
export function sectionName(
	s: { kind: SectionKind; role: SectionRole; title: string },
	number?: number,
	language = 'en'
): string {
	const title = s.title.trim();
	const written = number ? writeNumber(number, 'words', language) : '';
	if (s.kind === 'part')
		return [number ? `Part ${written}` : title ? '' : 'Part', title].filter(Boolean).join(': ');
	if (s.kind === 'chapter' && number) return title ? `${number}. ${title}` : `Chapter ${written}`;
	if (title) return title;
	return s.role ? ROLE_NAMES[s.role] : `Untitled ${KIND_NAMES[s.kind].toLowerCase()}`;
}
