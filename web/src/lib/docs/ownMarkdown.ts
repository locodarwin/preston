// Markdown for an editor, or for reading text without one. The package keeps a parser
// that everything shares unless it is given one, and puts what each editor adds to it on top
// of what is there: it then holds on to every editor there was, and asks each of them about
// every line it reads. So each gets a parser of its own here, and it goes with it.
import type { AnyExtension, JSONContent } from '@tiptap/core';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import {
	Lexer,
	Marked,
	Tokenizer,
	type marked,
	type TokenizerAndRendererExtension,
	type TokenizerThis,
	type Tokens
} from 'marked';
import { writeMarkdown } from './writeMarkdown';

export type { MarkdownManager };

/** What was escaped as Markdown, as it was. */
const unescaped = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1');

/** What begins or ends a mark, which no address goes over. */
const MARK = /(?<!\\)(?:[*`[\]]|~~|_(?![\p{L}\p{N}])|\\(?:\n|$)|&#\d)/u;

/** Markdown's own rules for what opens and closes bold and italics. */
const { emStrongLDelim, emStrongRDelimAst, emStrongRDelimUnd } = Lexer.rules.inline.normal;

/**
 * The reader's own, but for two things. Next to strikethrough its rules for bold and italics
 * take the ~ for a letter, which neither Markdown nor the server does. And an address written out
 * among words is a link, without the escapes it has as words.
 */
function own(): typeof marked {
	const m = new Marked();
	m.use({
		tokenizer: {
			emStrong(...at) {
				const { rules } = this;
				const inline = { ...rules.inline, emStrongLDelim, emStrongRDelimAst, emStrongRDelimUnd };
				this.rules = { ...rules, inline };
				try {
					return Tokenizer.prototype.emStrong.apply(this, at);
				} finally {
					this.rules = rules;
				}
			},
			url(src) {
				const end = MARK.exec(src)?.index ?? src.length;
				const link = Tokenizer.prototype.url.call(this, src.slice(0, end)) as
					Tokens.Link | undefined;
				if (!link) return undefined;
				// It leaves out a mark at the end, and so has to leave out its backslash.
				if (/(?<!\\)(?:\\\\)*\\$/.test(link.raw))
					for (const key of ['raw', 'text', 'href'] as const) link[key] = link[key].slice(0, -1);
				const text = unescaped(link.text);
				const href = unescaped(link.href)
					.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
					.replaceAll('&lt;', '<')
					.replaceAll('&amp;', '&');
				return { ...link, href, text, tokens: [{ type: 'text', raw: text, text }] };
			}
		}
	});
	return m as unknown as typeof marked;
}

/**
 * A parser as the package is to have it, whoever made it. A reader of blocks says where the
 * next one it knows begins, so that a paragraph ends there. It is asked from the paragraph's
 * second character on, and took that for the beginning of a line: words that begin with code
 * naming a block ("`<details>` folds") were torn in two after its first mark.
 */
function fromSecond(parser: typeof marked): typeof marked {
	const use = parser.use.bind(parser);
	const whole = (e: TokenizerAndRendererExtension) => {
		if (!('level' in e) || e.level !== 'block' || !e.start) return e;
		const { start } = e;
		return {
			...e,
			start(this: TokenizerThis, src: string) {
				const at = start.call(this, `.${src}`);
				return typeof at === 'number' && at > 0 ? at - 1 : -1;
			}
		};
	};
	parser.use = (...added) =>
		use(...added.map((a) => ({ ...a, extensions: a.extensions?.map(whole) })));
	return parser;
}

type Write = (doc: JSONContent) => string;

/**
 * The Markdown extension for one editor. Another editor needs another one. A note is written
 * as the server writes it, and null leaves the writing to the package, as comments do.
 */
export const editorMarkdown = (parser = own(), write: Write | null = writeMarkdown) =>
	Markdown.extend({
		onBeforeCreate(event) {
			this.parent?.(event);
			if (write) this.storage.manager.serialize = write;
		}
	}).configure({ marked: fromSecond(parser) });

/** Reads and writes Markdown with no editor. Making one takes longer than reading a note with it. */
export function markdownReader(
	extensions: AnyExtension[],
	parser = own(),
	write: Write | null = writeMarkdown
) {
	const manager = new MarkdownManager({ marked: fromSecond(parser), extensions });
	if (write) manager.serialize = write;
	return manager;
}
