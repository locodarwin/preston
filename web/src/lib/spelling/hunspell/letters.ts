// The letter case of a word, as spelling needs it.

export type Case = 'none' | 'first' | 'all' | 'mixed';

export function caseOf(word: string, language = ''): Case {
	const lower = lowerCase(word, language);
	if (word === lower) return 'none';
	// A word of one letter counts as its first letter, not as all of it.
	if (word === upperCase(word, language) && Array.from(word).length > 1) return 'all';
	return word === capital(lower, language) ? 'first' : 'mixed';
}

// Turkish, Azerbaijani and Crimean Tatar pair i with İ, and ı with I.
const dotted = (language: string) =>
	language === 'tr' || language === 'az' || language === 'crh' ? 'tr' : 'en';

export const lowerCase = (word: string, language = '') => word.toLocaleLowerCase(dotted(language));
export const upperCase = (word: string, language = '') => word.toLocaleUpperCase(dotted(language));

export function capital(word: string, language = ''): string {
	const first = String.fromCodePoint(...(word ? [word.codePointAt(0)!] : []));
	const upper = upperCase(first, language);
	// "ß" becomes "SS" and "ŉ" becomes "ʼN": no word starts so when only its
	// first letter is a capital.
	return (upper.length > first.length ? first : upper) + word.slice(first.length);
}
