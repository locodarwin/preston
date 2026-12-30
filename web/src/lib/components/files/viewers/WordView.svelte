<script lang="ts">
	// A Word document, read only, drawn as pages with docx-preview (Apache-2.0), which reads
	// its file with JSZip (MIT, of its MIT or GPL-3.0 choice). Both load with this component
	// alone. The document's own colors and layout stay, on its own paper.
	//
	// It is anyone's file. A worker looks it over first and hands on only what is drawn
	// (files/word.ts), and it is drawn within limits (files/drawWord.ts), inside a frame that
	// runs no script and may fetch nothing. Of the CSS that docx-preview makes of it, only what
	// it writes itself gets there (files/wordCss.ts), and reaches only the document.
	//
	// A phone starts with the text across the view, which reads at its width. Pages wider
	// than the view are scaled down to fit it.
	import { drawWord, shell } from '../../../files/drawWord';
	import type { OfficeReason } from '../../../files/office';
	import { readWord, reasonOf } from '../../../files/preview';
	import Button from '../../Button.svelte';

	let { src, name, onfail }: { src: string; name: string; onfail?: (why?: OfficeReason) => void } =
		$props();

	const phone = matchMedia('(max-width: 720px)').matches;
	let paged = $state(!phone);
	/** Its frame comes first; then the document is drawn in it, and again for another way to show it. */
	let at = $state<'no frame yet' | 'drawing' | 'drawn'>('no frame yet');
	const hasFrame = $derived(at !== 'no frame yet');
	const isDrawn = $derived(at === 'drawn');
	let frame = $state<HTMLIFrameElement>();
	let probe = $state<HTMLDivElement>();
	let read: { src: string; bytes: Uint8Array } | null = null;

	/**
	 * The frame's own rules: the pages on the app's backdrop (the frame's background, drawn by
	 * this page) with the app's font, spacing and shadow, as the probe beside the frame has
	 * them for the theme in use.
	 */
	function ownStyles(probe: HTMLElement): string {
		const cs = getComputedStyle(probe);
		const gap = cs.paddingTop;
		const side = cs.paddingLeft;
		return `html, body { margin: 0; background: transparent; }
body { font-family: ${cs.fontFamily}; }
body .docx-wrapper { background: none; padding: ${gap}; }
body .docx-wrapper > section.docx { box-shadow: ${cs.boxShadow}; margin-bottom: ${gap}; }
body.flowing section.docx { box-sizing: border-box; max-width: 100%; min-height: 100vh; margin: 0; padding: ${gap} ${side}; background: white; }
body.flowing img { max-width: 100%; height: auto; }${phone ? PHONE_FLOW : ''}`;
	}
	/** A phone's text across the view: its own margins, not the page's, and tables as wide as the view. */
	const PHONE_FLOW = `
body.flowing section.docx { width: auto !important; padding: 16px !important; }
body.flowing table { width: 100% !important; }
body.flowing td, body.flowing th { width: auto !important; overflow-wrap: anywhere; }`;

	/** The app's own fonts, each file's address made whole. Only the faces that are used are fetched. */
	function appFonts(): string {
		const faces: string[] = [];
		for (const sheet of Array.from(document.styleSheets)) {
			let rules: CSSRuleList;
			try {
				rules = sheet.cssRules;
			} catch {
				continue; // Another site's sheet: none of the app's fonts.
			}
			const base = sheet.href ?? location.href;
			for (const rule of Array.from(rules)) {
				if (!(rule instanceof CSSFontFaceRule)) continue;
				faces.push(
					rule.cssText.replace(
						/url\((['"]?)([^'")]+)\1\)/g,
						(_, _q: string, u: string) => `url("${new URL(u, base).href}")`
					)
				);
			}
		}
		return faces.join('\n');
	}

	/**
	 * Keys pressed while the document has focus go on to the page around it: the app's
	 * shortcuts still work, and the frame still scrolls with the keys the app leaves alone.
	 */
	function forwardKeys(doc: Document, to: HTMLIFrameElement) {
		doc.addEventListener('keydown', (e) => {
			if (!to.dispatchEvent(new KeyboardEvent('keydown', e))) e.preventDefault();
		});
	}

	/** A link to a place in the document goes there: followed, it would lead the frame out of it. */
	function goWithin(doc: Document) {
		doc.addEventListener('click', (e) => {
			const link = (e.target as Element).closest?.('a[href^="#"]');
			if (!link) return;
			e.preventDefault();
			doc.getElementById(link.getAttribute('href')!.slice(1))?.scrollIntoView();
		});
	}

	$effect(() => {
		const from = src;
		const pages = paged;
		const doc = hasFrame ? frame?.contentDocument : null;
		if (!frame || !doc || !probe) return;
		const into = frame;
		const look = probe;
		const stop = new AbortController();
		let letGo = () => {};
		at = 'drawing';
		void (async () => {
			try {
				if (read?.src !== from) read = { src: from, bytes: await readWord(from, stop.signal) };
				if (stop.signal.aborted) return;
				doc.documentElement.lang = document.documentElement.lang;
				doc.documentElement.style.colorScheme = getComputedStyle(into).colorScheme;
				doc.title = name;
				doc.body.classList.toggle('flowing', !pages);
				const drawn = await drawWord(doc, read.bytes, {
					paged: pages,
					stopped: () => stop.signal.aborted
				});
				if (stop.signal.aborted) return drawn();
				letGo = drawn;
				const own = doc.createElement('style');
				own.textContent = `${appFonts()}\n${ownStyles(look)}`;
				doc.querySelector('main')!.append(own);
				fitPages(doc, into, pages);
				at = 'drawn';
			} catch (err) {
				if (stop.signal.aborted) return;
				doc.querySelector('main')?.replaceChildren();
				onfail?.(reasonOf(err) ?? undefined);
			}
		})();
		return () => {
			stop.abort();
			letGo();
		};
	});

	/** Pages wider than the view are scaled down to fit it. */
	function fitPages(doc: Document, into: HTMLIFrameElement, pages: boolean) {
		doc.documentElement.style.zoom = '';
		if (!pages) return;
		// The widest page and the wrapper's room around it: a centered page wider than the
		// view runs off both sides, which scrollWidth misses.
		const wrapper = doc.querySelector<HTMLElement>('.docx-wrapper');
		const all = [...doc.querySelectorAll<HTMLElement>('section.docx')];
		if (!wrapper || !all.length) return;
		const side = parseFloat(getComputedStyle(wrapper).paddingLeft) || 0;
		const wide = Math.max(...all.map((p) => p.offsetWidth)) + 2 * side;
		const room = into.clientWidth;
		if (wide > room && room > 0) doc.documentElement.style.zoom = String(room / wide);
	}

	// They fit anew as the view gets wider or narrower.
	$effect(() => {
		const doc = isDrawn ? frame?.contentDocument : null;
		if (!frame || !doc) return;
		const into = frame;
		const pages = paged;
		let width = into.clientWidth;
		const sizes = new ResizeObserver(() => {
			if (into.clientWidth === width) return;
			width = into.clientWidth;
			fitPages(doc, into, pages);
		});
		sizes.observe(into);
		return () => sizes.disconnect();
	});

	function onload() {
		const doc = frame?.contentDocument;
		if (!frame || !doc?.querySelector('main')) return;
		forwardKeys(doc, frame);
		goWithin(doc);
		if (!hasFrame) at = 'drawing';
	}
</script>

<div class="word">
	<div class="bar" role="toolbar" aria-label="Document">
		<Button
			size="sm"
			variant="ghost"
			aria-pressed={paged}
			title="Show the document's pages, or its text across the view"
			onclick={() => (paged = !paged)}>Page view</Button
		>
	</div>
	{#if !isDrawn}<p class="loading" role="status">Reading {name}…</p>{/if}
	<div class="probe" bind:this={probe} aria-hidden="true"></div>
	<iframe
		class="body"
		bind:this={frame}
		title={name}
		srcdoc={shell()}
		sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-top-navigation-to-custom-protocols"
		{onload}
	></iframe>
</div>

<style>
	.word {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
	}
	.bar {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3) calc(var(--space-2) + 1px - var(--border-width));
		border-bottom: var(--border-width) solid var(--border);
	}
	.loading {
		padding: var(--space-5);
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
	/* Never shown: it has the font, spacing and shadow that the frame's pages use. */
	.probe {
		display: none;
		padding: var(--space-5) var(--space-6);
		box-shadow: var(--shadow-md);
	}
	.body {
		flex: 1;
		min-height: 0;
		width: 100%;
		border: 0;
		display: block;
		background: var(--surface-2);
	}
	.body:focus-visible {
		outline: none;
		box-shadow: inset var(--focus-ring);
	}
</style>
