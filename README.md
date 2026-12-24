<p align="center">
  <img src="desktop/icon.svg" width="72" height="72" alt="">
</p>

<h1 align="center">Preston</h1>

Preston is an app for taking notes. It runs on your own server or NAS, or as a desktop app for Windows and Linux with no server at all. Everything you write is kept on your device as well, so it works offline and syncs later. Starting it offline, and passkeys, need an HTTPS address.

**Preston is still being built.** There is no release, and it isn't ready for notes you care about.

## How it is laid out

- **A notebook** is what you and others belong to. Everyone also has My Notebook, which is theirs alone: nobody can be invited to it.
- **A subnotebook** holds the notes and files on one subject. It can be open to everyone in the notebook, or private to the people named in it.
- **A note** can have other notes under it, as deep as you like. A note without a title goes by its first line.
- **Unfiled** is where a note goes that isn't in a subnotebook yet. Each person has their own, and nobody else sees what is in it.
- **Today** has a note for each day, one key away. It is made when you first write in it, and only you see it.
- **Quick note** opens a small window to write in. What you write there is an ordinary note in Unfiled, or in a subnotebook you pick.

Notes have links to each other, comments, history, templates, fields, pictures, drawings and files, and several people can write in one at the same time.

Not there yet: tags, a daily note, and taking a whole notebook out of one Preston and into another.

## Running it

There is nothing to download yet. To build it and look around, with Go 1.26 and Node 24:

```sh
make build
./bin/preston serve
```

Open the setup link it prints. Preston is then at http://localhost:8094, with its data in `./data`.

[Running Preston](docs/hosting.md) covers containers, a NAS, Linux servers, the desktop app, settings, backups and upgrades. [Agents](docs/agents.md) covers tokens and the MCP server.

## How it is built

One Go program holds the server and the web app (Svelte 5), with SQLite or Postgres for its data. Text is edited together live with Yjs. The desktop app is the same program in a Tauri window. [Architecture](docs/architecture.md) has the data model, and [CONTRIBUTING.md](CONTRIBUTING.md) how to build, test and send a change.

## Security

To report a problem privately, see [SECURITY.md](SECURITY.md).

## License

MIT: see [LICENSE](LICENSE).
