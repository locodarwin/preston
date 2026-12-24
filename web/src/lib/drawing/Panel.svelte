<script lang="ts">
	// What is picked, and all that can be set about it: where it is, its colors, words, lines and
	// order. Nothing here works on what is locked.
	import AlignCenter from '@lucide/svelte/icons/text-align-center';
	import AlignLeft from '@lucide/svelte/icons/text-align-start';
	import AlignRight from '@lucide/svelte/icons/text-align-end';
	import AlignCenterH from '@lucide/svelte/icons/align-center-vertical';
	import AlignCenterV from '@lucide/svelte/icons/align-center-horizontal';
	import AlignEndH from '@lucide/svelte/icons/align-end-vertical';
	import AlignEndV from '@lucide/svelte/icons/align-end-horizontal';
	import AlignStartH from '@lucide/svelte/icons/align-start-vertical';
	import AlignStartV from '@lucide/svelte/icons/align-start-horizontal';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import SpaceH from '@lucide/svelte/icons/align-horizontal-space-around';
	import SpaceV from '@lucide/svelte/icons/align-vertical-space-around';
	import type { Component } from 'svelte';
	import type { Alignment } from './arrange';
	import type { Board } from './board.svelte';
	import type { StyleChange } from './host';
	import {
		DASHES,
		FARTHEST,
		FILL_TOKENS,
		FILLS,
		isJoin,
		isLine,
		MAX_PX,
		MIN_PX,
		ROUTES,
		STROKES,
		takesWords,
		textSize,
		type Align,
		type Shape,
		type ShapeStyle
	} from './model';
	import NumberField from './NumberField.svelte';
	import { lineWidth } from './paint';
	import Swatches from './Swatches.svelte';
	import { TEXT_STYLES, textStyleOf } from './text';

	interface Props {
		board: Board;
		/** Whether it is folded to its first line, as it begins on a phone. */
		folded: boolean;
	}
	let { board, folded = $bindable() }: Props = $props();
	const color = (token: string) => board.host.color(token);
	const up = (s: string) => s[0].toUpperCase() + s.slice(1);

	const leaves = $derived(board.leaves);
	const filled = $derived(
		leaves.filter((s) => !isLine(s.kind) && s.kind !== 'image' && s.kind !== 'text')
	);
	const edged = $derived(leaves.filter((s) => s.kind !== 'image' && s.kind !== 'text'));
	const joins = $derived(leaves.filter((s) => isJoin(s.kind)));
	const ended = $derived(leaves.filter((s) => isJoin(s.kind) || s.kind === 'path'));
	const rects = $derived(leaves.filter((s) => s.kind === 'rect'));
	const worded = $derived(leaves.filter((s) => takesWords(s.kind)));

	/** What all of them have, or undefined when they differ. */
	function common<T>(list: Shape[], of: (s: Shape) => T): T | 'mixed' | undefined {
		const all = new Set(list.map(of));
		return all.size === 1 ? [...all][0] : all.size ? 'mixed' : undefined;
	}
	const style = <K extends keyof ShapeStyle>(list: Shape[], k: K) =>
		common(list, (s) => s.style[k]);
	const set = (change: StyleChange, said: string, of: Shape[]) =>
		void board.restyle(change, said, of);
	const show = (change: StyleChange, of: Shape[]) => board.show(board.restyledBy(change, of));

	const through = $derived.by(() => {
		const row = board.layer ? board.layer.shape : board.free[0]?.shape;
		return Math.round((1 - (row?.style.opacity ?? 1)) * 100);
	});
	const lock = $derived(
		board.layer ? board.layer.locked : board.picked.length > 0 && !board.free.length
	);
	/** What holds it locked: itself, or what it is in. */
	const itself = $derived(board.layer ? true : board.picked[0]?.shape.style.locked === true);

	const LINE_UP: { how: Alignment; name: string; icon: Component }[] = [
		{ how: 'left', name: 'Line up left edges', icon: AlignStartH as never },
		{ how: 'center', name: 'Line up centers', icon: AlignCenterH as never },
		{ how: 'right', name: 'Line up right edges', icon: AlignEndH as never },
		{ how: 'top', name: 'Line up top edges', icon: AlignStartV as never },
		{ how: 'middle', name: 'Line up middles', icon: AlignCenterV as never },
		{ how: 'bottom', name: 'Line up bottom edges', icon: AlignEndV as never }
	];
	const SIDES: { id: Align; name: string; icon: Component }[] = [
		{ id: 'left', name: 'Text on the left', icon: AlignLeft as never },
		{ id: 'center', name: 'Text in the middle', icon: AlignCenter as never },
		{ id: 'right', name: 'Text on the right', icon: AlignRight as never }
	];
	const textStyle = $derived(common(worded, (s) => textStyleOf(s)?.id));
	const routeOf = (s: Shape) => s.style.route ?? (s.kind === 'arrow' ? 'elbow' : 'straight');
	const endOf = (s: Shape) => s.style.end ?? (s.kind === 'arrow' ? 'arrow' : 'none');
	const layerOfPicked = $derived(board.homeOfPicked);
</script>

<div class="panel" class:folded role="region" aria-label="Shape">
	<div class="title">
		<h3>{board.title || 'Nothing picked'}</h3>
		<button
			type="button"
			class="shutter"
			aria-expanded={!folded}
			aria-label="Settings of what is picked"
			onclick={() => (folded = !folded)}><ChevronDown size={18} aria-hidden="true" /></button
		>
	</div>
	<div class="all">
		{#if lock}
			<p class="muted">
				{itself ? 'It is locked.' : 'It is in something that is locked.'}
			</p>
			{#if itself}
				<button
					type="button"
					class="choice"
					onclick={() => board.mark(board.layer ?? board.picked[0], { locked: false }, 'Unlocked')}
					>Unlock</button
				>
			{/if}
		{:else if board.layer}
			<div class="numbers">
				<NumberField
					label="See-through"
					unit="%"
					min={0}
					max={100}
					value={through}
					onset={(n) => board.setOpacity(1 - n / 100)}
				/>
			</div>
			<p class="muted">New shapes go in this layer.</p>
			<button type="button" class="delete" onclick={() => board.remove()}>Delete</button>
		{:else if board.free.length}
			{#if board.box}
				{@const b = board.box}
				{@const flat = joins.length === leaves.length}
				<fieldset>
					<legend>Place and size</legend>
					<div class="numbers">
						{#each ['x', 'y'] as const as k (k)}
							<NumberField
								label={k.toUpperCase()}
								value={b[k]}
								min={-FARTHEST}
								max={FARTHEST}
								onset={(n) => board.setBox(k, n)}
							/>
						{/each}
						<NumberField
							label="Turn"
							unit="°"
							value={board.turn}
							disabled={flat && leaves.length === 1}
							onset={(n) => board.setTurn(n)}
						/>
						{#each ['w', 'h'] as const as k (k)}
							<NumberField
								label={k.toUpperCase()}
								value={b[k]}
								min={1}
								max={FARTHEST}
								onset={(n) => board.setBox(k, n)}
							/>
						{/each}
						<NumberField
							label="See-through"
							unit="%"
							min={0}
							max={100}
							value={through}
							onset={(n) => board.setOpacity(1 - n / 100)}
						/>
					</div>
				</fieldset>
			{/if}
			{#if board.tool === 'points' && board.curve}
				{@const isSmoothed = !!(board.nodeAt?.before || board.nodeAt?.after)}
				<fieldset>
					<legend>Points</legend>
					{#if board.nodeAt}
						<div class="choices">
							<button
								type="button"
								class="choice"
								class:on={isSmoothed}
								aria-pressed={isSmoothed}
								onclick={() => board.smooth(true)}>Smooth</button
							>
							<button
								type="button"
								class="choice"
								class:on={!isSmoothed}
								aria-pressed={!isSmoothed}
								onclick={() => board.smooth(false)}>Corner</button
							>
							<button type="button" class="choice" onclick={() => board.addPoint()}
								>Add a point</button
							>
							<button type="button" class="choice" onclick={() => board.removePoint()}
								>Delete the point</button
							>
						</div>
					{:else}
						<p class="muted">Pick a point to change it. Double-click the line to add one.</p>
					{/if}
					<label class="check"
						><input
							type="checkbox"
							checked={board.parts[board.node?.part ?? 0]?.closed}
							onchange={(e) => board.closeCurve(e.currentTarget.checked)}
						/> Closed</label
					>
				</fieldset>
			{:else if board.single?.kind === 'path' || board.single?.kind === 'pen'}
				<div class="choices">
					<button type="button" class="choice" onclick={() => board.editPoints()}
						>Edit points</button
					>
				</div>
			{/if}
			{#if board.units > 1}
				<fieldset>
					<legend>Align and space out</legend>
					<div class="choices">
						{#each LINE_UP as a (a.how)}
							<button
								type="button"
								class="choice icon"
								aria-label={a.name}
								title={a.name}
								onclick={() => board.align(a.how)}><a.icon size={16} aria-hidden="true" /></button
							>
						{/each}
						{#if board.units > 2}
							<button
								type="button"
								class="choice icon"
								aria-label="Space out across"
								title="Space out across"
								onclick={() => board.space(true)}><SpaceH size={16} aria-hidden="true" /></button
							>
							<button
								type="button"
								class="choice icon"
								aria-label="Space out down"
								title="Space out down"
								onclick={() => board.space(false)}><SpaceV size={16} aria-hidden="true" /></button
							>
						{/if}
					</div>
				</fieldset>
			{/if}
			{#if filled.length}
				<Swatches
					legend="Fill"
					value={common(filled, (s) => s.style.fill ?? (s.kind === 'path' ? 'none' : undefined))}
					choices={[
						...(filled.every((s) => s.kind === 'path')
							? []
							: [{ value: undefined, name: 'Standard fill', color: color('diagram-node-bg') }]),
						...FILLS.map((f) => ({
							value: f,
							name: `${up(f)} fill`,
							color: color(FILL_TOKENS[f])
						}))
					]}
					none="No fill"
					other="Any fill color"
					onset={(fill, said) => set({ fill }, said, filled)}
					onshow={(fill) => show({ fill }, filled)}
				/>
			{/if}
			{#if edged.length}
				<Swatches
					legend="Line"
					line
					value={style(edged, 'stroke')}
					choices={[
						{ value: undefined, name: 'Standard color', color: color('diagram-line') },
						...STROKES.map((c) => ({
							value: c,
							name: `Color ${c}`,
							color: color(`chart-series-${c}`)
						}))
					]}
					none={filled.length ? 'No line' : undefined}
					other="Any line color"
					onset={(stroke, said) => set({ stroke }, said, edged)}
					onshow={(stroke) => show({ stroke }, edged)}
				/>
				<fieldset>
					<legend class="visually-hidden">Line style</legend>
					<div class="choices">
						{#each DASHES as d (d)}
							{@const isOn =
								common(edged, (s) => (s.style.dashes ? 'own' : (s.style.dash ?? 'solid'))) === d}
							<button
								type="button"
								class="choice"
								class:on={isOn}
								aria-pressed={isOn}
								onclick={() =>
									set(
										{ dash: d === 'solid' ? undefined : d, dashes: null },
										`${up(d)} line`,
										edged
									)}>{up(d)}</button
							>
						{/each}
					</div>
					<div class="numbers">
						<NumberField
							label="Thickness"
							min={0}
							max={200}
							value={lineWidth(edged[0])}
							onset={(width) => set({ width }, `Line ${width} thick`, edged)}
						/>
					</div>
				</fieldset>
			{/if}
			{#if joins.length}
				<fieldset>
					<legend>Route</legend>
					<div class="choices">
						{#each ROUTES as r (r)}
							{@const isOn = common(joins, routeOf) === r}
							<button
								type="button"
								class="choice"
								class:on={isOn}
								aria-pressed={isOn}
								onclick={() => set({ route: r }, `${up(r)} route`, joins)}>{up(r)}</button
							>
						{/each}
					</div>
				</fieldset>
			{/if}
			{#if ended.length}
				<fieldset>
					<legend>Arrowheads</legend>
					<label class="check"
						><input
							type="checkbox"
							checked={style(ended, 'start') === 'arrow'}
							onchange={(e) =>
								set(
									{ start: e.currentTarget.checked ? 'arrow' : 'none' },
									`${e.currentTarget.checked ? 'Arrowhead' : 'No arrowhead'} at the start`,
									ended
								)}
						/> At the start</label
					>
					<label class="check"
						><input
							type="checkbox"
							checked={common(ended, endOf) === 'arrow'}
							onchange={(e) =>
								set(
									{ end: e.currentTarget.checked ? 'arrow' : 'none' },
									`${e.currentTarget.checked ? 'Arrowhead' : 'No arrowhead'} at the end`,
									ended
								)}
						/> At the end</label
					>
				</fieldset>
			{/if}
			{#if rects.length}
				<label class="check rounded"
					><input
						type="checkbox"
						checked={common(rects, (s) => !!s.style.rounded || (s.style.radius ?? 0) > 2) === true}
						onchange={(e) =>
							set(
								{ rounded: e.currentTarget.checked || undefined, radius: null },
								e.currentTarget.checked ? 'Rounded corners' : 'Square corners',
								rects
							)}
					/> Rounded corners</label
				>
			{/if}
			{#if worded.length}
				<fieldset>
					<legend>Text</legend>
					<div class="choices">
						<select
							aria-label="Text style"
							value={textStyle === 'mixed' ? '' : (textStyle ?? '')}
							onchange={(e) => {
								const t = TEXT_STYLES.find((x) => x.id === e.currentTarget.value);
								if (!t) return;
								set(
									{
										...{ px: t.px, bold: 'bold' in t || null, italic: null },
										font: 'font' in t ? t.font : null
									},
									`Text style ${t.name}`,
									worded
								);
							}}
						>
							{#if !textStyle || textStyle === 'mixed'}
								<option value="">{textStyle === 'mixed' ? 'Several' : 'Its own'}</option>
							{/if}
							{#each TEXT_STYLES as t (t.id)}<option value={t.id}>{t.name}</option>{/each}
						</select>
						{#each SIDES as a (a.id)}
							{@const isOn = common(worded, (s) => s.style.align ?? 'center') === a.id}
							<button
								type="button"
								class="choice icon"
								class:on={isOn}
								aria-pressed={isOn}
								aria-label={a.name}
								title={a.name}
								onclick={() => set({ align: a.id === 'center' ? undefined : a.id }, a.name, worded)}
								><a.icon size={15} aria-hidden="true" /></button
							>
						{/each}
					</div>
					<div class="choices">
						{#each [{ k: 'bold', name: 'Bold' }, { k: 'italic', name: 'Italic' }] as const as { k, name } (k)}
							{@const isOn = style(worded, k) === true}
							<button
								type="button"
								class="choice {k}"
								class:on={isOn}
								aria-pressed={isOn}
								onclick={() =>
									set({ [k]: isOn ? undefined : true }, isOn ? `Not ${k}` : name, worded)}
								>{name}</button
							>
						{/each}
						<select
							aria-label="Font"
							value={style(worded, 'font') ?? ''}
							onchange={(e) =>
								set(
									{ font: (e.currentTarget.value || undefined) as ShapeStyle['font'] },
									`Font ${e.currentTarget.selectedOptions[0]?.text}`,
									worded
								)}
						>
							{#if style(worded, 'font') === 'mixed'}<option value="mixed" disabled>Several</option
								>{/if}
							<option value="">The note's font</option>
							{#each board.host.fonts as f (f.id)}<option value={f.id}>{f.name}</option>{/each}
						</select>
					</div>
					<div class="numbers">
						<NumberField
							label="Size"
							unit=" px"
							min={MIN_PX}
							max={MAX_PX}
							value={textSize(worded[0])}
							onset={(px) => set({ px }, `Text size ${px}`, worded)}
						/>
					</div>
				</fieldset>
				<Swatches
					legend="Text color"
					value={style(worded, 'color')}
					choices={[
						{ value: undefined, name: 'Standard text color', color: color('diagram-text') }
					]}
					other="Any text color"
					onset={(c, said) => set({ color: c }, said, worded)}
					onshow={(c) => show({ color: c }, worded)}
				/>
			{/if}
			<fieldset>
				<legend>Arrange</legend>
				<div class="choices">
					{#if board.free.length > 1}
						<button type="button" class="choice" onclick={() => board.group()}>Group</button>
					{/if}
					{#if board.hasGroup}
						<button type="button" class="choice" onclick={() => board.ungroup()}>Ungroup</button>
					{/if}
					<button type="button" class="choice" onclick={() => board.order(true)}>To front</button>
					<button type="button" class="choice" onclick={() => board.order(false)}>To back</button>
					<button type="button" class="choice" onclick={() => board.flip(true)}>Flip</button>
					<button type="button" class="choice" onclick={() => board.flip(false)}
						>Flip upside down</button
					>
					<button type="button" class="choice" onclick={() => board.duplicate()}>Duplicate</button>
					{#if board.pair}
						<button type="button" class="choice" onclick={() => board.join()}
							>Join with an arrow</button
						>
					{/if}
				</div>
				{#if board.tree.layers.length > 1}
					<label class="layer"
						><span>Layer</span>
						<select
							value={layerOfPicked}
							onchange={(e) => {
								const l = board.tree.layers.find(
									(x) => (x.shape?.id ?? '') === e.currentTarget.value
								);
								if (l) void board.toLayer(l);
							}}
						>
							{#if layerOfPicked === null}<option value={null}>Several</option>{/if}
							{#each [...board.tree.layers].reverse() as l (l.shape?.id ?? '')}
								<option value={l.shape?.id ?? ''} disabled={l.locked}>{board.layerName(l)}</option>
							{/each}
						</select></label
					>
				{/if}
			</fieldset>
			<button type="button" class="delete" onclick={() => board.remove()}>Delete</button>
		{:else}
			<p class="muted">Pick a shape on the canvas or in the list to change it.</p>
		{/if}
	</div>
</div>

<style>
	.panel {
		width: 260px;
		flex: none;
		overflow-y: auto;
		padding: var(--space-3) var(--space-3) var(--space-3) calc(var(--space-3) - 1px);
		border-left: var(--border-width) solid var(--border);
		background: var(--panel-bg);
		font-size: var(--text-sm);
	}
	.title {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: var(--space-2);
	}
	h3 {
		min-width: 0;
		overflow: hidden;
		font-size: var(--text-md);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.shutter {
		display: none;
	}
	fieldset {
		margin: 0 0 var(--space-3);
		padding: 0;
		border: 0;
	}
	legend,
	.layer {
		margin-bottom: var(--space-1);
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	.numbers {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: var(--space-2) var(--space-1);
		margin-bottom: var(--space-1);
	}
	.choices {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		margin-bottom: var(--space-1);
	}
	.choice {
		min-height: max(var(--tap-min), 28px);
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-sm);
		background: var(--surface-1);
		color: var(--text-primary);
		font-size: var(--text-xs);
		cursor: pointer;
	}
	.choice.icon {
		display: inline-grid;
		place-items: center;
		width: max(var(--tap-min), 30px);
		padding: 0;
	}
	.choice.bold {
		font-weight: 600;
	}
	.choice.italic {
		font-style: italic;
	}
	.choice:hover {
		border-color: var(--border-strong);
	}
	.choice.on {
		border-color: var(--accent);
		background: var(--accent-soft);
		color: var(--accent-text);
	}
	select {
		min-width: 0;
		max-width: 100%;
		height: max(var(--tap-min), 28px);
		padding: 0 var(--space-1);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--text-primary);
		font-size: var(--text-xs);
	}
	.layer {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}
	.check {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 28px);
		font-size: var(--text-xs);
	}
	.rounded {
		margin-bottom: var(--space-2);
	}
	.delete {
		min-height: max(var(--tap-min), 32px);
		padding: 0 calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--button-secondary-border);
		border-radius: var(--button-radius);
		background: var(--button-secondary-bg);
		color: var(--button-danger);
		cursor: pointer;
	}
	.muted {
		margin-bottom: var(--space-2);
		color: var(--text-muted);
	}
	@media (max-width: 720px) {
		.panel {
			width: auto;
			max-height: 45dvh;
			padding-block: var(--space-1);
			border-left: 0;
			border-top: var(--border-width) solid var(--border);
		}
		.panel.folded .all {
			display: none;
		}
		.title {
			margin-bottom: 0;
		}
		.all {
			padding: var(--space-1) 0 var(--space-2);
		}
		.shutter {
			display: inline-grid;
			place-items: center;
			width: 44px;
			height: 44px;
			border: 0;
			background: transparent;
			color: var(--text-secondary);
		}
		.shutter[aria-expanded='false'] :global(svg) {
			transform: rotate(180deg);
		}
	}
</style>
