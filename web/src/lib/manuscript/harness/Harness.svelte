<script lang="ts">
	// The manuscript with a made-up book and two people in it, to try it and to
	// test it (harness/*.pw.ts). Nothing here is saved or sent anywhere.
	import { onMount } from 'svelte';
	import { DEFAULTS, readAppearance, type Appearance } from '../appearance';
	import type { Manuscript } from '../manuscript';
	import ManuscriptView from '../Manuscript.svelte';
	import type { MemorySource } from '../memory';
	import { sampleBook } from '../sample';
	import type { LostText } from '../source';
	import { ALL_ON, type Typography } from '../typography';

	const params = new URLSearchParams(location.search);
	const size = Number(params.get('words') ?? 200_000);
	const phone = params.has('phone');

	const started = performance.now();
	const hub = sampleBook(size);
	const anna: MemorySource = hub.join({ id: 'anna', name: 'Anna', color: 'blue' });
	const ben: MemorySource = hub.join({ id: 'ben', name: 'Ben', color: 'red' });
	const made = performance.now() - started;

	let appearance = $state<Appearance>(
		readAppearance({ ...DEFAULTS, ...JSON.parse(params.get('look') ?? '{}') })
	);
	let typography = $state<Typography>({ ...ALL_ON });
	let two = $state(params.has('two'));
	let focusMode = $state(false);
	let finding = $state(false);
	let online = $state({ anna: true, ben: true });
	let readOnly = $state(false);
	let lost = $state<LostText[]>([]);
	let words = $state(0);
	let here = $state('');
	let bens = false;

	interface Bench {
		anna: MemorySource;
		ben: MemorySource;
		hub: typeof hub;
		a?: Manuscript;
		b?: Manuscript;
		made: number;
		opened?: number;
		lost: () => LostText[];
	}
	const bench: Bench = { anna, ben, hub, made, lost: () => $state.snapshot(lost) as LostText[] };

	function opened(who: 'a' | 'b', book: Manuscript) {
		bench[who] = book;
		book.on('lost', (l) => (lost = [...lost, l]));
		if (who === 'b') return;
		bench.opened = performance.now();
		book.on('counts', () => (words = book.counts.book.words));
		book.on('here', (id) => {
			const row = book.rows().find((r) => r.id === id);
			here = row?.headings.at(-1)?.title ?? '';
		});
	}
	onMount(() => {
		(window as unknown as { bench: Bench }).bench = bench;
	});

	/** Ben, writing somewhere near the top of the book. */
	function benTypes() {
		bens = !bens;
		const id = ben.sections().find((s) => s.kind === 'scene')?.id;
		const text = id && ben.doc(id)?.getXmlFragment('default').get(0);
		const line = text && 'get' in text ? text.get(0) : null;
		const step = () => {
			if (!bens || !line || !('insert' in line)) return;
			(line as unknown as { insert(at: number, s: string): void }).insert(0, 'la ');
			setTimeout(step, 250);
		};
		step();
	}
	const set = (change: Partial<Appearance>) =>
		(appearance = readAppearance({ ...appearance, ...change }));
</script>

<svelte:head><title>Manuscript harness</title></svelte:head>

<div class="harness">
	<header>
		<button onclick={() => (finding = !finding)}>Find</button>
		<button onclick={() => (focusMode = true)}>Focus mode</button>
		<button onclick={() => bench.a?.undo()}>Undo</button>
		<button onclick={() => bench.a?.redo()}>Redo</button>
		<button onclick={() => bench.a?.structure.split()}>Split</button>
		<button onclick={() => bench.a?.structure.mergeBack()}>Merge back</button>
		<label
			>Size <input
				type="number"
				value={appearance.size}
				oninput={(e) => set({ size: e.currentTarget.valueAsNumber })}
			/></label
		>
		<label
			>Line <input
				type="number"
				step="0.1"
				value={appearance.lineHeight}
				oninput={(e) => set({ lineHeight: e.currentTarget.valueAsNumber })}
			/></label
		>
		<label
			>Width <input
				type="number"
				value={appearance.width}
				oninput={(e) => set({ width: e.currentTarget.valueAsNumber })}
			/></label
		>
		<label>
			Paragraphs
			<select
				value={appearance.paragraphs}
				onchange={(e) => set({ paragraphs: e.currentTarget.value as 'indent' })}
			>
				<option value="indent">Indented</option><option value="space">Spaced</option>
			</select>
		</label>
		<label>
			Dim
			<select value={appearance.dim} onchange={(e) => set({ dim: e.currentTarget.value as 'off' })}>
				<option>off</option><option>paragraph</option><option>sentence</option>
			</select>
		</label>
		<label>
			Numbers
			<select
				value={appearance.numbers}
				onchange={(e) => set({ numbers: e.currentTarget.value as 'words' })}
			>
				<option>words</option><option>digits</option><option>roman</option><option>none</option>
			</select>
		</label>
		<label
			><input
				type="checkbox"
				checked={appearance.typewriter}
				onchange={(e) => set({ typewriter: e.currentTarget.checked })}
			/> Typewriter</label
		>
		<label
			><input
				type="checkbox"
				checked={appearance.sceneTitles}
				onchange={(e) => set({ sceneTitles: e.currentTarget.checked })}
			/> Scene titles</label
		>
		<label><input type="checkbox" bind:checked={typography.quotes} /> Smart quotes</label>
		<label><input type="checkbox" bind:checked={two} /> Ben's window</label>
		<label
			><input
				type="checkbox"
				bind:checked={online.anna}
				onchange={() => (anna.online = online.anna)}
			/> Anna online</label
		>
		<label
			><input
				type="checkbox"
				bind:checked={online.ben}
				onchange={() => (ben.online = online.ben)}
			/> Ben online</label
		>
		<label
			><input type="checkbox" bind:checked={readOnly} onchange={() => (anna.readOnly = readOnly)} /> Read
			only</label
		>
		<button onclick={benTypes}>Ben types</button>
	</header>
	<main>
		<ManuscriptView
			source={anna}
			label="Anna's manuscript"
			userId="anna"
			{appearance}
			{typography}
			{phone}
			{focusMode}
			bind:finding
			onfocusmode={(on) => (focusMode = on)}
			onopen={(b) => opened('a', b)}
		/>
		{#if two}
			<ManuscriptView
				source={ben}
				label="Ben's manuscript"
				userId="ben"
				{appearance}
				onopen={(b) => opened('b', b)}
			/>
		{/if}
	</main>
	<footer>
		<span>{here}</span>
		<span data-testid="words">{words.toLocaleString()} words</span>
		<span data-testid="lost">{lost.length} lost</span>
	</footer>
</div>

<style>
	.harness {
		display: flex;
		flex-direction: column;
		height: 100dvh;
		font-family: var(--font-ui);
		font-size: var(--text-sm);
	}
	header {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-3);
		align-items: center;
		padding: var(--space-1) var(--space-3);
		border-bottom: 1px solid var(--border);
	}
	input[type='number'] {
		width: 4em;
	}
	main {
		display: flex;
		flex: 1;
		min-height: 0;
	}
	main > :global(* + *) {
		border-left: 1px solid var(--border);
	}
	footer {
		display: flex;
		gap: var(--space-4);
		padding: var(--space-1) var(--space-3);
		border-top: 1px solid var(--border);
		color: var(--text-secondary);
	}
</style>
