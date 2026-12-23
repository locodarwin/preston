# The runner

Every job of Preston's CI runs on its owner's own computer, Wintermute, and none on GitHub's machines: the tests, the nightly run, the container image, the desktop apps and the releases. There are three runner slots, each taking one job at a time in a fresh container of Ubuntu 24.04 with its own Postgres. They belong to a user of their own, `preston-ci`, and share nothing with any other project's runner on the computer.

## Setting it up

1. Make a [fine-grained token](https://github.com/settings/personal-access-tokens/new) (https://github.com/settings/personal-access-tokens/new): Repository access, Only select repositories, `locodarwin/preston`; Permissions, Repository permissions, **Administration: Read and write**. Nothing else; GitHub adds Metadata: Read-only by itself. That is what GitHub asks of a one-job registration.
2. From the repository, run this, and paste the token when it asks:

   ```sh
   sudo deploy/runner/setup.sh
   ```

The first run builds the image: a few minutes, and about 8 GB in `/home/preston-ci`. The slots start with the computer. While it is off, jobs wait in GitHub's queue, for up to a day.

Run the same command again after changing anything here, or `web/package.json`'s Playwright version. It keeps the token and restarts the slots, so a job running then is lost and has to be run again. `setup.sh 5` makes it five slots.

```sh
sudo -u preston-ci XDG_RUNTIME_DIR=/run/user/$(id -u preston-ci) systemctl --user status 'preston-runner@*'
sudo -u preston-ci XDG_RUNTIME_DIR=/run/user/$(id -u preston-ci) journalctl --user -u preston-runner@1 -f
sudo deploy/runner/setup.sh uninstall   # takes all of it off the computer again
```

To replace the token, delete `/home/preston-ci/.config/preston-runner/auth` and run `setup.sh` again. A slot that can't get a registration says so in its journal and tries again each minute.

## What a job can reach

Packages' install scripts run in jobs, so a job is treated as anyone's code:

- **Nothing of the last job.** Each job gets a new container from the image and nothing else. A slot asks GitHub for a registration good for one job (`slot.sh`), with a token that no container sees.
- **No root.** The job's user has no sudo and can't gain rights, and the container has only the few capabilities that starting Postgres takes. What jobs need is in the image.
- **Only the internet.** `firewall.nft` refuses `preston-ci`'s traffic, and so every container's, to this computer, the home network, the tailnet and other private ranges. The local resolver's DNS is the one way in.
- **No files of anyone's.** No folder of the computer's is mounted, and the containers belong to another user. `/small-disk` is 32 MB of memory for the tests of a full disk, which may not mount one themselves (`PRESTON_TEST_SMALL_DISK_AT`).
- **Only so much of the computer.** Each slot has at most 16 cores, 24 GB of memory and a low priority.
- **Only what a person with write access started.** `job-started.sh` runs before a job's first step and refuses anything but a push or a run by hand, so a pull request from a fork gets no further. No workflow starts from a pull request either, and `scripts/check-workflows.sh` (`make lint`, and CI) fails if one does or if a job asks for any other runner.

Someone with write access to the repository, or a bot that has it such as Renovate, can run code here within those limits.

## What had to change to run here

- **The container image** is made by `scripts/build-image.sh`, for amd64 and arm64, with no container engine. A build of the Dockerfile, with Buildah or anything like it, needs a range of user IDs. In a container that takes a program with root's rights (`newuidmap`), which `no-new-privileges` stops, and `CAP_SYS_CHROOT`. Rather than loosen those for every job, the script puts the program on the Dockerfile's own base as a layer, with the settings it reads from the Dockerfile's last stage, and stops if that stage has changed in a way it doesn't know.
- **The Linux app** is built in Ubuntu 22.04 for its older glibc. The image holds that as a folder, `/opt/jammy`, and bubblewrap makes it the root for the build, with no rights the job doesn't have (`desktop/scripts/in-jammy.sh`).
- **The Windows app and server** are built on Linux, the app with cargo-xwin and NSIS (`desktop/scripts/build-windows.sh`). **CI never starts either on Windows.** Tauri calls this kind of build a last resort, less tested than one made on Windows, so try the installer and the zip on a Windows computer before tagging a release: Actions, Release, Run workflow makes them. The Go tests don't run on Windows either; CI only checks that they build for it. The build fetches Microsoft's C runtime and Windows SDK each time, which means accepting [Microsoft's license terms](https://visualstudio.microsoft.com/license-terms/mlt031519/) for them.
- **Services** in a workflow would need Docker. Postgres is in the image, on `localhost:5432`, user, password and database `preston`.

## Trying the image by hand

As any user, with a slot's limits and nothing of GitHub's:

```sh
podman build -t preston-desktop-build -f desktop/scripts/Containerfile desktop/scripts
podman build -t preston-runner deploy/runner
deploy/runner/slot.sh check          # everything a job needs is there
deploy/runner/slot.sh check id       # or any command, as a job's user
```

The runner's own version is pinned in `Containerfile` with its checksum, from [its releases](https://github.com/actions/runner/releases). GitHub stops giving jobs to a runner that is far behind, so move it now and then and run `setup.sh` again.

## Before going public

GitHub advises against runners of your own on a public repository, because anyone can open a pull request with code in it. Two things here answer that, and the settings below are the third. Do all of these first:

- [ ] Settings, Actions, General: require approval for **all external contributors** before a pull request from a fork runs anything, and never approve one that changes `.github/`.
- [ ] The same page: workflow permissions are read-only, and Actions can't create or approve pull requests.
- [ ] `scripts/check-workflows.sh` passes, and `setup.sh` has been run since `job-started.sh` last changed.
- [ ] From another account, open a pull request from a fork with a workflow in it that starts on `pull_request` and asks for `[self-hosted, preston]`. Approve that one run, and see it fail at "Set up runner".
- [ ] Only people you would let run code on this computer have write access, bots included.
- [ ] Rules protect `main` and tags matching `v*`, and the `release` environment allows only those tags.
- [ ] Earlier runs' logs and files hold nothing private. They become public too; delete the runs that do.
