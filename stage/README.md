# Testing Preston

This is a staged test build of Preston. Pull and run the newest one with the staging tool:

```bash
python <Staging>/_tools/stage.py pull preston --run      # Linux
```

```text
python <Staging>\_tools\stage.py pull preston --run      # Windows
```

On a system where `python` is not Python 3 (Fedora, Ubuntu), pull without `--run` and start it yourself: `python3 ~/.local/stage/preston/stage/run.py`.

The browser opens on its own. The first time, it opens the setup page; after that, Preston itself. Press Ctrl+C in the terminal to stop.

## What to keep in mind for now

- **New in this build: the spell check can be turned off.** Settings, Preferences, Check spelling. Off, nothing is underlined in notes, titles, comments or other fields, on all your devices. The words you added are kept.
- **Notes and files that ask for too much.** A formula nested hundreds deep, a table with a cell across a million columns, a huge block diagram or a PDF that says it has millions of pages no longer freezes or closes the page: it shows as written, or as a download. Long code blocks open and type quickly, and show no colors past 20,000 characters (4,000 with no language chosen). A link in a diagram opens in a new tab.
- **Voice notes and uploads.** When the device has no room left, every recording says so and ends. A voice note that can't be loaded waits for Try again, and a sound the browser can't play has Download. Stopping uploads while they ask about a name that is taken stops them all.
- **Also new: pasting.** Text copied from a chat, a web page or a Markdown preview keeps its checkboxes, code and math, and Markdown pasted as plain text is read as Markdown. Ctrl+Shift+V pastes the text exactly as it is.
- **Still new: more than one person.** Two people can write in one note, also in the same line, and on two devices of your own. It is new, so begin with a notebook made for trying it, and keep the notes that matter most out of a shared one for a few days.
- **Reload every window after an update,** on everyone's devices. A window on the old version still writes the old way.
- **Not in this test build:** the desktop app, which is built on its own. From 0.9.3 on it updates itself.

## Things to try

- **Quick note.** Press N, type, and close it with Escape. The note is in Unfiled, named by its first line.
- **File it.** Make a subnotebook with the plus in the left pane. In Unfiled, pick a note or a few and press M, or drag them onto the subnotebook.
- **Tags.** Press T on a note, or use + Tag under its title, in Quick note or in a template. Type `house/roof` to put a tag inside another. Click a tag for its page, and rename it there on every note at once.
- **Today.** Press Today in the left pane and write. Each day has its own note, made when you first type in it.
- **Files.** Open a picture, a PDF, a Word or an Excel file in a note or in Files to look at it without downloading. They can be read there, not changed.
- **Find and replace in a note.** Press Ctrl+F in a note. Replace all is undone with one Ctrl+Z.
- **More in a note's menu.** Focus mode, a reading view with nothing to edit by accident, and a word count. Rest the pointer beside a heading to fold what is under it, on a link to a note to see its start, and type `:smile` for an emoji.
- **Order.** In a subnotebook's menu, sort its notes by name or date. In a note's menu, pin it, duplicate it, archive it or give it an icon. Ctrl+[ and Ctrl+] go back and forward through the notes you visited.
- **Tables and math.** Sort a table by a column from the table's menu, or add one up. Type `$x^2$` and a space for math.
- **Notes in notes.** Show a note inside another, or link to one paragraph of it.
- **Tabs.** Off until you turn them on in Settings, Preferences.
- **Find and replace in many notes.** From the command palette. It shows every change first. Undo takes all of it back while its message is there, and each note's history keeps the text from before.
- **Two notes side by side.** Show another note beside, in a note's menu, or Ctrl+Alt+S.
- **History.** Open a note's history and name a version, such as "Before the rewrite". Put one paragraph of an earlier version back, not the whole note. The newest versions of the notes opened last are there with no connection too.
- **Export and import.** Export a notebook, a subnotebook or some notes as a .zip that reads without Preston, and import it into any notebook. Or export as web pages, Word or PDF. Import folders of Markdown (Obsidian vaults too), Word, HTML, Evernote, Google Keep, Notion, Joplin, DokuWiki, and pages from Mila.
- **Bots, tokens and rules.** Settings: a bot has its own name, picture and tokens, and reaches only the places you tick. Take back all it did in one press. An MCP server is at /api/v1/mcp. Rules move, tag or pin a note by itself, such as one tagged #recipe.
- **Voice notes.** Record into a note from Insert, `/voice` or Quick note. Without a connection it is kept and sent later. It becomes text where the server has a speech server (Settings, Admin, Voice to text).
- **Email to notes.** Where the server has a mailbox, make an address in Settings, Email to notes. What is sent there becomes a note in Unfiled.
- **PIN lock.** Settings, Security: covers Preston after any number of minutes, or when asked. Off at first. It hides the app and doesn't encrypt.
- **Link titles and sharing.** A pasted link can get its page's title (Settings, Preferences; off at first). On Android, with Preston installed from https, other apps can share to it.
- **Drawings.** Open one: layers, groups, alignment, more shapes, curves. Save it as SVG or PNG, or open an SVG file from Insert a drawing.
- **Favorites.** Add a note or a subnotebook from its menu. They are in the left pane, for you alone.
- **Merge and split.** Pick a few notes and merge them, or split a note at its headings, from its menu.
- **Table.** Look at a subnotebook as a table, with its templates' fields as columns.
- **Search.** Press `/` and type. Narrow it with the buttons, or type `tag:roof`, `in:garden`, `"exact words"` or `-not`. Enter opens the note at the match. Save this search keeps it in the left pane.
- **Named without a link.** Name one note in the text of another. At the bottom of the first, the place is listed with a Link button.
- **Notes inside notes.** In a subnotebook, make a note under another, start one from a template, and type `[[` to link to another note.
- **Write offline.** In the browser's developer tools, set the network to Offline, keep writing, then go back online. Search, menus, comments and drawings work meanwhile, once Preston has been open for a few seconds. The dot at the bottom of the sidebar says what is happening.
- **Close a window in mid-sentence.** Have Preston open in two windows, write in one with the network set to Offline there, and close it. The other sends the words within seconds.
- **Sign in on a second device.** Open Preston in a private window or another browser, ask for an email link, and copy the link boxed in the terminal into that window. Then change things in one window and watch the other.
- **Passkeys.** Settings, Security, Add a passkey; then sign out and sign in with it.
- **Write together.** With someone else in the same note, type in one line while they press Enter in it, make it a heading or sort the table it is in. Then undo: only your own words go.
- **Invite someone.** Make a second notebook (nobody can be invited to My Notebook), and invite an address in its settings, People. Where no email goes out, copy the link you are shown there and open it in a private window. That person makes an account and adds a passkey. File a note there and see it arrive in the other window. What is in Unfiled must not.

## Options

```text
python stage/run.py --port 9000   another port (it is remembered for next time)
python stage/run.py --fresh       delete the test data and start over
python stage/run.py --lan         reachable from your phone on the same network
```

Without `--port`, Preston uses the port it used last time, or else 8894 or the next free port after it. Windows sometimes sets aside whole blocks of ports (for Hyper-V, WSL or Docker) and refuses them with a permissions error; `netsh interface ipv4 show excludedportrange protocol=tcp` lists them.

With `--lan`, Preston is plain HTTP on an IP address. No browser offers passkeys there, on a phone or a computer, and the app doesn't open or reload offline. Once it is open you can write on without a connection.

It runs beside a test build of any other app: its port and its data are its own. Test data is kept between builds: `~/.local/share/preston-test` on Linux, `%LOCALAPPDATA%\preston-test` on Windows. Data from an early test build that this one can't open is kept beside it, as `preston-test-old-1`, and Preston starts over.
