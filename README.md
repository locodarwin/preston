<p align="center">
  <img src="web/static/favicon.svg" width="72" height="72" alt="">
</p>

<h1 align="center">Preston</h1>

Preston is an app for writing books. It runs on your own server or NAS, or as a desktop app for Windows and Linux with no server at all. Everything you write is kept on your device as well, so it works offline and syncs later.

**Preston is at its start.** There is no release, and nothing here is ready for a book you care about.

## What it is for

A library holds your projects, such as novels, stories, essays and scripts, on their own or in a series. A project is a tree of parts, chapters and scenes, shown and edited as one long page. Beside it is a compendium: pages for characters, places and anything else.

## Where it stands

**Works today:** the server, on Linux and in a container, with SQLite or Postgres; accounts by invitation, with passkeys, emailed links and authenticator apps; libraries that sync between devices; backups; and the desktop app on Linux.

**Being built now, for the first release:** the manuscript editor with its chapters and scenes, focus mode, find and replace, spell check, the compendium, history and comments, importing from Word, and exporting to Word, Markdown and EPUB.

**Not yet:** a first release, and so automatic updates; plot tools, timelines and goals; suggested changes; script formatting; print layout and covers.

The Windows server and desktop app are built on Linux, and nobody has started them on Windows yet.

## Running it

There is nothing to download yet. To build it and look around, with Go 1.26 and Node 24:

```sh
make build
./bin/preston serve
```

Open the setup link it prints. Preston is then at http://localhost:8094, with its data in `./data`.

[Running Preston](docs/hosting.md) covers containers, a NAS, Linux servers, the desktop app, settings, backups and upgrades.

## How it is built

One Go program holds the server and the web app (Svelte 5), with SQLite or Postgres for its data. Text is edited together live with Yjs. The desktop app is the same program in a Tauri window. [Architecture](docs/architecture.md) has the data model, and [CONTRIBUTING.md](CONTRIBUTING.md) how to build, test and send a change.

## Security

To report a problem privately, see [SECURITY.md](SECURITY.md).

## License

MIT: see [LICENSE](LICENSE).
