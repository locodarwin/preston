<script lang="ts">
	// Where an agent or a script finds this Preston, which is this window's own address.
	import { session } from '../../session.svelte';
	import CopyLine from './CopyLine.svelte';

	const here = typeof location === 'undefined' ? '' : location.origin;
</script>

<section aria-labelledby="addresses">
	<h2 id="addresses">{session.local ? 'Programs on this computer' : 'For an agent or a script'}</h2>
	<p class="hint">
		An agent that takes MCP servers finds, reads and changes notes with Preston's own tools. Give it
		the first address and a token. A script uses the second.
	</p>
	<CopyLine label="MCP server" value="{here}/api/v1/mcp" />
	<CopyLine label="Address" value={here} />
	{#if session.local}
		<p class="hint">
			The addresses work only while the Preston app is open. The app keeps the same port each time
			it starts unless another program has taken it, so look here again if something can no longer
			reach it. Use 127.0.0.1 as shown; localhost does not work.
		</p>
		<p class="hint">
			Nothing outside this computer can reach it, and a website can't use a token through your
			browser. Any program running as you can use a token it can read. On a computer shared with
			other people, give tokens no more access than they need, and revoke the ones you no longer
			use.
		</p>
	{/if}
</section>
