// Moving the page: to a section, to the cursor, and holding still what is
// being read while something above it changes height. Browsers with scroll
// anchoring do the last themselves; WebKit does not.

/** The element that scrolls around another, or the page. */
export function scrollerOf(el: HTMLElement): HTMLElement {
	for (let at = el.parentElement; at; at = at.parentElement)
		if (/(auto|scroll|overlay)/.test(getComputedStyle(at).overflowY)) return at;
	return (document.scrollingElement as HTMLElement) ?? document.documentElement;
}

export const prefersLessMotion = () =>
	typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** What of the scroller can be seen: less what a phone's keyboard covers. */
export function windowOf(scroller: HTMLElement): { top: number; bottom: number } {
	const r = scroller.getBoundingClientRect();
	const page = scroller === document.scrollingElement;
	const view = window.visualViewport;
	const top = page ? 0 : r.top;
	const bottom = page ? innerHeight : r.bottom;
	return view
		? { top: Math.max(top, view.offsetTop), bottom: Math.min(bottom, view.offsetTop + view.height) }
		: { top, bottom };
}

export class Scroll {
	#frame = 0;
	#anchor: ResizeObserver | null = null;
	#heights = new WeakMap<Element, number>();
	#ends: (() => void)[] = [];

	constructor(readonly scroller: HTMLElement) {}

	/** Eases to a place, or goes there at once when it is far or motion is unwanted. */
	by(delta: number, smooth: boolean) {
		cancelAnimationFrame(this.#frame);
		if (Math.abs(delta) < 1) return;
		if (!smooth || prefersLessMotion() || Math.abs(delta) > 200) {
			this.scroller.scrollTop += delta;
			return;
		}
		const from = this.scroller.scrollTop;
		const started = performance.now();
		const step = (now: number) => {
			const t = Math.min(1, Math.max(0, now - started) / 110);
			this.scroller.scrollTop = from + delta * (1 - (1 - t) ** 3);
			if (t < 1) this.#frame = requestAnimationFrame(step);
		};
		this.#frame = requestAnimationFrame(step);
	}

	/**
	 * Brings an element to the top of the window, and keeps at it for a few
	 * frames: sections on the way are only as tall as a guess until drawn.
	 */
	to(el: HTMLElement, gap = 24): Promise<void> {
		return this.#settle(() => (el.isConnected ? el.getBoundingClientRect().top : null), gap);
	}

	/** The same for a line in the text, with some of what is before it above. */
	toLine(top: () => number | null): Promise<void> {
		const { top: from, bottom } = windowOf(this.scroller);
		return this.#settle(top, (bottom - from) / 3);
	}

	async #settle(top: () => number | null, gap: number) {
		cancelAnimationFrame(this.#frame);
		let still = 0;
		for (let i = 0; i < 20 && still < 3; i++) {
			const at = top();
			if (at === null) return;
			const delta = at - windowOf(this.scroller).top - gap;
			const was = this.scroller.scrollTop;
			if (Math.abs(delta) >= 1) this.scroller.scrollTop = was + delta;
			still = Math.abs(this.scroller.scrollTop - was) < 1 ? still + 1 : 0;
			await new Promise((r) => requestAnimationFrame(r));
		}
	}

	/** Makes a change to the page with what is being read staying where it is. */
	keeping(root: HTMLElement, change: () => void) {
		const { top } = windowOf(this.scroller);
		let mark: Element | undefined;
		for (const el of root.children)
			if (el.getBoundingClientRect().bottom > top) {
				mark = el;
				break;
			}
		const was = mark?.getBoundingClientRect().top ?? 0;
		// The browser's own anchoring would move it a second time.
		this.scroller.style.overflowAnchor = 'none';
		change();
		if (mark?.isConnected) this.scroller.scrollTop += mark.getBoundingClientRect().top - was;
		this.scroller.style.overflowAnchor = '';
	}

	/** Keeps the page still where the browser does not, as sections above the window change height. */
	holdStill(root: HTMLElement) {
		if (CSS.supports('overflow-anchor', 'auto') || typeof ResizeObserver === 'undefined') return;
		this.#anchor = new ResizeObserver((entries) => {
			const { top } = windowOf(this.scroller);
			let delta = 0;
			for (const e of entries) {
				const now = e.borderBoxSize?.[0]?.blockSize ?? e.contentRect.height;
				const was = this.#heights.get(e.target);
				this.#heights.set(e.target, now);
				if (was === undefined || was === now) continue;
				const r = e.target.getBoundingClientRect();
				// All of it above what can be seen, or its end is and more came in above.
				if (r.bottom + delta <= top + 1) delta += now - was;
			}
			if (delta) this.scroller.scrollTop += delta;
		});
		const watch = () => {
			for (const el of root.children) this.#anchor!.observe(el);
		};
		watch();
		const list = new MutationObserver(watch);
		list.observe(root, { childList: true });
		this.#ends.push(() => list.disconnect());
	}

	close() {
		cancelAnimationFrame(this.#frame);
		this.#anchor?.disconnect();
		for (const end of this.#ends) end();
	}
}
