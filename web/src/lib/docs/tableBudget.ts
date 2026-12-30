// A Markdown table's rows each get as many cells as its header is wide, whatever is written in
// them, so a few thousand characters could ask for millions. Every reader of tables here holds
// them to a number.
import { Tokenizer, type Tokens } from 'marked';

/** How many cells the tables of one text may have together, as on the server (maxCells). */
const MAX_CELLS = 50_000;

/** The cells that the table a text begins with would have. */
function cellsOf(src: string): number {
	const end = src.search(/\n[ \t]*(?:\n|$)/);
	const lines = (end < 0 ? src : src.slice(0, end)).split('\n');
	return (lines[1] ?? '').split('|').length * lines.length;
}

/** Reads a table as the package does, but leaves one past what a text may have as words. */
export function boundedTable(): (this: Tokenizer, src: string) => Tokens.Table | undefined {
	const read = new WeakMap<object, number>();
	return function (src) {
		if (!this.rules.block.table.test(src)) return undefined;
		const all = (read.get(this.lexer) ?? 0) + cellsOf(src);
		if (all > MAX_CELLS) return undefined;
		read.set(this.lexer, all);
		return Tokenizer.prototype.table.call(this, src) as Tokens.Table | undefined;
	};
}
