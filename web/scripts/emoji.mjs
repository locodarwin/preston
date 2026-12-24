// Makes src/lib/docs/emojiList.ts, the emoji that `:` offers in a text, from the gemoji
// package (MIT), which has GitHub's names and words for them:
//
//   npm pack gemoji && tar xzf gemoji-*.tgz
//   node scripts/emoji.mjs package/index.js

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const from = process.argv[2];
if (!from) throw new Error('Give the path of the package: node scripts/emoji.mjs package/index.js');
const { gemoji } = await import(pathToFileURL(resolve(from)).href);

const lines = gemoji.map(({ emoji, names, tags, description }) => {
	const said = new Set(names.join('_').toLowerCase().split('_'));
	const words = [...tags, ...description.toLowerCase().split(/[^\p{L}\p{N}]+/u)]
		.flatMap((w) => w.toLowerCase().split(/\s+/))
		.filter((w) => w && !said.has(w));
	return [emoji, names.join(' '), [...new Set(words)].join(' ')].join('|');
});
writeFileSync(
	new URL('../src/lib/docs/emojiList.ts', import.meta.url),
	`// Made by scripts/emoji.mjs from gemoji, https://github.com/wooorm/gemoji:
// Copyright (c) 2014 Titus Wormer, MIT license (docs/third-party.md).
// An emoji a line, with its names, and other words that find it.
export const EMOJI = \`
${lines.join('\n')}
\`;
`
);
console.log(`${lines.length} emoji`);
