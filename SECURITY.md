# Security

## Reporting a vulnerability

Please report security problems privately, not in a public issue. On this repository's **Security** tab, choose **Report a vulnerability**: it reaches the maintainer alone.

Say what you found, how to reproduce it, and what someone could do with it. You can expect an answer within a week. A fix comes in a release before the details are published, and you are credited in its notes unless you would rather not be.

## Supported versions

Preston has no release yet. Once it does, only the latest gets security fixes. Upgrading is described in [docs/hosting.md](docs/hosting.md#upgrading).

## Checking a release

Every file in a release has a checksum in `SHA256SUMS` and GitHub's attestation, in `preston.intoto.jsonl`, that Preston's release workflow built it from the release's tag. [docs/hosting.md](docs/hosting.md#checking-a-download) shows how to check one.

## Running it safely

HTTPS, proxies, and keeping the data folder and backups private are covered in [docs/hosting.md](docs/hosting.md#keeping-it-safe).
