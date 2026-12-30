# Preston: one Go binary with the SvelteKit frontend embedded.
#
#   make build      build web/ and bin/preston
#   make dev        Go server with live reload plus the Vite dev server
#   make test       Go tests, unit tests, browser tests
#   make test-pg    Go tests against a throwaway Postgres in podman/docker
#   make lint       gofmt, go vet, prettier, eslint, svelte-check, the scripts and workflows
#   make generate   regenerate query code, the API server and the API types
#   make budgets    the performance budgets
#   make visual     the screenshots against their baselines, in the pinned
#                   Playwright image (visual-update remakes them)
#   make desktop    the Linux desktop app, built and tried in a container
#   make desktop-windows  the Windows desktop app, built in a container
#   make release-bins, release-packages  the server program for Linux and Windows,
#                   packed to install

VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
COMMIT  ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo unknown)
LDFLAGS := -s -w \
	-X github.com/locodarwin/preston/server/internal/version.Version=$(VERSION) \
	-X github.com/locodarwin/preston/server/internal/version.Commit=$(COMMIT)

DIST       := server/internal/webui/dist
CONTAINER  ?= $(shell command -v podman || command -v docker)
PG_NAME    := preston-pg-test
# Below the ports the computer gives to outgoing connections, which could have it already.
PG_PORT    := 25444
PG_URL     := postgres://preston:preston@127.0.0.1:$(PG_PORT)/preston?sslmode=disable
PW_IMAGE   := mcr.microsoft.com/playwright:v1.64.1-noble
AIR        := github.com/air-verse/air@v1.67.4
SQLC       := github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1

.PHONY: build web server dev test test-go test-local test-pg test-web test-e2e test-firefox lint generate clean \
	budgets budgets-size budgets-go budgets-memory budgets-browser lighthouse visual visual-update \
	lint-scripts desktop desktop-windows release-bins release-packages

build: web server

web: web/node_modules
	cd web && npm run build
	find $(DIST) -mindepth 1 ! -name .gitkeep -delete
	cp -R web/build/. $(DIST)/

web/node_modules: web/package-lock.json
	cd web && npm ci
	touch $@

server:
	cd server && CGO_ENABLED=0 go build -trimpath -ldflags '$(LDFLAGS)' -o ../bin/preston ./cmd/preston

# The server program for each system, in bin/release: a tar.gz for Linux and a zip for
# Windows, each holding the program, and for Linux the systemd unit and its drop-in for
# Preston's own HTTPS; the install script for Linux beside them; and their checksums.
# The names carry the version, so give one: make release-bins VERSION=v0.1.0
# The version and commit (a tag's name, which may hold any character) reach the shell
# through the environment, never as text in the recipe, and must look like versions.
RELEASE_SYSTEMS := linux/amd64 linux/arm64 windows/amd64
release-bins: export RELEASE_VERSION := $(VERSION)
release-bins: export RELEASE_COMMIT := $(COMMIT)
release-bins: web
	set -e; for x in "$$RELEASE_VERSION" "$$RELEASE_COMMIT"; do \
		case $$x in '' | [!A-Za-z0-9]* | *[!A-Za-z0-9.+_-]*) \
			echo "release-bins: \"$$x\" is not a version or commit, such as v1.0.0 or 1a2b3c4" >&2; exit 1 ;; \
		esac; \
	done
	rm -rf bin/release && mkdir -p bin/release
	set -e; v=$${RELEASE_VERSION#v}; \
	ldflags="-s -w -X github.com/locodarwin/preston/server/internal/version.Version=$$RELEASE_VERSION -X github.com/locodarwin/preston/server/internal/version.Commit=$$RELEASE_COMMIT"; \
	for sys in $(RELEASE_SYSTEMS); do \
		os=$${sys%/*}; arch=$${sys#*/}; name=preston_$${v}_$${os}_$${arch}; dir=bin/release/$$name; \
		mkdir -p $$dir; exe=preston; [ $$os = windows ] && exe=preston.exe; \
		(cd server && CGO_ENABLED=0 GOOS=$$os GOARCH=$$arch go build -trimpath -ldflags "$$ldflags" -o ../$$dir/$$exe ./cmd/preston); \
		cp LICENSE $$dir/; \
		[ $$os = linux ] && cp deploy/preston.service deploy/preston-https.conf $$dir/; \
		if [ $$os = windows ]; then (cd bin/release && zip -qr $$name.zip $$name); \
		else tar -C bin/release --owner=0 --group=0 -czf bin/release/$$name.tar.gz $$name; fi; \
		rm -rf $$dir; \
	done
	cp deploy/install.sh bin/release/install.sh
	cd bin/release && sha256sum * >SHA256SUMS
	command ls -l bin/release

# The .deb and .rpm of each Linux program in bin/release (make release-bins first),
# made with dpkg-deb and rpmbuild by deploy/package/build.sh.
release-packages:
	set -e; for t in bin/release/preston_*_linux_*.tar.gz; do \
		n=$$(basename $$t .tar.gz); arch=$${n##*_}; v=$${n#preston_}; v=$${v%_linux_*}; \
		tar -xzf $$t -C bin/release; \
		sh deploy/package/build.sh bin/release/$$n/preston $$arch $$v bin/release; \
		rm -rf bin/release/$$n; \
	done
	cd bin/release && rm -f SHA256SUMS && sha256sum * >SHA256SUMS
	command ls -l bin/release

dev: web/node_modules
	@echo "Go server on :8894 (live reload), Vite on :5194 proxying /api to it"
	@trap 'kill 0' INT TERM EXIT; \
	(cd server && go run $(AIR) -c .air.toml) & \
	(cd web && npm run dev) & \
	wait

test: test-go test-web test-e2e

test-go:
	cd server && go test -count=1 ./...

test-local: web/node_modules
	cd web && npx playwright test -c playwright.local.config.ts

test-pg:
	$(CONTAINER) rm -fv $(PG_NAME) >/dev/null 2>&1 || true
	$(CONTAINER) run -d --rm --name $(PG_NAME) -p 127.0.0.1:$(PG_PORT):5432 \
		-e POSTGRES_USER=preston -e POSTGRES_PASSWORD=preston -e POSTGRES_DB=preston \
		docker.io/library/postgres:17-alpine -c max_locks_per_transaction=256 >/dev/null
	@until $(CONTAINER) exec $(PG_NAME) pg_isready -U preston >/dev/null 2>&1; do sleep 0.5; done
	cd server && PRESTON_TEST_REQUIRE_POSTGRES=1 PRESTON_TEST_POSTGRES_URL='$(PG_URL)' go test -count=1 ./...; \
		status=$$?; $(CONTAINER) rm -fv $(PG_NAME) >/dev/null; exit $$status

test-web: web/node_modules
	cd web && npx vitest --run

# Writing in Firefox: npx playwright install firefox, once.
test-firefox: build
	mkdir -p tmp/firefox-$(E2E_RUN)
	cd web && PRESTON_E2E_DIR=tmp/firefox-$(E2E_RUN) PRESTON_E2E_PORT=$(E2E_PORT) \
		npx playwright test -c playwright.firefox.config.ts --reporter=line

# Each screen size in E2E_SHARDS parts, all at once, each with a server and a new folder of
# its own under tmp/. Tests that change how everyone signs in (last) have a server to themselves.
# One file: make test-e2e E2E=e2e/sync.e2e.ts E2E_SHARDS=1
E2E_SHARDS ?= 2
E2E_PORT ?= 4273
E2E ?=
E2E_RUN := $(shell date +%Y%m%dT%H%M%S)-$(shell echo $$PPID)
test-e2e: build
	mkdir -p tmp
	cd web && export PRESTON_E2E_LAST=alone; pids=; n=0; \
	part() { n=$$((n + 1)); \
		PRESTON_E2E_DIR=tmp/e2e-$(E2E_RUN)-$$n PRESTON_E2E_PORT=$$(($(E2E_PORT) + n)) \
			npx playwright test --workers=4 --pass-with-no-tests "$$@" $(E2E) >../tmp/e2e-$(E2E_RUN)-$$n.log 2>&1 & \
		pids="$$pids $$!"; }; \
	for size in desktop phone; do for i in $$(seq $(E2E_SHARDS)); do \
		part --project=$$size --shard=$$i/$(E2E_SHARDS); done; done; \
	[ -n "$(E2E)" ] || part --project=last; \
	bad=0; for p in $$pids; do wait $$p || bad=1; done; \
	grep -hE '^ +[0-9]+ (passed|failed|flaky|did not run)|^    \[(desktop|phone|last|setup)\]' ../tmp/e2e-$(E2E_RUN)-*.log; exit $$bad

# The performance budgets, every one, on this machine: initial JavaScript,
# the server's API p95 and bootstrap on SQLite and Postgres, idle memory,
# first sync, warm start and interactions in the browser, and
# Lighthouse's first loads. Each prints what it measured.
budgets: build budgets-size budgets-go budgets-memory budgets-browser lighthouse

budgets-size:
	cd web && npm run budget:size

# Postgres shares the host's network here: rootless podman's port
# forwarding (pasta) adds tens of milliseconds to some round trips, up to
# 200 ms, which the budgets would count as Preston's. It listens only on
# 127.0.0.1, at PG_PORT.
budgets-go:
	$(CONTAINER) rm -fv $(PG_NAME) >/dev/null 2>&1 || true
	$(CONTAINER) run -d --rm --name $(PG_NAME) --network host \
		-e POSTGRES_USER=preston -e POSTGRES_PASSWORD=preston -e POSTGRES_DB=preston \
		docker.io/library/postgres:17-alpine -c max_locks_per_transaction=256 \
		-c listen_addresses=127.0.0.1 -c port=$(PG_PORT) >/dev/null
	@until $(CONTAINER) exec $(PG_NAME) pg_isready -U preston -h 127.0.0.1 -p $(PG_PORT) >/dev/null 2>&1; do sleep 0.5; done
	cd server && PRESTON_BUDGETS=1 PRESTON_TEST_REQUIRE_POSTGRES=1 PRESTON_TEST_POSTGRES_URL='$(PG_URL)' \
		go test -count=1 -run TestBudgets -v ./internal/httpapi/; \
		status=$$?; $(CONTAINER) rm -fv $(PG_NAME) >/dev/null; exit $$status

budgets-memory:
	scripts/budget-memory.sh

budgets-browser: web/node_modules
	cd web && npx playwright test -c playwright.budgets.config.ts

lighthouse: web/node_modules
	cd web && node scripts/lighthouse.mjs

# Screenshots differ between machines, so they are taken only in the
# Playwright image whose version @playwright/test pins.
VISUAL = $(CONTAINER) run --rm --ipc=host --security-opt label=disable \
	-v $(CURDIR):/w -w /w/web $(PW_IMAGE) npx playwright test -c playwright.visual.config.ts

visual: build
	$(VISUAL)

# Every baseline made again, not only those past the threshold: a shot left
# as it was keeps an older render, nearly the same, and enough of those
# drift until an unchanged screen fails.
visual-update: build
	$(VISUAL) --update-snapshots=all

lint: web/node_modules
	@test -z "$$(gofmt -l server)" || (gofmt -l server; echo "gofmt: files above need formatting"; exit 1)
	cd server && go vet ./...
	cd web && npm run lint && npm run check
	$(MAKE) lint-scripts

# The shell scripts and the workflows. shellcheck looks at them too where it is installed.
lint-scripts:
	set -e; for f in $$(git ls-files '*.sh'); do \
		case $$(head -n 1 $$f) in *bash*) bash -n $$f ;; *) sh -n $$f ;; esac; done
	! command -v shellcheck >/dev/null || shellcheck -S warning $$(git ls-files '*.sh')
	scripts/check-workflows.sh
	scripts/check-workflows.test.sh

generate: web/node_modules
	cd server/internal/store && go generate
	cd server/internal/httpapi/api && go generate
	cd web && npm run generate

# The desktop app for Linux, built and tried with no screen in a container of Ubuntu
# 24.04, so nothing need be installed here. It goes to bin/desktop, as APP_VERSION=1.2.3
# or with no version. UPDATES_AT is only for a test (desktop/scripts/in-container.sh).
DESKTOP_DIR := $(CURDIR)/tmp/desktop
APP_VERSION ?=
desktop: build
	mkdir -p $(DESKTOP_DIR)/cargo $(DESKTOP_DIR)/linux $(DESKTOP_DIR)/smoke bin/desktop
	SKIP_WEB=1 TARGET=x86_64-unknown-linux-gnu PRESTON_VERSION='$(VERSION)' PRESTON_COMMIT='$(COMMIT)' sh desktop/scripts/build-sidecar.sh
	$(CONTAINER) build -q -t preston-desktop-linux --target linux -f desktop/scripts/Containerfile desktop/scripts
	$(CONTAINER) run --rm --network=host --security-opt label=disable \
		-v "$(CURDIR)/desktop:/app" -v "$(DESKTOP_DIR)/cargo:/cargo" -v "$(DESKTOP_DIR)/linux:/target" \
		-v "$(DESKTOP_DIR)/smoke:/smoke" -v "$(CURDIR)/bin/desktop:/out" \
		-e APP_VERSION='$(APP_VERSION)' -e UPDATES_AT='$(UPDATES_AT)' preston-desktop-linux bash scripts/in-container.sh

# The desktop app for Windows, built on Linux: the installer and the portable zip, in
# bin/desktop. Nothing here can start it. The build downloads Microsoft's C runtime and
# Windows SDK, under Microsoft's license for them.
desktop-windows: build
	mkdir -p $(DESKTOP_DIR)/cargo $(DESKTOP_DIR)/windows bin/desktop
	SKIP_WEB=1 TARGET=x86_64-pc-windows-msvc PRESTON_VERSION='$(VERSION)' PRESTON_COMMIT='$(COMMIT)' sh desktop/scripts/build-sidecar.sh
	$(CONTAINER) build -q -t preston-desktop-windows --target windows -f desktop/scripts/Containerfile desktop/scripts
	$(CONTAINER) run --rm --security-opt label=disable \
		-v "$(CURDIR)/desktop:/app" -v "$(DESKTOP_DIR)/cargo:/cargo" -v "$(DESKTOP_DIR)/windows:/target" \
		-v "$(CURDIR)/bin/desktop:/out" \
		-e APP_VERSION='$(APP_VERSION)' preston-desktop-windows bash scripts/build-windows.sh /out

clean:
	rm -rf bin web/build web/.svelte-kit
	find $(DIST) -mindepth 1 ! -name .gitkeep -delete
