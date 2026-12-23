<script lang="ts">
	// What is known of the section being written in, beside its text: its
	// title and synopsis.
	import { KIND_NAMES, ROLE_NAMES, sectionName } from '../../book/names';
	import { numbersOf } from '../../book/numbers';
	import { updateSection } from '../../sync/data';
	import type { Section } from '../../sync/entities';
	import { engine } from '../../sync/engine.svelte';
	import { openBook } from '../../sync/openBooks.svelte';

	let { ws, section }: { ws: string; section: Section } = $props();

	const project = $derived(engine.replica(ws)?.anyProject(section.projectId));
	const language = $derived(project?.language);
	/** An archived project is only read, its text and this. */
	const readonly = $derived(!!project?.archivedAt);
	const number = $derived(
		numbersOf(engine.replica(ws)?.sections(section.projectId) ?? []).get(section.id)
	);
	// Each follows what is saved, and holds an edit until it is.
	const savedTitle = $derived(section.title);
	let title = $derived(savedTitle);
	const savedSynopsis = $derived(section.synopsis);
	let synopsis = $derived(savedSynopsis);

	const save = () => {
		const fields = {
			...(title.trim() !== section.title ? { title } : {}),
			...(synopsis.trim() !== section.synopsis ? { synopsis } : {})
		};
		if (Object.keys(fields).length) void updateSection(ws, section.id, fields);
	};
	$effect(() => openBook({ save, leaving: true }));
</script>

<aside aria-label="Details" data-section={section.id}>
	<h2>{section.role ? ROLE_NAMES[section.role] : KIND_NAMES[section.kind]}</h2>
	<label>
		<span>Title</span>
		<input
			placeholder={sectionName({ ...section, title: '' }, number, language)}
			maxlength="300"
			autocomplete="off"
			{readonly}
			bind:value={title}
			onblur={save}
			onkeydown={(e) => e.key === 'Enter' && !e.isComposing && e.currentTarget.blur()}
		/>
	</label>
	<label>
		<span>Synopsis</span>
		<textarea rows="6" maxlength="10000" {readonly} bind:value={synopsis} onblur={save}></textarea>
	</label>
</aside>

<style>
	aside {
		display: grid;
		flex: 1;
		gap: var(--space-4);
		align-content: start;
		min-width: 0;
		padding: var(--space-4);
		overflow-y: auto;
	}
	h2 {
		font-size: var(--text-sm);
	}
	label {
		display: grid;
		gap: var(--space-1);
	}
	span {
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	input,
	textarea {
		width: 100%;
		padding: var(--space-2) calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	/* Words to read and select, and no box to type in. */
	input:read-only,
	textarea:read-only {
		border-color: transparent;
		background: none;
		color: var(--text-primary);
		resize: none;
	}
	input::placeholder {
		color: var(--input-placeholder);
	}
	textarea {
		resize: vertical;
	}
</style>
