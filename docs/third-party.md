# Third-party material

Preston is under the MIT license. This page lists what comes with it that other people made and that is not a package in `web/package.json` or `server/go.mod`.

## Spelling dictionaries

They are in `web/static/dictionaries/`, each with its notices beside it in a `LICENSE.txt` that ships with the app.

| Files                                        | From                                                                                                                                  | License                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `en-US/en-US.aff.txt`, `en-US/en-US.dic.txt` | en_US, version 2026.02.25, from [SCOWL](https://wordlist.aspell.net) by Kevin Atkinson. Unmodified apart from the names of the files. | The SCOWL permission notice, and a BSD-style license for the affix file (Geoff Kuenning) |
| `en-GB/en-GB.aff.txt`, `en-GB/en-GB.dic.txt` | en_GB-ise, the same version. Unmodified apart from the names of the files.                                                            | The same                                                                                 |
| `en-GB/ize.dic.txt`                          | The entries en_GB-ize has and en_GB-ise does not, the same version                                                                    | The same. A modified version                                                             |
| `en/accents.dic.txt`                         | The entries of en_US-large with accented letters, the same version                                                                    | The same. A modified version                                                             |
| `en/common.txt`                              | The most common words, from the lists of size 10 in SCOWL 2020.12.07                                                                  | The SCOWL permission notice and those of its sources                                     |
| `en/extra.dic.txt`, `en-GB/extra.dic.txt`    | Written for Preston                                                                                                                   | MIT                                                                                      |

These licenses allow use, change, distribution and sale, with the notices kept. The affix file's license also asks that modified versions are marked as such, which `en/LICENSE.txt` does.

The program that reads the dictionaries (`web/src/lib/spelling/hunspell/`) was written for Preston from the public description of the file format. It has no code from Hunspell.

### Adding a language

1. Check the dictionary's own license, not only what a package that carries it says.
2. Put its files in a folder named by its language tag, with `.txt` at the end of each name so the build compresses them, and its license text as `LICENSE.txt`.
3. Add it to `web/static/dictionaries/index.json`: its tag, its name, the script it is written in and its files.
4. Add it to the table above.

No code changes.

### Dictionaries that are not included

The licenses below are those named by the packages of [wooorm/dictionaries](https://github.com/wooorm/dictionaries), checked in December 2026.

| Language                         | License                        | Why not                                                                                   |
| -------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------- |
| British English from LibreOffice | LGPL                           | The SCOWL list has a freer license                                                        |
| German, Czech                    | GPL only                       | Copyleft: not to be shipped inside an MIT app without a decision                          |
| Italian                          | GPL-3.0 only                   | The same                                                                                  |
| Swedish                          | LGPL-3.0 only                  | The same                                                                                  |
| French                           | MPL-2.0                        | May be shipped as separate, unmodified files with its source offered. Left for a decision |
| Spanish, Hungarian               | A choice that includes MPL-1.1 | The same                                                                                  |
| Portuguese, Polish               | A choice that includes MPL-2.0 | The same                                                                                  |
| Dutch                            | BSD-3-Clause or CC BY 3.0      | Allowed. Not included yet                                                                 |
| Russian                          | BSD-3-Clause                   | Allowed. Not included yet                                                                 |
| Turkish                          | MIT                            | Allowed. Not included yet: its word list is 9 MB                                          |

## The desktop app

The Rust packages it is made from are in `desktop/src-tauri/Cargo.toml`, and are not in this repository. Tauri and its plugins are under the MIT and Apache-2.0 licenses. So is `global-hotkey`, which takes the keys for a quick note from the system, and comes with the plugin of that name. `zip` (MIT) and `crc32fast` (MIT or Apache-2.0) make the readable copy of the notes from an export.

## Math

[KaTeX](https://github.com/KaTeX/KaTeX) by Khan Academy and others, under the MIT license, draws math. It is a package in `web/package.json`, which diagrams need as well. Its fonts ship with it, under the SIL Open Font License.

## Emoji

`web/src/lib/docs/emojiList.ts` has the emoji that `:` offers, with their names and the words that find them. `web/scripts/emoji.mjs` makes it from [gemoji](https://github.com/wooorm/gemoji) 8.1.0 by Titus Wormer, under the MIT license, which has GitHub's names for them.

> Copyright (c) 2014 Titus Wormer
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the 'Software'), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## MCP for the server

The server speaks MCP through the protocol's own [Go SDK](https://github.com/modelcontextprotocol/go-sdk) 1.8.0, under Apache-2.0, with its older parts under the MIT license. It brings [jsonschema-go](https://github.com/google/jsonschema-go) (MIT), [encoding](https://github.com/segmentio/encoding) (MIT), [asm](https://github.com/segmentio/asm) (MIT-0) and [uritemplate](https://github.com/yosida95/uritemplate) (BSD-3-Clause). All are in `server/go.mod`.
