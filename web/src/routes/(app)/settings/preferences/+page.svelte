<script lang="ts">
	import Checkbox from '#lib/components/Checkbox.svelte';
	import DatePreferences from '#lib/components/DatePreferences.svelte';
	import { noteDevice } from '#lib/noteDevice.svelte.js';
	import { preferences } from '#lib/preferences.svelte.js';
	import { session } from '#lib/session.svelte.js';
</script>

<svelte:head><title>Preferences · Preston</title></svelte:head>

{#if !session.local}
	<p class="hint">These follow you to every device you sign in on.</p>
{/if}

<section class="half">
	<h2>Dates and times</h2>
	<DatePreferences value={preferences.current} onchange={(change) => preferences.set(change)} />
</section>

<section class="half">
	<h2>Spelling</h2>
	<Checkbox
		label="Check spelling"
		bind:checked={() => preferences.current.spellCheck, (on) => preferences.set({ spellCheck: on })}
	/>
	<p class="hint">
		Underlines misspelled words as you write. Turned off, nothing is underlined in notes, titles,
		comments or any other field. The words you added are kept.
	</p>
</section>

<section class="half">
	<h2>Links</h2>
	<Checkbox
		label="Give a pasted link the title of its page"
		bind:checked={() => preferences.current.linkTitles, (on) => preferences.set({ linkTitles: on })}
	/>
	<p class="hint">
		{session.local ? 'This computer' : 'Your Preston server'} then opens the page to read its title, so
		the site sees a visit. It is sent nothing of your note.
	</p>
</section>

<section class="half">
	<h2>Tabs</h2>
	<Checkbox
		label="Open notes in tabs"
		bind:checked={() => noteDevice.inTabs, (on) => noteDevice.setInTabs(on)}
	/>
	<p class="hint">
		Each note you open gets a tab over it, twelve at most. Only on this device, and not on a phone's
		screen.
	</p>
</section>
