// Spell check that runs on the device. docs/third-party.md has the licenses of
// its dictionaries; static/dictionaries/index.json lists them.

export { languageFor, type Language } from './languages.js';
export {
	goToMisspelling,
	ignoreHere,
	misspellingAt,
	replaceMisspelling,
	setSpellingEnabled,
	spellingPlugin,
	suggestionsFor,
	type Misspelling,
	type SpellingPluginOptions
} from './plugin.js';
export { Spelling, type SpellingStatus } from './service.js';
export { wordsOf, type WordList } from './wordLists.js';
