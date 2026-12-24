<script lang="ts">
	// The drawing editor: tools along the top, layers on the left, the canvas, and what is picked
	// on the right. On a phone the layers open over the canvas and the panel is under it. It
	// knows nothing of the app but the host it is given (host.ts, README.md).
	import Download from '@lucide/svelte/icons/download';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	import SplinePointer from '@lucide/svelte/icons/spline-pointer';
	import X from '@lucide/svelte/icons/x';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Grid3x3 from '@lucide/svelte/icons/grid-3x3';
	import LayersIcon from '@lucide/svelte/icons/layers';
	import Magnet from '@lucide/svelte/icons/magnet';
	import Minus from '@lucide/svelte/icons/minus';
	import MousePointer2 from '@lucide/svelte/icons/mouse-pointer-2';
	import Plus from '@lucide/svelte/icons/plus';
	import Redo2 from '@lucide/svelte/icons/redo-2';
	import Scan from '@lucide/svelte/icons/scan';
	import ShapesIcon from '@lucide/svelte/icons/shapes';
	import Undo2 from '@lucide/svelte/icons/undo-2';
	import { onMount, tick, untrack, type Snippet } from 'svelte';
	import { reshaped } from './arrange';
	import { Board, type Tool } from './board.svelte';
	import { snapTo } from './geometry';
	import type { DrawingHost } from './host';
	import { ICONS } from './icons';
	import Layers from './Layers.svelte';
	import { BOX_KINDS, GRID, takesWords, type Point, type ShapeKind } from './model';
	import { outline } from './outlines';
	import { curveThrough } from './path';
	import type { Notice } from './open';
	import Panel from './Panel.svelte';
	import Stage from './Stage.svelte';
	import { kindName } from './words';

	interface Props {
		host: DrawingHost;
		/** Only to look at. */
		readonly?: boolean;
		/** The drawing's name, or the field for it: the start of the bar. */
		title: Snippet;
		/** Done was pressed, or Escape with nothing left to let go of. */
		onclose: () => void;
		/** What there is to say of the file the drawing was just opened from. */
		notice?: Notice | null;
	}
	let { host, readonly = false, title, onclose, notice: first = null }: Props = $props();
	const uid = $props.id();
	// An editor is made for one drawing and closed before another.
	const board = untrack(() => new Board(host, readonly));
	/** Whether anything was changed since it opened. */
	export const changed = () => board.history.changed;

	let root = $state<HTMLDivElement>();
	let stage = $state<Stage>();
	let font = 'sans-serif';
	board.paint = untrack(() => host.paint(font));
	onMount(() => {
		font = getComputedStyle(root!).getPropertyValue('--font-note').trim() || font;
		const paint = () => (board.paint = host.paint(font));
		paint();
		// The canvas, not the name, so a phone's keyboard stays down.
		stage?.focus();
		// Words are as wide as their font, which may still be on its way.
		document.fonts?.addEventListener('loadingdone', paint);
		return () => document.fonts?.removeEventListener('loadingdone', paint);
	});

	type Icon = (typeof ICONS)[ShapeKind];
	const tool = (id: Tool, icon: Icon, label = kindName(id as ShapeKind)) => ({ id, icon, label });
	const FIRST = [
		tool('select', MousePointer2 as unknown as Icon, 'Select'),
		tool('points', SplinePointer as unknown as Icon, 'Edit points'),
		tool('rect', ICONS.rect),
		tool('ellipse', ICONS.ellipse)
	];
	const REST = (['text', 'sticky', 'arrow', 'line', 'path', 'pen', 'image'] as const).map((k) =>
		tool(k, ICONS[k], k === 'pen' ? 'Pen' : undefined)
	);
	const MORE = BOX_KINDS.filter((k) => k !== 'rect' && k !== 'ellipse');
	const isMore = $derived((MORE as readonly Tool[]).includes(board.tool));

	function take(id: Tool, label: string) {
		if (id === 'points') void board.editPoints();
		else board.tool = id;
		if (id !== 'select' && id !== 'points') board.clear();
		choosing = false;
		host.announce(label);
	}

	let choosing = $state(false);
	let menu = $state<HTMLDivElement>();
	let opener = $state<HTMLButtonElement>();
	async function openShapes() {
		choosing = !choosing;
		await tick();
		if (choosing) menu?.querySelector('button')?.focus();
	}
	function menuKeys(e: KeyboardEvent) {
		const all = [...(menu?.querySelectorAll('button') ?? [])];
		const i = all.indexOf(document.activeElement as HTMLButtonElement);
		const by = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 4, ArrowUp: -4 }[e.key];
		if (e.key === 'Escape') {
			choosing = false;
			opener?.focus();
		} else if (by) all[Math.min(all.length - 1, Math.max(0, i + by))]?.focus();
		else return;
		e.preventDefault();
		e.stopPropagation();
	}
	const small = { x: 2, y: 3, w: 20, h: 18 };
	const DRAWN: Partial<Record<ShapeKind, string>> = {
		diamond: 'M12 2L22 12L12 22L2 12Z',
		cylinder: 'M4 6A8 3 0 0 1 20 6V18A8 3 0 0 1 4 18ZM4 6A8 3 0 0 0 20 6'
	};

	/** Puts in a picture of the app's, at a point, no larger than fits. */
	async function picture(at: Point) {
		const id = await host.choosePicture();
		board.tool = 'select';
		if (!id) return;
		const [w, h] = await sizeOf(host.pictureUrl(id));
		const k = Math.min(1, 320 / Math.max(w, h, 1));
		const snap = host.snap ? (n: number) => snapTo(n) : (n: number) => n;
		const box = {
			x: snap(at[0] - (w * k) / 2),
			y: snap(at[1] - (h * k) / 2),
			w: w * k,
			h: h * k
		};
		await board.make([board.blank('image', box, { imageId: id })]);
	}
	const sizeOf = (url: string) =>
		new Promise<Point>((done) => {
			const img = new Image();
			img.onload = () => done([img.naturalWidth || 240, img.naturalHeight || 160]);
			img.onerror = () => done([240, 160]);
			img.src = url;
		});

	/** Puts a shape in the middle with the keys, where a pointer would draw it. */
	async function place() {
		const kind = board.tool;
		if (kind === 'select' || kind === 'points' || kind === 'pen') return;
		const at = stage!.middle();
		if (kind === 'path') {
			// One to start from: its points can be moved with the keys.
			const points = [-80, 0, 80].map((x, i): Point => [at[0] + x, at[1] + (i === 1 ? -40 : 0)]);
			const curve = reshaped(board.blank('path', { x: 0, y: 0, w: 0, h: 0 }), [
				curveThrough(points, false)
			]);
			if (await board.make([curve])) await board.editPoints();
			return;
		}
		if (kind === 'image') return picture(at);
		const shape = board.usual(kind, at);
		board.tool = 'select';
		if (!(await board.make([shape]))) return;
		if (kind === 'text' || kind === 'sticky') await stage?.write(shape.id);
		else await onto(shape.id);
	}
	/** Puts the keyboard on a shape, or on the canvas. */
	async function onto(id?: string) {
		await tick();
		if (id && board.byId.has(id)) stage?.focusOn(id);
		else stage?.focus();
	}

	/** Undoes or does again what the last step here did. */
	async function step(back: boolean) {
		const { history } = board;
		if (back ? await history.undo() : await history.redo())
			host.announce(back ? 'Undone' : 'Redone');
	}

	const FIELDS = 'input, textarea, select';
	async function onkeydown(e: KeyboardEvent) {
		const t = e.target as HTMLElement;
		const mod = e.ctrlKey || e.metaKey;
		const key = e.key.toLowerCase();
		if (t.closest(FIELDS)) return;
		const onStage = !!t.closest('.stage');
		const use = () => {
			e.preventDefault();
			e.stopPropagation();
		};
		if (e.key === ' ' && onStage) {
			if (!readonly) stage?.space(true);
			return use();
		}
		if (onStage && stage?.curveKey(e.key)) return use();
		if (e.key === 'Escape') {
			if (readonly) return;
			const before = board.tool !== 'select' || board.selection.size || board.inside;
			if (!before) return;
			use();
			if (board.tool === 'points') {
				board.tool = 'select';
				host.announce('Done with the points');
				return onto(board.single?.id);
			}
			if (board.tool !== 'select') board.tool = 'select';
			else if (board.leave()) {
				host.announce('Out of the group');
				return onto([...board.selection][0]);
			} else board.clear();
			stage?.focus();
			host.announce('Nothing picked');
			return;
		}
		if (readonly) return;
		if (mod && (key === 'z' || key === 'y')) {
			use();
			return step(key === 'z' && !e.shiftKey);
		}
		if (mod && key === 'a') {
			use();
			return board.pickAll();
		}
		if (mod && key === 'd') {
			use();
			return board.duplicate();
		}
		if (mod && key === 'g') {
			use();
			await (e.shiftKey ? board.ungroup() : board.group());
			return onto([...board.selection][0]);
		}
		if (mod || e.altKey) return;
		if (e.key === 'Enter' && onStage && board.tool !== 'select' && board.tool !== 'points') {
			use();
			return place();
		}
		if (!board.free.length) return;
		const by = e.shiftKey ? 1 : GRID;
		const moves: Record<string, Point> = {
			ArrowLeft: [-by, 0],
			ArrowRight: [by, 0],
			ArrowUp: [0, -by],
			ArrowDown: [0, by]
		};
		if (moves[e.key]) {
			use();
			await board.nudge(...moves[e.key]);
		} else if (e.key === 'Delete' || e.key === 'Backspace') {
			use();
			await board.remove();
			stage?.focus();
		} else if (e.key === 'Enter' && onStage && board.free.length === 1) {
			const { shape, items } = board.free[0];
			use();
			if (shape.kind === 'group') {
				board.enter(shape.id);
				board.clear();
				const top = items.findLast((i) => !i.hidden && !i.locked);
				host.announce(`In ${board.label(shape)}`);
				if (top) {
					board.pick(top.shape.id);
					await onto(top.shape.id);
				}
			} else if (takesWords(shape.kind)) await stage?.write(shape.id);
			else if (shape.kind === 'path' || shape.kind === 'pen') await board.editPoints();
		}
	}

	// Saving as a file, and files dropped on the canvas. What does it loads when it is asked for.
	let saving = $state(false);
	let saver = $state<HTMLDivElement>();
	let saveButton = $state<HTMLButtonElement>();
	const LOST = 'This needs a connection.';
	async function save(kind: 'svg' | 'png') {
		saving = false;
		saveButton?.focus();
		const parts = await import('./save').catch(() => null);
		if (parts) await parts.saveAs(host, kind);
		else host.fail(LOST);
	}
	async function openSaver() {
		saving = !saving;
		await tick();
		if (saving) saver?.querySelector('button')?.focus();
	}

	let notice = $state.raw<Notice | null>(untrack(() => first));
	let details = $state(false);
	const loadOpen = () => import('./open').catch(() => null);
	let reader = $state.raw<typeof import('./open') | null>(null);
	$effect(() => {
		if (notice && !reader) void loadOpen().then((m) => (reader = m));
	});
	const said = $derived(notice && reader ? reader.noticeWords(notice) : '');
	const removed = $derived(notice && reader ? reader.removedFrom(notice.removed) : []);
	/** Puts in SVG files that were dropped on the canvas. */
	async function dropped(files: File[], at: Point) {
		const open = await loadOpen();
		if (!open) return host.fail(LOST);
		for (const file of files) {
			if (!open.isSvg(file)) {
				host.fail('Only SVG files can be dropped here. Picture puts in any other picture.');
				continue;
			}
			const opened = await open.groupOfFile(file, host, at);
			if (!opened) continue;
			if (await board.insert(opened.made, `Put in ${file.name}`)) {
				notice = opened.notice;
				details = false;
			}
		}
	}

	/** On a phone: the layers over the canvas, and the panel folded to its name. */
	let layersOpen = $state(false);
	let folded = $state(true);
</script>

{#snippet button(t: { id: Tool; icon: Icon; label: string })}
	<button
		type="button"
		class="tool icon"
		class:on={board.tool === t.id}
		aria-pressed={board.tool === t.id}
		aria-label={t.label}
		title={t.label}
		onclick={() => take(t.id, t.label)}><t.icon size={17} aria-hidden="true" /></button
	>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="drawing-editor"
	bind:this={root}
	{onkeydown}
	onkeyup={(e) => e.key === ' ' && stage?.space(false)}
>
	<header>
		{@render title()}
		{#if !readonly}
			<div class="tools" role="toolbar" aria-label="Tools">
				{#each FIRST as t (t.id)}{@render button(t)}{/each}
				<button
					type="button"
					class="tool icon more"
					class:on={isMore}
					bind:this={opener}
					aria-label="More shapes"
					title="More shapes"
					aria-expanded={choosing}
					aria-controls="{uid}-shapes"
					onclick={openShapes}
					><ShapesIcon size={17} aria-hidden="true" /><ChevronDown
						size={10}
						aria-hidden="true"
					/></button
				>
				{#each REST as t (t.id)}{@render button(t)}{/each}
			</div>
			{#if choosing}
				<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
				<div
					id="{uid}-shapes"
					class="menu"
					role="group"
					aria-label="More shapes"
					bind:this={menu}
					style:left="{opener
						? Math.max(8, Math.min(opener.getBoundingClientRect().left, innerWidth - 200))
						: 0}px"
					style:top="{opener ? opener.getBoundingClientRect().bottom + 6 : 0}px"
					onkeydown={menuKeys}
					onfocusout={(e) => {
						const to = e.relatedTarget as Node | null;
						if (to && !menu?.contains(to) && to !== opener) choosing = false;
					}}
				>
					{#each MORE as k (k)}
						<button
							type="button"
							class="tool icon"
							class:on={board.tool === k}
							aria-pressed={board.tool === k}
							aria-label={kindName(k)}
							title={kindName(k)}
							onclick={() => {
								take(k, kindName(k));
								stage?.focus();
							}}
							><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"
								><path d={DRAWN[k] ?? outline(k, small)} /></svg
							></button
						>
					{/each}
				</div>
			{/if}
			<div class="group" role="group" aria-label="History">
				<button
					type="button"
					class="tool icon"
					disabled={!board.history.canUndo}
					aria-label="Undo"
					title="Undo"
					onclick={() => step(true)}><Undo2 size={17} aria-hidden="true" /></button
				>
				<button
					type="button"
					class="tool icon"
					disabled={!board.history.canRedo}
					aria-label="Redo"
					title="Redo"
					onclick={() => step(false)}><Redo2 size={17} aria-hidden="true" /></button
				>
			</div>
		{/if}
		<div class="group late" role="group" aria-label="Zoom">
			<button
				type="button"
				class="tool icon"
				aria-label="Zoom out"
				title="Zoom out"
				onclick={() => stage?.zoomBy(1 / 1.25)}><Minus size={16} aria-hidden="true" /></button
			>
			<span class="percent" aria-hidden="true">{Math.round((stage?.zoom() ?? 1) * 100)}%</span>
			<button
				type="button"
				class="tool icon"
				aria-label="Zoom in"
				title="Zoom in"
				onclick={() => stage?.zoomBy(1.25)}><Plus size={16} aria-hidden="true" /></button
			>
			<button
				type="button"
				class="tool"
				aria-label="Fit"
				title="Fit the drawing to the window"
				onclick={() => stage?.fit()}><Scan size={16} aria-hidden="true" /><span>Fit</span></button
			>
		</div>
		{#if !readonly}
			<div class="group late" role="group" aria-label="Grid">
				<button
					type="button"
					class="tool icon"
					class:on={host.grid}
					aria-pressed={host.grid}
					aria-label="Show the grid"
					title="Show the grid"
					onclick={() => host.setOption('grid', !host.grid)}
					><Grid3x3 size={16} aria-hidden="true" /></button
				>
				<button
					type="button"
					class="tool icon"
					class:on={host.snap}
					aria-pressed={host.snap}
					aria-label="Snap to the grid and shapes"
					title="Snap to the grid and shapes"
					onclick={() => host.setOption('snap', !host.snap)}
					><Magnet size={16} aria-hidden="true" /></button
				>
			</div>
			<button
				type="button"
				class="tool layers-button late"
				aria-label="Layers"
				title="Layers"
				class:on={layersOpen}
				aria-expanded={layersOpen}
				onclick={() => (layersOpen = !layersOpen)}
				><LayersIcon size={16} aria-hidden="true" /><span>Layers</span></button
			>
		{/if}
		<button
			type="button"
			class="tool save late"
			aria-label="Save as…"
			title="Save as…"
			bind:this={saveButton}
			aria-expanded={saving}
			aria-controls="{uid}-save"
			onclick={openSaver}><Download size={16} aria-hidden="true" /><span>Save as…</span></button
		>
		{#if saving}
			{@const under = saveButton?.getBoundingClientRect()}
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div
				id="{uid}-save"
				class="menu files"
				role="group"
				aria-label="Save as"
				bind:this={saver}
				style:left="{Math.max(8, Math.min(under?.left ?? 0, innerWidth - 270))}px"
				style:top="{(under?.bottom ?? 0) + 6}px"
				onkeydown={(e) => {
					if (e.key !== 'Escape') return;
					e.preventDefault();
					e.stopPropagation();
					saving = false;
					saveButton?.focus();
				}}
				onfocusout={(e) => {
					const to = e.relatedTarget as Node | null;
					if (to && !saver?.contains(to) && to !== saveButton) saving = false;
				}}
			>
				<button type="button" class="tool" onclick={() => save('svg')}
					><strong>SVG</strong><span>Sharp at any size, to edit elsewhere</span></button
				>
				<button type="button" class="tool" onclick={() => save('png')}
					><strong>PNG</strong><span>A picture, on a white page</span></button
				>
			</div>
		{/if}
		<button type="button" class="done" onclick={onclose}>{readonly ? 'Close' : 'Done'}</button>
	</header>
	<div class="body">
		{#if !readonly}
			<div class="side" class:open={layersOpen}><Layers {board} /></div>
		{/if}
		<div class="middle">
			<Stage
				bind:this={stage}
				{board}
				name={host.name}
				onpicture={picture}
				ondropfiles={readonly ? undefined : dropped}
			/>
			{#if said}
				<div class="notice" role="region" aria-label="About the file">
					<ShieldCheck size={16} aria-hidden="true" />
					<div>
						<p><strong>This SVG came from elsewhere.</strong> {said}</p>
						{#if details}
							<ul id="{uid}-removed">
								{#each removed as r (r.what)}<li><strong>{r.what}</strong>: {r.why}</li>{/each}
							</ul>
						{/if}
					</div>
					{#if removed.length}
						<button
							type="button"
							class="what"
							aria-expanded={details}
							onclick={() => (details = !details)}>What was removed</button
						>
					{/if}
					<button
						type="button"
						class="tool icon"
						aria-label="Close this message"
						title="Close"
						onclick={() => {
							notice = null;
							stage?.focus();
						}}><X size={16} aria-hidden="true" /></button
					>
				</div>
			{/if}
		</div>
		{#if !readonly}<Panel {board} bind:folded />{/if}
	</div>
</div>

<style>
	.drawing-editor {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		color: var(--text-primary);
	}
	header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3) calc(var(--space-2) - 1px);
		border-bottom: var(--border-width) solid var(--border);
	}
	.tools,
	.group {
		display: flex;
		align-items: center;
		gap: 2px;
		padding: 1px;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
	}
	.tool {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: var(--space-1);
		min-height: max(var(--tap-min), 32px);
		padding: 0 var(--space-2);
		border: 0;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		cursor: pointer;
	}
	.tool.icon {
		min-width: max(var(--tap-min), 32px);
		justify-content: center;
		padding: 0;
	}
	.tool.more {
		gap: 0;
	}
	.tool:hover:not(:disabled) {
		background: var(--button-ghost-hover);
		color: var(--text-primary);
	}
	.tool.on {
		background: var(--accent-soft);
		color: var(--accent-text);
	}
	.tool:disabled {
		opacity: 0.45;
		cursor: default;
	}
	.menu {
		position: fixed;
		z-index: 5;
		display: grid;
		grid-template-columns: repeat(4, auto);
		gap: 2px;
		padding: var(--space-1);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--dialog-bg);
		box-shadow: var(--shadow-lg);
	}
	.menu path {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
		stroke-linejoin: round;
	}
	.percent {
		min-width: 4ch;
		text-align: center;
		font-size: var(--text-xs);
		color: var(--text-secondary);
		font-variant-numeric: tabular-nums;
	}
	.done {
		margin-left: auto;
		min-height: max(var(--tap-min), 32px);
		padding: 0 var(--space-4);
		border: 0;
		border-radius: var(--button-radius);
		background: var(--button-primary-bg);
		color: var(--button-primary-text);
		font-weight: 600;
		cursor: pointer;
	}
	.done:hover {
		background: var(--button-primary-hover);
	}
	.body {
		position: relative;
		display: flex;
		flex: 1;
		min-height: 0;
	}
	.side {
		width: 219px;
		flex: none;
		overflow-y: auto;
		border-right: var(--border-width) solid var(--border);
		background: var(--panel-bg);
	}
	.save {
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--border);
		color: var(--text-primary);
		font-weight: 600;
	}
	.menu.files {
		grid-template-columns: 1fr;
	}
	.files .tool {
		color: var(--text-secondary);
	}
	.files strong {
		min-width: 34px;
		color: var(--text-primary);
		text-align: left;
	}
	.middle {
		position: relative;
		display: flex;
		flex: 1;
		min-width: 0;
		min-height: 0;
	}
	.notice {
		position: absolute;
		z-index: 2;
		right: var(--space-4);
		bottom: var(--space-4);
		left: var(--space-4);
		display: flex;
		align-items: center;
		gap: var(--space-2);
		max-width: 920px;
		max-height: calc(100% - 2 * var(--space-4));
		overflow: auto;
		margin: 0 auto;
		padding: var(--space-2) var(--space-3);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--dialog-bg);
		box-shadow: var(--shadow-lg);
		font-size: var(--text-sm);
	}
	.notice > :global(svg) {
		flex: none;
	}
	.notice > div {
		flex: 1;
	}
	.notice p {
		margin: 0;
	}
	.notice ul {
		margin: var(--space-1) 0 0;
		padding-left: var(--space-4);
		color: var(--text-secondary);
	}
	.what {
		flex: none;
		min-height: max(var(--tap-min), 28px);
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--button-secondary-border);
		border-radius: var(--button-radius);
		background: var(--button-secondary-bg);
		color: var(--text-primary);
		font-size: var(--text-xs);
		font-weight: 600;
		cursor: pointer;
	}
	.layers-button {
		display: none;
		border: var(--border-width) solid var(--border);
	}
	@media (max-width: 720px) {
		.body {
			flex-direction: column;
		}
		.side {
			position: absolute;
			z-index: 3;
			inset: 0 auto 0 0;
			display: none;
			width: min(300px, 85vw);
			box-shadow: var(--shadow-lg);
		}
		.side.open {
			display: block;
		}
		.layers-button {
			display: inline-flex;
		}
		/* The name, undo and Done are in the first row, and the rest in the second. */
		.late {
			order: 2;
		}
		.late.tool,
		.late .tool {
			min-width: max(var(--tap-min), 32px);
			justify-content: center;
			padding: 0;
		}
		.late.tool > span,
		.late .tool > span {
			display: none;
		}
		.notice {
			flex-wrap: wrap;
			align-items: start;
		}
		.notice > div {
			flex: 1 1 200px;
		}
		.tools {
			order: 3;
			width: 100%;
			overflow-x: auto;
		}
	}
</style>
