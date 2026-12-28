// Markdown that comes as plain words: what a Copy button gives, a file open in a text editor,
// or a terminal. It is read as Markdown only when it surely is some: a script's comments begin
// with "#" too, and a settings file has dashes. Ctrl+Shift+V puts in the words as they are.

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const BOX = /^\s*[-*+] \[[ xX]\] \S/;
const BULLET = /^\s*[-*+] \S/;
const NUMBER = /^\s*\d{1,3}[.)] \S/;
/** The line under a table's first: "| --- | ---: |". */
const RULE = /^ {0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
const BOLD = /(?<![\w*])\*\*[^\s*](?:[^*\n]*[^\s*])?\*\*(?![\w*])/;
const LINK = /\[[^\]\n]+\]\((?:https?:\/\/|mailto:|\/)[^\s)]+\)/;
/** What a line of a program, or of its settings, has and a sentence has not. */
const CODE = /[;{}]\s*$|\):\s*$|^\s*(?:- )?[a-z_][\w.-]*:(?:\s|$)|^\s*[\w.$]+ ?=(?:=|>)? ?\S/;

/** Whether words are Markdown, and not only words with a mark or two among them. */
export function isMarkdown(text: string): boolean {
	const all = text.split('\n');
	if (all[0].startsWith('#!')) return false;
	const lines: string[] = [];
	let fence = '';
	let fenced = false;
	for (const line of all) {
		const mark = FENCE.exec(line)?.[1];
		if (fence) {
			if (mark?.startsWith(fence)) [fence, fenced] = ['', true];
		} else if (mark) fence = mark;
		else if (line.trim()) lines.push(line);
	}
	if (fenced || lines.some((l) => BOX.test(l))) return true;
	if (lines.some((l, i) => i && RULE.test(l) && lines[i - 1].includes('|'))) return true;
	if (lines.filter((l) => CODE.test(l)).length * 5 > lines.length) return false;
	const some = (what: RegExp) => lines.some((l) => what.test(l));
	if (some(/^ {0,3}#{2,6} \S/) || some(BOLD) || some(LINK)) return true;
	if (lines.filter((l) => BULLET.test(l)).length > 1) return true;
	// One alone may be anything; two kinds are no accident.
	const signs = [
		/^# \S/,
		BULLET,
		NUMBER,
		/^ {0,3}> ?\S/,
		/(?<!`)`[^`\n]+`(?!`)/,
		/^ {0,3}---+\s*$/
	];
	return signs.filter(some).length > 1 || (/^# \S/.test(all[0]) && all[1]?.trim() === '');
}

/** The tables a terminal draws with lines, as Markdown's. */
export function drawnTables(text: string): string {
	const out: string[] = [];
	let rows: string[][] = [];
	/** Whether what comes next is another line of the last row, wrapped, and how many rules there were. */
	let open = false;
	let rules = 0;
	const end = () => {
		if (!rows.length) return;
		const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
		const [head, ...body] = rows;
		out.push(row(head), row(head.map(() => '---')), ...body.map(row), '');
		[rows, open, rules] = [[], false, 0];
	};
	const lines = text.split('\n');
	const isRule = (l = '') => /^\s*[├┣╞╟╠][─━═┼╋╪╫╬┿╂]+[┤┫╡╢╣]\s*$/.test(l);
	// With a rule under the first row alone, each line is a row.
	const ruled = (at: number) => {
		let n = 0;
		for (let i = at; /^\s*[│┃║├┣╞╟╠]/.test(lines[i] ?? ''); i++) if (isRule(lines[i])) n++;
		return n;
	};
	lines.forEach((line, i) => {
		if (/^\s*[┌┏╔╒╓][─━═┬┳╦╤╥]+[┐┓╗╕╖]\s*$/.test(line)) {
			end();
			rules = ruled(i + 1);
		} else if (rules && isRule(line)) open = false;
		else if (rules && /^\s*[│┃║].*[│┃║]\s*$/.test(line)) {
			const cells = line
				.trim()
				.slice(1, -1)
				.split(/[│┃║]/)
				.map((c) => c.trim().replaceAll('|', '\\|'));
			const last = rows.at(-1);
			if (open && last && (rules > 1 || rows.length === 1))
				cells.forEach((c, at) => (last[at] = `${last[at] ?? ''} ${c}`.trim()));
			else rows.push(cells);
			open = true;
		} else if (rows.length && /^\s*[└┗╚╘╙][─━═┴┻╩╧╨]+[┘┛╝╛╜]\s*$/.test(line)) end();
		else {
			end();
			rules = 0;
			out.push(line);
		}
	});
	end();
	return out.join('\n');
}

/** Plain words as the Markdown they are, or null when they are not. */
export function markdownIn(words: string): string | null {
	const text = drawnTables(words.replace(/\r\n?/g, '\n')).replace(/^\n+|\s+$/g, '');
	return isMarkdown(text) ? text : null;
}
