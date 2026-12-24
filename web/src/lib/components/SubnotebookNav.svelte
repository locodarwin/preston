<script lang="ts">
	// The sidebar's subnotebooks, in the notebook's order.
	import Notebook from '@lucide/svelte/icons/notebook';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { isDailyHome } from '../daily/where';
	import { menu, subnotebookActions } from '../contextMenu.svelte';
	import { subnotebookColor } from '../subnotebookColor';
	import { canOrganize } from '../roles';
	import { session } from '../session.svelte';
	import { moveSubnotebook } from '../sync/data';
	import { engine } from '../sync/engine.svelte';
	import { ui } from '../ui.svelte';
	import NameIcon from './NameIcon.svelte';
	import NavSection from './NavSection.svelte';
	import { carrying } from './notes/carrying.svelte';

	const ws = $derived(session.notebook?.id ?? '');
	const subnotebooks = $derived(
		// Daily notes have Today, further up.
		(engine.replica(ws)?.subnotebooks() ?? []).filter((p) => !isDailyHome(ws, p.id))
	);
	const organize = $derived(!session.notebook || canOrganize(session.notebook.role));
</script>

<NavSection
	id="subnotebooks"
	title="Subnotebooks"
	items={subnotebooks}
	onadd={organize ? () => ui.newSubnotebook() : undefined}
	addLabel="New subnotebook"
	onmove={organize ? (id, by) => moveSubnotebook(ws, id, by) : undefined}
>
	{#snippet row(p, keys)}
		{@const href = resolve('/(app)/subnotebooks/[id]', { id: p.id })}
		<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved above -->
		<a
			{href}
			{...keys}
			{...carrying.place(p.id)}
			use:menu={subnotebookActions(ws, p.id)}
			aria-current={page.url.pathname === href ? 'page' : undefined}
			><NameIcon
				icon={p.icon}
				usual={Notebook}
				color={`var(--palette-${subnotebookColor(p.color)})`}
			/><span class="name">{p.name}</span></a
		>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{/snippet}
</NavSection>
