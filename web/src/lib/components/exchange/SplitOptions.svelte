<script lang="ts">
	// How a manuscript is cut into parts, chapters and scenes. Only what is in
	// the file is offered: its heading levels, breaks, folders and so on.
	import type { Found, SplitChoices } from '../../import';
	import Checkbox from '../Checkbox.svelte';
	import Select from './Select.svelte';

	interface Props {
		found: Found;
		suggested: SplitChoices;
		value: SplitChoices;
		onchange: (value: SplitChoices) => void;
	}
	let { found, suggested, value, onchange }: Props = $props();
	const set = (change: Partial<SplitChoices>) => onchange({ ...value, ...change });

	const n = (count: number) => count.toLocaleString('en-US');
	const levels = $derived([
		{ value: null, name: 'No headings' },
		...Object.entries(found.headings).map(([level, count]) => ({
			value: Number(level),
			name: `Heading ${level} (${n(count)})`
		}))
	]);
	const headed = $derived(levels.length > 1);
</script>

{#if suggested.asWritten}
	<Checkbox
		label="Use the parts, chapters and scenes saved in the file"
		checked={value.asWritten}
		onchange={(asWritten) => set({ asWritten })}
	/>
{/if}
{#if !(suggested.asWritten && value.asWritten)}
	{#if headed}
		<div class="three">
			<Select
				label="Parts begin at"
				bind:value={() => value.part, (part) => set({ part })}
				options={levels}
			/>
			<Select
				label="Chapters begin at"
				bind:value={() => value.chapter, (chapter) => set({ chapter })}
				options={levels}
			/>
			<Select
				label="Scenes begin at"
				bind:value={() => value.scene, (scene) => set({ scene })}
				options={levels}
			/>
		</div>
	{/if}
	{#if found.folders}
		<Select
			label="Each folder is"
			bind:value={() => value.folders, (folders) => set({ folders })}
			options={[
				{ value: 'part', name: 'A part' },
				{ value: 'chapter', name: 'A chapter' },
				{ value: null, name: 'Nothing' }
			]}
		/>
	{/if}
	{#if found.files > 1}
		<Select
			label="Each file is"
			bind:value={() => value.files, (files) => set({ files })}
			options={[
				{ value: 'chapter', name: 'A chapter' },
				{ value: 'scene', name: 'A scene' },
				{ value: null, name: 'Nothing' }
			]}
		/>
	{/if}
	{#if found.lines}
		<Checkbox
			label="Chapters at lines such as “Chapter Three” ({n(found.lines)})"
			checked={value.lines}
			onchange={(lines) => set({ lines })}
		/>
	{/if}
	{#if found.pages}
		<Checkbox
			label="Chapters at new pages ({n(found.pages)})"
			checked={value.pages}
			onchange={(pages) => set({ pages })}
		/>
	{/if}
	{#if found.breaks}
		<Checkbox
			label="Scenes at breaks such as * * * ({n(found.breaks)})"
			checked={value.breaks}
			onchange={(breaks) => set({ breaks })}
		/>
	{/if}
	{#if found.blankLines}
		<Checkbox
			label="Scenes at empty lines ({n(found.blankLines)})"
			checked={value.blankLines}
			onchange={(blankLines) => set({ blankLines })}
		/>
	{/if}
{/if}

<style>
	.three {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
		gap: var(--space-3);
	}
</style>
