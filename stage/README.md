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

## Things to try

- **Write a book.** Make a project and start typing. Ctrl+Shift+Enter starts a new scene at the cursor, Ctrl+F finds and replaces, and Focus mode is at the bottom right.
- **Bring in a manuscript.** Import on the library page takes a Word file, Markdown or text. Keep your own copy: this is a test build.
- **Compendium and notes.** The tabs beside Write. A book's compendium has templates for people and places.
- **Export it.** In the project's menu, as EPUB, Word, Markdown or one Preston file. The Preston file has the manuscript, not the compendium or notes.
- **Write offline.** In the browser's developer tools, set the network to Offline, keep writing, then go back online. The dot at the bottom of the sidebar says what is happening.
- **Sign in on a second device.** Open Preston in a private window or another browser, ask for an email link, and copy the link boxed in the terminal into that window. Then change things in one window and watch the other.
- **Passkeys.** Settings, Security, Add a passkey; then sign out and sign in with it.
- **Invite someone.** Make a shared library, invite an address from Settings, Library, and open the boxed invitation link in a private window.

## Options

```text
python stage/run.py --port 9000   another port (it is remembered for next time)
python stage/run.py --fresh       delete the test data and start over
python stage/run.py --lan         reachable from your phone on the same network
```

Without `--port`, Preston uses the port it used last time, or else 8894 or the next free port after it. Windows sometimes sets aside whole blocks of ports (for Hyper-V, WSL or Docker) and refuses them with a permissions error; `netsh interface ipv4 show excludedportrange protocol=tcp` lists them.

With `--lan`, Preston is plain HTTP on an IP address, so phones will not offer passkeys there and the app will not open offline on the phone. Everything else works.

It runs beside a test build of any other app: its port and its data are its own. Test data is kept between builds: `~/.local/share/preston-test` on Linux, `%LOCALAPPDATA%\preston-test` on Windows. Data from an early test build that this one can't open is kept beside it, as `preston-test-old-1`, and Preston starts over.
