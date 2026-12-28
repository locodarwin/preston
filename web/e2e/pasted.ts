// What other apps put on the clipboard for the same piece of Markdown, by the shape of
// their pages: only what a paste has to understand is kept, not their every class.

const words = `<p>Some <strong>bold</strong>, <em>italic</em>, <del>gone</del>, <code>code</code> and a <a href="https://example.com/a">link</a>.</p>`;
const js = `const a = 1;\n\nif (a &lt; 2) {\n  b();\n}\n`;
const table = (th = '', td = '') =>
	`<table><thead><tr><th>Name</th><th${th}>Count</th></tr></thead><tbody><tr><td>Apples</td><td${td}>1</td></tr><tr><td><strong>Pears</strong></td><td${td}>20</td></tr></tbody></table>`;

/** The Markdown it all was. */
export const SOURCE = `## The plan

Some **bold**, *italic*, ~~gone~~, \`code\` and a [link](https://example.com/a).

- [ ] Open
- [x] Done
  - [ ] Under it
- [ ] Last

* Apples
* Pears
  - Green

1. First
2. Second

| Name | Count |
| --- | --: |
| Apples | 1 |
| **Pears** | 20 |

> Quoted

\`\`\`js
const a = 1;

if (a < 2) {
  b();
}
\`\`\`

---

The end`;

const rest = `<ul><li>Apples</li><li>Pears<ul><li>Green</li></ul></li></ul><ol><li>First</li><li>Second</li></ol>`;
const quote = `<blockquote><p>Quoted</p></blockquote>`;

/** Each app's page of it. */
export const PAGES: Record<string, string> = {
	// The usual readers of GitHub's Markdown (marked, markdown-it's plugin, remark).
	plain: `<h2>The plan</h2>${words}<ul>
<li><input disabled="" type="checkbox"> Open</li>
<li><input checked="" disabled="" type="checkbox"> Done<ul>
<li><input disabled="" type="checkbox"> Under it</li>
</ul>
</li>
<li><input disabled="" type="checkbox"> Last</li>
</ul>${rest}${table(' align="right"', ' align="right"')}${quote}<pre><code class="language-js">${js}</code></pre><hr><p>The end</p>`,

	chat: `<div class="standard-markdown grid"><h2 class="text-text-100">The plan</h2>${words}
<ul class="contains-task-list [li_&amp;]:mb-0 list-none"><li class="task-list-item whitespace-normal break-words pl-2"><div class="flex"><input type="checkbox" class="mr-2" disabled=""><span>Open</span></div></li>
<li class="task-list-item whitespace-normal break-words pl-2"><div class="flex"><input type="checkbox" class="mr-2" disabled="" checked=""><span>Done</span></div>
<ul class="contains-task-list"><li class="task-list-item"><div class="flex"><input type="checkbox" disabled=""><span>Under it</span></div></li></ul></li>
<li class="task-list-item"><div class="flex"><input type="checkbox" disabled=""><span>Last</span></div></li></ul>
${rest}<div class="overflow-x-auto w-full">${table(' style="text-align: right"', ' style="text-align: right"')}</div>${quote}
<div role="group" aria-label="js code" class="relative group/copy"><div class="sticky"><div class="absolute"><button type="button" aria-label="Copy to clipboard"><svg width="20"><path d="M1 1"></path></svg></button></div></div><div class="text-text-500 font-small">js</div><div class="overflow-x-auto"><pre class="code-block__code"><code class="language-js"><span><span class="token">const</span><span> a = 1;
</span></span><span>
</span><span>if (a &lt; 2) {
</span><span>  b();
</span><span>}</span></code></pre></div></div><hr><p>The end</p></div>`,

	// A page that draws its boxes itself, and one that leaves them as they were written.
	drawn: `<h2>The plan</h2>${words}<ul><li><p><span role="checkbox" aria-checked="false"><svg width="9"></svg></span> Open</p></li><li><p><span role="checkbox" aria-checked="true"></span> Done</p><ul><li><p><button role="checkbox" aria-checked="false"></button>Under it</p></li></ul></li><li><p>[ ] Last</p></li></ul>${rest}${table(' style="text-align:right"', ' style="text-align:right"')}${quote}<pre><code class="hljs language-js">${js}</code></pre><hr><p>The end</p>`,

	github: `<article class="markdown-body"><div class="markdown-heading"><h2 class="heading-element">The plan</h2><a class="anchor" aria-label="Permalink" href="#the-plan"><svg width="16"></svg></a></div>${words}<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled=""> Open</li><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" checked="" disabled=""> Done<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled=""> Under it</li></ul></li><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled=""> Last</li></ul>${rest}<markdown-accessiblity-table>${table(' align="right"', ' align="right"')}</markdown-accessiblity-table>${quote}<div class="highlight highlight-source-js notranslate"><pre><span class="pl-k">const</span> a = 1;

<span class="pl-k">if</span> (a &lt; 2) {
  b();
}</pre><div class="zeroclipboard-container"><clipboard-copy aria-label="Copy"><svg width="16"></svg></clipboard-copy></div></div><hr><p>The end</p></article>`,

	chatWithBar: `<div class="markdown prose"><h2>The plan</h2>${words}<ul class="contains-task-list"><li class="task-list-item"><p><input type="checkbox" disabled=""> Open</p></li><li class="task-list-item"><p><input type="checkbox" checked="" disabled=""> Done</p><ul class="contains-task-list"><li class="task-list-item"><p><input type="checkbox" disabled=""> Under it</p></li></ul></li><li class="task-list-item"><p><input type="checkbox" disabled=""> Last</p></li></ul>${rest}<div class="tableContainer">${table(' style="text-align:right"', ' style="text-align:right"')}</div>${quote}<pre class="overflow-visible!"><div class="contain-inline-size"><div class="flex items-center">js</div><div class="sticky"><button>Copy code</button></div><div class="overflow-y-auto" dir="ltr"><code class="whitespace-pre! language-js"><span><span class="hljs-keyword">const</span></span><span> a = 1;

if (a &lt; 2) {
  b();
}
</span></code></div></div></pre><hr><p>The end</p></div>`,

	obsidian: `<div class="markdown-rendered"><div class="el-h2"><h2 data-heading="The plan">The plan<span class="heading-collapse-indicator"><svg width="24"></svg></span></h2></div><div class="el-p">${words}</div><div class="el-ul"><ul class="contains-task-list"><li data-task="" class="task-list-item"><input type="checkbox" class="task-list-item-checkbox">Open</li><li data-task="x" class="task-list-item is-checked"><div class="list-collapse-indicator"><svg width="24"></svg></div><input type="checkbox" checked="" class="task-list-item-checkbox">Done
<ul class="contains-task-list"><li data-task="" class="task-list-item"><input type="checkbox" class="task-list-item-checkbox">Under it</li></ul></li><li data-task="" class="task-list-item"><input type="checkbox" class="task-list-item-checkbox">Last</li></ul></div>${rest}<div class="el-table">${table(' style="text-align: right"', ' style="text-align: right"')}</div>${quote}<div class="el-pre"><pre class="language-js"><code class="language-js is-loaded">${js}</code><button class="copy-code-button">Copy</button></pre></div><hr><p>The end</p></div>`
};
