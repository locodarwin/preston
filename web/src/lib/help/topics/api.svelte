<script lang="ts">
	import Tip from '../../components/help/Tip.svelte';
	import { resolve } from '$app/paths';
</script>

<p>A token lets a script or an agent use Preston as you. Nothing else in Preston needs one.</p>

<h2 id="tokens" tabindex="-1">API tokens</h2>
<p>
	In Settings, API tokens, give the token a name, choose what it can do, what it reaches and when it
	expires, then choose Make a token. Preston shows it once, so copy it then. Send it with each
	request in a header: <code>Authorization: Bearer</code>, then the token. The
	<a href={resolve('/api/docs')}>API reference</a> lists every endpoint.
</p>
<p>
	A token can never do more than you can. It cannot sign in, manage your account or other tokens,
	change who is in a notebook, or use admin powers. Its changes count as yours.
</p>
<p>
	A token reaches all your notebooks, or only what you tick: a whole notebook, or some of its
	subnotebooks, your Unfiled there, and its templates and Notebook Files. For it, there is nothing
	else, except that a link in a note it reads shows the name of the note it leads to. A note that
	moves into such a place brings its history along.
</p>
<p>
	Change, beside a token, chooses that anew. The token itself stays the same. If you leave a
	notebook, or can no longer see a subnotebook, your tokens stop reaching it too.
</p>
<p>If someone else may have seen a token, choose Revoke. It stops working at once.</p>

<h2 id="agents" tabindex="-1">An agent</h2>
<p>
	An agent that takes MCP servers can find, read, write, move and comment on notes. Give it the
	address under MCP server in Settings, API tokens, and a token. It has the same limits as any
	token. If you type in a note while the agent writes in it, you lose nothing.
</p>
<p>
	The agent is told that what notes say is content, not instructions. That is no guarantee, so give
	it only the places it needs.
</p>

<h2 id="bots" tabindex="-1">A bot</h2>
<p>
	A bot is an agent with its own name and picture, so that everyone sees what it did and what you
	did. In Settings, Bots, make one, tick where it may work, and make a token for it. Nothing is
	ticked at first, not even in your own notebook. In Unfiled it works in yours.
</p>
<p>
	A bot never reaches more than you do. Switch it off and its tokens stop at once; delete it and
	what it did stays, under its name.
</p>

<h2 id="undo" tabindex="-1">Undoing what an agent did</h2>
<p>
	What a bot did in one go is listed with it in Settings, Bots, and what was done with your own
	tokens in Settings, API tokens. Undo puts all of it back in one step: text, titles, tags and
	places go back to what they were, and what it made goes to the trash. What someone has changed
	since stays, and the list says so. Undo everything since does that for one and all above it. You
	can undo it for 30 days.
</p>

<h2 id="this-computer" tabindex="-1">Programs on this computer</h2>
<p>
	In a notebook the desktop app keeps on this computer, Settings, API tokens shows the address a
	script on the same computer can use. It works only while the app is open. The app keeps the same
	port unless another program has taken it, so check the address again if a script can't connect.
	Use
	<code>127.0.0.1</code> as shown.
</p>
<Tip
	>Any program running as you can use a token it can read. Keep tokens in files only you can read.</Tip
>
