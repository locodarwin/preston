<script lang="ts">
	// What a subnotebook or a note shows beside its name: the usual icon, one of the app's, or an
	// emoji, of which any can be typed or pasted.
	import { EMOJI, emojiIn } from '../emoji';
	import { ICONS } from '../iconSet';

	type Icon = (typeof ICONS)[string];
	let { value = $bindable(), usual: Usual }: { value: string; usual: Icon } = $props();
	const uid = $props.id();
	const said = (name: string) => name.replace(/-\d+$/, '').replaceAll('-', ' ');
	/** One that was typed, and is not among those shown. */
	const other = $derived(value && !(value in ICONS) && !EMOJI.includes(value) ? value : '');
</script>

{#snippet choice(icon: string, label: string)}
	{@const Named = ICONS[icon]}
	<label class="one" title={label}>
		<input
			class="visually-hidden"
			type="radio"
			name="{uid}-icon"
			value={icon}
			bind:group={value}
			aria-label={label}
		/>
		<span
			>{#if !icon}<Usual size={18} />{:else if Named}<Named size={18} />{:else}{icon}{/if}</span
		>
	</label>
{/snippet}

<fieldset>
	<legend>Icon</legend>
	<div class="all">
		{@render choice('', 'The usual icon')}
		{#each Object.keys(ICONS) as name (name)}{@render choice(name, said(name))}{/each}
		{#each EMOJI as e (e)}{@render choice(e, e)}{/each}
		{#if other}{@render choice(other, other)}{/if}
	</div>
</fieldset>
<label class="typed">
	<span>Another emoji</span>
	<input
		type="text"
		autocomplete="off"
		placeholder="Type or paste one"
		oninput={(e) => {
			const emoji = emojiIn(e.currentTarget.value);
			if (!emoji) return;
			value = emoji;
			e.currentTarget.value = '';
		}}
	/>
</label>

<style>
	fieldset {
		min-width: 0;
		margin: 0;
		padding: 0;
		border: none;
	}
	legend,
	.typed > span {
		padding: 0;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	.all {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(max(var(--tap-min), 34px), 1fr));
		max-height: 190px;
		margin-top: var(--space-1);
		overflow-y: auto;
	}
	.one {
		position: relative;
	}
	.one span {
		display: grid;
		place-items: center;
		height: max(var(--tap-min), 34px);
		border-radius: var(--radius-md);
		font-size: 17px;
		line-height: 1;
		cursor: pointer;
	}
	.one:hover span {
		background: var(--surface-2);
	}
	.one input:checked + span {
		background: var(--accent-soft);
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.one input:focus-visible + span {
		box-shadow: var(--focus-ring);
	}
	.typed {
		display: grid;
		gap: var(--space-1);
	}
	.typed input {
		width: 100%;
		min-height: max(var(--tap-min), calc(34px * var(--control-scale)));
		padding: 0 calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
</style>
