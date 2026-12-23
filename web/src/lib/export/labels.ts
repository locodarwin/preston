// The words an export adds to a book itself, in the book's language where they
// are known: "Chapter Three", "Contents", the names of untitled pages.
import type { SectionRole } from '../book/types';

export { NUMBER_STYLES, writeNumber, type NumberStyle } from '../book/writeNumber';

interface Words {
	chapter: (n: string) => string;
	part: (n: string) => string;
	contents: string;
	cover: string;
}
const before = (word: string) => (n: string) => `${word} ${n}`;

const WORDS: Record<string, Words> = {
	en: { chapter: before('Chapter'), part: before('Part'), contents: 'Contents', cover: 'Cover' },
	fr: {
		chapter: before('Chapitre'),
		part: before('Partie'),
		contents: 'Table des matières',
		cover: 'Couverture'
	},
	de: { chapter: before('Kapitel'), part: before('Teil'), contents: 'Inhalt', cover: 'Umschlag' },
	es: { chapter: before('Capítulo'), part: before('Parte'), contents: 'Índice', cover: 'Cubierta' },
	it: {
		chapter: before('Capitolo'),
		part: before('Parte'),
		contents: 'Indice',
		cover: 'Copertina'
	},
	pt: { chapter: before('Capítulo'), part: before('Parte'), contents: 'Índice', cover: 'Capa' },
	nl: { chapter: before('Hoofdstuk'), part: before('Deel'), contents: 'Inhoud', cover: 'Omslag' },
	sv: { chapter: before('Kapitel'), part: before('Del'), contents: 'Innehåll', cover: 'Omslag' },
	da: { chapter: before('Kapitel'), part: before('Del'), contents: 'Indhold', cover: 'Omslag' },
	nb: { chapter: before('Kapittel'), part: before('Del'), contents: 'Innhold', cover: 'Omslag' },
	pl: {
		chapter: before('Rozdział'),
		part: before('Część'),
		contents: 'Spis treści',
		cover: 'Okładka'
	},
	ru: { chapter: before('Глава'), part: before('Часть'), contents: 'Содержание', cover: 'Обложка' },
	ar: { chapter: before('الفصل'), part: before('الجزء'), contents: 'المحتويات', cover: 'الغلاف' },
	he: { chapter: before('פרק'), part: before('חלק'), contents: 'תוכן העניינים', cover: 'כריכה' },
	ja: { chapter: (n) => `第${n}章`, part: (n) => `第${n}部`, contents: '目次', cover: '表紙' },
	zh: { chapter: (n) => `第${n}章`, part: (n) => `第${n}部`, contents: '目录', cover: '封面' },
	ko: { chapter: (n) => `제${n}장`, part: (n) => `제${n}부`, contents: '차례', cover: '표지' }
};

/** The words for a language, by its base ("en"): English where they are not known. */
export function wordsFor(base: string): Words {
	const same: Record<string, string> = { no: 'nb', nn: 'nb', iw: 'he' };
	const key = same[base] ?? base;
	return Object.hasOwn(WORDS, key) ? WORDS[key] : WORDS.en;
}

/** What an untitled page is called in a table of contents. */
export const ROLE_NAMES: Record<Exclude<SectionRole, ''>, string> = {
	'title-page': 'Title Page',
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
	'about-author': 'About the Author',
	'also-by': 'Also By',
	other: 'Untitled'
};
