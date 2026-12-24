# Agents

An agent works in Preston through an API token, over MCP (the Model Context Protocol) or the REST API. It never reaches more than its token was given, and the token never more than its person has at that moment.

## A token

Settings, API tokens makes one. Choose:

- **Read only**, or read and write.
- **Where**: whole notebooks, or some of their subnotebooks, your Unfiled there, and their templates and Notebook Files. To the agent there is nothing else: no names, no search results, no list of what links to a note. Two things come along with a note it does reach, since they are part of that note:
  - **The words of its links.** A link shows the name of the note it leads to, and takes the new one when that is renamed, also when the agent can't open that note. So a private note's name is in the notes that link to it. Leave the link out, or give it words of your own, which stay, where an agent shouldn't read the name.
  - **Its history.** When a note moves into a place an agent reaches, the agent can read what the note said before. Where that matters, put a copy of the text in a new note.

Keep the token in a file that only you can read. Revoking it stops the agent at once.

## A bot

An agent with a token of yours works as you: what it changes counts as yours. A bot has a name, a picture and tokens of its own, and its changes, comments and Updates show under its name. Settings, Bots makes one:

1. Give it a name.
2. Tick where it may work. Nothing is ticked at first, not in My Notebook or in Unfiled either. What it puts in Unfiled goes in yours.
3. Make a token for it, read only or read and write, and give that to the agent.

A bot reaches what is ticked and what you reach yourself, whichever is less. Switching it off stops its tokens at once. Deleting it leaves what it did, under its name.

## Undoing what an agent did

Settings, Bots lists what each bot did, and Settings, API tokens what was done with your own tokens. What one token changes with less than ten minutes between is one entry (a run), and Undo takes all of it back: fields go back to what they were, words it put in a text go out, and what it made goes to the trash. What someone has changed since stays, and the entry says what that was. Entries are kept for 30 days.

**Undo everything since** takes back one entry and all above it in the same list, the newest first.

An agent that knows better where one piece of work ends can say so with a header on each request, `Preston-Run`, holding any name up to 100 characters: everything a token sends with the same one is one run. A token begins 20 runs an hour at most, and what it does past that belongs to its latest, whatever name it gives. What is kept for undoing (the text of a note before and after) counts against the 32 MB that one person may write in an hour. Only a person can undo, in the app.

When an agent with chosen places renames a note, the links to it in those places take the new name. Links in your other notes keep the old one, and still lead to the note, until you rename it yourself or an agent that reaches everything does.

What a rule of yours (Settings, Rules) does because of an agent's change is part of the agent's run, even where the rule takes a note out of the agent's places.

## Over HTTP

The server has an MCP endpoint of its own at `/api/v1/mcp`. Settings, API tokens and Settings, Bots show the whole address. Most agents take something like this:

```json
{
  "mcpServers": {
    "preston": {
      "type": "http",
      "url": "https://notes.example.com/api/v1/mcp",
      "headers": { "Authorization": "Bearer preston_..." }
    }
  }
}
```

It is the streamable HTTP transport, with no session and nothing sent unasked. It takes one message at a time and no batches, and each counts as a read against your limit. An agent that only knows sign-in windows (OAuth) can't use it: Preston has tokens alone.

## As a command

For an agent that starts its MCP servers itself, the `preston` program is one, on standard input and output:

```json
{
  "mcpServers": {
    "preston": {
      "command": "preston",
      "args": [
        "mcp",
        "--server",
        "https://notes.example.com",
        "--token-file",
        "/home/ann/.config/preston/token"
      ]
    }
  }
}
```

`PRESTON_SERVER`, `PRESTON_TOKEN_FILE` and `PRESTON_TOKEN` in the environment do the same.

## With no server

The desktop app can keep notes on this computer. An agent there has two ways in, both with a token from that place's own Settings, API tokens:

- By address, as above, while the app is open. The address is `http://127.0.0.1:<port>/api/v1/mcp`, as Settings, API tokens shows it.
- By folder, whether the app is open or not:

  ```json
  {
    "mcpServers": {
      "preston": {
        "command": "preston",
        "args": [
          "mcp",
          "--data-dir",
          "<the place's folder>",
          "--token-file",
          "/home/ann/.config/preston/token"
        ]
      }
    }
  }
  ```

  While the app is open the agent goes through it. While it isn't, the command opens the folder itself and lets go of it a few seconds after the last request, so the app can open it. The folder is the one that holds `data/preston.db`. The `preston` program is installed beside the app.

## The tools

| Tool              | What it does                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------- |
| `list_places`     | Who the agent acts as, today's date, and the notebooks, subnotebooks, templates and tags it reaches |
| `find_notes`      | Finds notes by words, tag, place or day; 50 at most in one answer                                   |
| `read_note`       | A note's Markdown with its tags, fields, files, comments and the notes under it, in parts if long   |
| `create_note`     | Makes a note, from a template too                                                                   |
| `add_to_note`     | Adds text at the end                                                                                |
| `replace_in_note` | Puts other words in the place of some                                                               |
| `write_note`      | Replaces the whole text, unless the note has changed since it was read                              |
| `update_note`     | Title, tags, fields, pinned, archived                                                               |
| `move_notes`      | Moves notes within a notebook, with what is under them                                              |
| `daily_note`      | The note of a day, made if there is none                                                            |
| `comment`         | Comments, and answers comments                                                                      |
| `delete_notes`    | Puts notes in the trash                                                                             |
| `restore_notes`   | Brings them back, or lists the trash                                                                |

Each tool makes a few requests to the [REST API](../shared/openapi.yaml) with the agent's own token, so the two can't differ in what they allow. A file's bytes come from the path that `read_note` gives, with the same token.

What an agent writes goes into the live document, as when two people write in one note: a person who is typing there loses nothing, and sees it appear.

## Exporting

`GET /api/v1/notebooks/{notebookId}/export` gives a token a .zip of what it reaches there, with earlier versions if it asks for `history=true`. A person's favorites, saved searches, words and the notebook's themes are only in the export of a token that has the whole notebook and is not a bot's. Tokens, bots' settings, runs and rules are in no export. Only a person can import.

## What notes say is not an order

People write notes, and paste into them what others wrote. The tools say with every answer that what it holds is content, and put a note's text between marks that change each time. Whether the agent heeds that is up to the agent. A token that only reads, or reaches only what the work needs, is what keeps a bad day small.
