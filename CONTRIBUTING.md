# Contributing to Preston

Bug reports and ideas go in [Issues](https://github.com/locodarwin/preston/issues). Security problems go privately, as [SECURITY.md](SECURITY.md) says, never in a public issue.

## Building it

You need Go 1.26 and Node 24.

```sh
make build
./bin/preston serve
```

Then open http://localhost:8094. Data goes in `./data` unless you set `--data-dir`. [docs/hosting.md](docs/hosting.md#building-it-yourself) has the container and the desktop app.

## Working on it

```sh
make dev       # Go on :8894 with live reload, Vite on :5194
make test      # Go, unit and browser tests
make test-pg   # Go tests against Postgres in a container
make lint      # formatting, types, the scripts and the workflows
make budgets   # the performance budgets
make visual    # screenshots against their baselines, in a container
make desktop   # the Linux desktop app, built and tried in a container
make desktop-windows  # the Windows desktop app, built in a container
make generate  # code generated from the API spec and the queries
```

After a change meant to look different, `make visual-update` makes every baseline again. Look at the new pictures before committing them.

Browser tests take `test` from `web/e2e/test.ts`, which closes every window a test opened. One that holds or answers requests itself is a `routed` test, with no service worker to send past it. `make lint` says so when one forgets.

## Sending a change

- [docs/architecture.md](docs/architecture.md) has the data model and the names used in the code. A new feature starts there.
- The API is defined first in `shared/openapi.yaml`; the Go and TypeScript code is generated from it with `make generate`, and committed.
- Every database change needs a migration for both SQLite and Postgres. One that has been in a build never changes.
- Keep the tests passing (`make test` and `make lint`), and add one that would have caught the bug you fix.
- US spelling, and no em dashes.
- A push to `main` and a pull request run the CI workflow. Two more run only when someone starts them, under Actions: Long tests, for what is too slow for every push, and Packages, which builds the desktop app and the server's packages. None of them publishes anything, and `make lint` fails if one could.
