# Updates

XeeonOS updates the whole system at once, A/B style: the new version is
written into the free `/usr` slot while the current one keeps running, and it
starts at the next restart. Nothing is installed automatically by default.

## What an update is

One directory of files per version, built by CI with `tools/mkupdate.sh`:

| File | Content |
| --- | --- |
| `xeeonos_<v>.efi` | Unified Kernel Image (kernel + initrd + command line with the verity hash of its `/usr`) |
| `xeeonos_<v>.usr-x86-64.<uuid>.raw.zst` | the `/usr` partition (erofs) |
| `xeeonos_<v>.usr-x86-64-verity.<uuid>.raw.zst` | its dm-verity hash tree |
| `SHA256SUMS`, `SHA256SUMS.gpg` | manifest and its GnuPG signature |
| `xeeonos_<v>.usr-x86-64.<uuid>.raw.chunks` | the same `/usr` in chunks, for delta updates |
| `xeeonos_<v>.usr-x86-64.<uuid>.raw.chunks-index` | the list of the chunks |
| `SHA256SUMS.delta`, `SHA256SUMS.delta.gpg` | manifest of the chunks and its signature |

The chunks have a manifest of their own because builds from before delta
updates download every file `SHA256SUMS` lists: they keep downloading the
whole image, as before, without the chunks.

## Where updates come from

Every push to `testing`, and every stable release, publishes its update to the GitHub container
registry as an OCI artifact, readable without login:

    ghcr.io/xeeonos/core:<version>   e.g. 27.1-2T3, 27.0-1S25, 27.0.1-1S26
    ghcr.io/xeeonos/core:<channel>   testing, stable

Pull requests never publish.

## On the system

```sh
xctl status                      # version, channel, /usr slots
xctl update --check              # is there a newer version? (no root, no download)
sudo xctl update                 # install the newest version of the channel
xctl update --from /run/media/usb/update        # from a directory
xctl update --from http://server/xeeonos/       # from a web directory
xctl channel                     # show the channel
xctl channel list                # the channels published on the registry
sudo xctl channel set testing    # switch channel (stored in /etc/xeeonos/channel)
sudo xctl channel reset          # back to the channel of the running version
```

`xctl update` downloads only the signed manifest first (a few hundred bytes)
and checks its signature with the keys in `/usr/lib/xeeonos/update-keyring.gpg`.
The manifest names the version (`xeeonos_<version>.efi`) and its build code
(`xeeonos_<version>.build-<code>`). If that build is not newer than the
running one, or already failed to start on this computer, it stops there:
nothing else is downloaded. Otherwise it downloads the files the manifest
lists, checks their hashes, and only then runs `systemd-sysupdate`, which
writes them into the free slot (`/usr/lib/sysupdate.d/`). `--check` stops
after the version check.

### Build codes and changing channel

Every build has a **build code**, like macOS's: `2T15` = cycle 2, testing,
build 15 of the cycle (`S` stable, `D` a build that is not published). It is
written by `mkosi.postinst` into os-release (`XEEONOS_BUILD`, shown by `xctl
status` and Settings > About) and by `tools/mkupdate.sh` into the signed
manifest, so it is known before anything is downloaded. **An update is
installed only if its build is newer than the running one, whatever the
channel:** a higher cycle, or the same cycle and a higher count. The letter
only tells the channel; the version names (27.0-1S25, 27.1-2T3) are not
compared. Names without a code (26.12.7 and older) have no channel and
are older than any build with one.

- **Cycles.** A cycle ends when a **major or minor** stable (27, 27.1, see
  "Version numbers") made from a testing commit ("Create new stable") is
  really **published**: the publication marks the frozen testing commit
  (`refs/xeeonos/cycles/<n>`). That stable and its later fixes (patches:
  27.0.1, 27.0.2) stay in cycle n; the next testing build starts n+1. A
  patch never ends a cycle, also when it is made from a testing commit (a
  security fix): it continues the count of the cycle of the version it
  fixes, so it is always older than the testing builds. Cycles never start
  again from 1, not even with the next year's major (28): a newer build
  would look older. The
  stable's code is reserved at the freeze; while its pull request is open,
  testing goes on in cycle n with higher counts, so a testing build never
  moves to a stable older than itself. A stable that is skipped (its pull request red, closed or never
  merged) marks nothing: testing stays in its cycle, and the count the
  stable took is only a gap. A backport stable (nothing new from testing,
  like 26.12.8) never ends a cycle: it stays in the cycle of the stable
  before it (0 for the stables before the codes). Merges, Arch snapshots and
  the calendar do not change it. `tools/test-build-code.sh` checks these cases.
- **Counts.** One per cycle, shared by testing and stable, starting at 1. A
  published build reserves its count when its build starts (job "Reserve the
  build code": it creates `refs/xeeonos/builds/<cycle>/<count>`, and creating
  a ref that exists fails), so no two builds get the same code. A failed or
  repeated build leaves a gap, which does no harm. Pull requests take the
  next count without reserving it.

**Names people read.** Settings, notifications, `xctl` and os-release's
`PRETTY_NAME` show `XeeonOS 27.1 (testing build)` for a testing build and
`XeeonOS 27.1`, `XeeonOS 27.0.1` for stable ones; a major (technical name
`27.0`) reads `XeeonOS 27`, and a testing build of it `XeeonOS 27 (testing
build)`. The code is shown apart as the **build number** ("Numero build" in
Italian). Where two testing builds of the same version meet, the build number tells them apart ("Build number 2T4 · installed
now 2T3"), and notifications say "A new testing build is available". The
rule is in `version::display` (xctl), `tools/display-name.sh` (PRETTY_NAME,
release titles), `xe_version_display` (Settings), `displayVersion` (XeeonOS
Shell) and the update notifier: change them together. The files
`/var/lib/xeeonos/update-available` and `update-installed` hold the version
on the first line and its build code on the second.

| Build | Code |
|---|---|
| last testing of cycle 1 | 1T24 |
| stable 27 (major), frozen from it (pull request open) | 1S25 |
| testing while that pull request is open | 1T26 |
| stable 27 published: first testing after it (prepares 27.1) | 2T1 |
| (stable skipped instead: next testing) | (1T27) |
| stable 27.0.1, a patch | 1S28 |
| stable 27.1 (minor) published: first testing after it (prepares 27.2) | 3T1 |

So after `sudo xctl channel set <channel>`, in both directions, XeeonOS moves
to the other channel as soon as it has a build newer than the running one,
and until then stays where it is and says so: from 1S25 to testing, 2T1 is
installed; from 2T1 to stable, 1S28 is not (a fix of the previous cycle),
the next stable of cycle 2 is.

Builds made before the codes (26.12.7 and earlier) have none and count as
older than any build with one; between two builds without one, the versions
are compared, as before. The first stable with a code is the backport
26.12.8 (`26.12.8-0S1`, cycle 0); 27 (`27.0-1S<n>`) ends cycle 1.

systemd-boot (and systemd-sysupdate) sort versions by name, so a new build
whose name sorts lower than the running one would not start by itself:
`xctl update` sets it as the preferred boot entry (`bootctl set-preferred`,
UEFI variable `LoaderEntryPreferred`). systemd-boot starts it while it has
attempts left (boot counting, [rollback.md](rollback.md)); if all 3 fail it
skips it and starts the version left, as for any failed update. Once the new
version has started correctly, `xctl boot-menu --sync` forgets the preference.
Test channels (`tools/ci/channels.sh`) tries it on every change of these
parts.

## Delta updates

Most of `/usr` does not change from one version to the next, so `xctl
update` downloads only what is new (`xctl/crates/xctl-update/src/delta.rs`):

1. The build (`tools/mkupdate.sh` → `mkdelta`, `xctl/crates/mkdelta`) cuts the `/usr` image
   into content-defined chunks (FastCDC, 16 to 256 KiB, 64 KiB on average,
   `xctl/crates/xctl-delta`): the same files give the same chunks even when
   everything around them moved. It publishes every different chunk once,
   each compressed on its own (zstd -19), one after the other in `.chunks`,
   and their list in `.chunks-index`: the sha256 and length of every chunk
   in the order of the image, where it is in `.chunks`, and the sha256 of
   the whole image. `SHA256SUMS.delta` (signed) holds the hash of both.
2. `xctl update` checks the signature of `SHA256SUMS.delta`, downloads the
   index and checks its hash, then cuts the running `/usr` the same way. It
   reads it through its dm-verity device, so what it reads is checked by
   the kernel. The app shows "Comparing with the installed version…".
3. The chunks it does not have are downloaded as HTTP ranges of `.chunks`
   (neighbouring ones in one range, up to 16 MiB; all with one curl
   connection). From the registry, the address of the CDN behind it is
   asked once every 200 ranges.
4. The new image is rebuilt as `xeeonos_<v>.usr-x86-64.<uuid>.raw` (not
   compressed, zeros left as holes), each downloaded chunk checked against
   the index, and the whole image against the signed sha256. Then
   `systemd-sysupdate` writes it as usual (`20-usr.transfer` takes `.raw`
   as well as `.raw.zst`). The verity partition and the kernel are always
   downloaded whole (small, and they change entirely).

Anything that goes wrong (no chunks published, a server that does not send
parts of files, a hash that does not match, more than 80% of the image to
download anyway) makes it say why and download the whole image, as before.
`Delta=no` in `/etc/xeeonos/update.conf` turns delta updates off.

Measured on real images: an update within one Arch snapshot downloads
134 to 270 MiB instead of about 1750 MiB; a new Arch snapshot about 550 to
580 MiB.

Before writing the new version, `xctl update` takes a snapshot of the
settings and users' files ([snapshots.md](snapshots.md)). A timer runs
`xctl update --check` every day (`sudo xctl update --set-check-interval
6h|1d|7d|off` changes how often), then `xctl update --extensions --check`;
`xctl status` and the login message say when a new version is available
([maintenance.md](maintenance.md)). On the GNOME desktop a notification
says so too (or that system extensions have newer builds), and the Updates
page of Settings installs them with a progress bar
([settings.md](settings.md)).

## Channels and versions

The channel is the branch, with the same name everywhere (branch, `xctl
channel`, registry tag).

| Branch / channel | What | Versions |
|---|---|---|
| `testing` | What comes next: new features, new Arch snapshots; every merge is published | `27.1-2T3` (it prepares 27.1) |
| `stable` | Fixed versions; changes only through a pull request | `27.0-1S25` (read "27"), `27.0.1-1S26`, `27.1-2S9` (before: `26.12.8-0S1`, `26.12.7`) |

### Version numbers

Stable versions are numbered **YY.M.P** (`tools/next-stable.sh`), not by
the month:

| Kind | Number | When |
|---|---|---|
| **major** | `27` (technical name `27.0`), `28` | the first stable of a year's line, when the owner decides: one per year, the year of its publication |
| **minor** | `27.1`, `27.2` | new features from testing, in any month, also in the next year, until the next major |
| **patch** | `27.0.1`, `27.1.1` | security and urgent fixes: one more on the version they fix |

So if no major comes out in January 2028, stable stays on the 27 line
(27.3, 27.3.1, ...) until the owner starts 28. The first of this numbering
is 27 (January 2027); 26.12.8 and older counted the month and have no
minor after them (only a major, or a patch 26.12.9).

The kind is chosen when the stable starts: **Create new stable** asks for
it (default minor) and names its branch `new-stable-<run>-<kind>`; any
other pull request to stable (a fix by hand, `arch-snapshot-stable` from
the security check) is a patch. At the merge, **Publish stable** reads the
kind from the branch of the pull request merged. Security stables are
always patches.

**Testing builds** carry the number of the version testing prepares, the
next minor: `27.0-1T<n>` ("27 (testing build)") until 27 is out, then
`27.1-2T<n>`; when the owner starts the next major instead, that number
is simply skipped (testing 27.3 becomes stable 28). The names are only
for people: updates follow the build code.

**Everything enters stable through a pull request, and every merge is
published.** There are two ways in:

- **Ordinary updates**, started by hand (see "Arch snapshots" below):
  usually on Tuesday **Update Arch snapshot** opens a pull request that
  moves `testing` to a new Arch snapshot; usually every other Monday
  **Create new stable** (`.github/workflows/release.yml`, Run workflow on
  `testing`, choosing major, minor or patch) freezes a commit of testing in
  a branch `new-stable-<run>-<kind>` and opens a pull request from it to
  `stable`. Neither merges by itself: each
  is merged by hand once its own Build is green, and the one to stable only
  after the owner's OK.
- **Everything else, by hand**: a pull request to `stable` made for the
  purpose: a fix of xctl or of the configuration taken from testing
  (cherry-pick, same Arch snapshot), or an urgent security update, which
  moves the whole Arch snapshot (never single packages).

A pull request to stable is built as the version it would become
(`27.1-2D4`: the next number from `tools/next-stable.sh` for its kind and a development code) and runs **every** test (none is skipped as
"not touched"), plus one more:

- **Test stable-update** (`tools/ci/stable-update.sh`): a disk made from the
  stable version published today, with some data and an optional extension
  turned on, updates itself to the pull request's build with its own xctl;
  the new version must start with the data and the extension. It also runs
  on pull requests to testing that touch the update or the version names
  (`tools/ci/affects.txt`).

The optional extensions are not built here: only
[xeeonos/extensions](https://github.com/xeeonos/extensions)
builds, tries and publishes them, for every published version.

When it is green and merged, `.github/workflows/stable.yml` publishes it by
itself:

1. works out the number by the kind of the pull request merged (see
   "Version numbers"; the tags `v<version>-<c>S<n>` say which versions
   exist): `27.0`, `27.1` or `27.0.1`;
2. builds that commit and runs everything again, the test above
   included (`build.yml`);
3. only if all are green: publishes the signed update as `27.1-2S9` and on
   the channel `stable`, and the GitHub release `v27.1-2S9` ("XeeonOS
   27.1") with the ISO (which tags the commit `v27.1-2S9`). If anything is red, nothing is
   published ("Re-run failed jobs" tries again). The optional extensions
   are then published by xeeonos/extensions, which builds them for every
   published version; `xctl update` waits for the ones turned on.

On `stable` a ruleset requires a pull request with every check green; nobody
pushes to it directly.

**Two ISOs.** The **full ISO** carries the system and installs offline; at
2.6 GB it is over GitHub's 2 GiB limit for release files, so it stays in
the run's artifact `xeeonos-iso` (14 days). The **network ISO** carries only
the live system (about 750 MB): `xctl install-system` downloads the system
from the channel the ISO was built for, the same signed files as an update
(it asks to set up the network if there is none). Both are tested
(`Test iso-install`).

**The network ISO is on GitHub Releases**, the one the tests installed from,
with `SHA256SUMS` signed by the update signing key (`SHA256SUMS.gpg`):

| Channel | Release | Kept |
|---|---|---|
| `testing` | pre-release `v27.1-2T3`, never "Latest" | only the newest (older testing pre-releases and their tags are deleted) |
| `stable` | release `v27.0-1S25` ("XeeonOS 27"), marked "Latest" | all |

**Every release has a changelog**, against the previous version of the
same channel (testing against the previous testing build, stable against
the previous stable version), made at publication by
`tools/changelog.py`: the pull requests merged since then (each with the
items under the `## Changelog` heading of its description, see
`.github/pull_request_template.md`), the packages and Flatpak applications
added to or removed from the image, the Arch
snapshot (old → new) with the security advisories it fixes (any
severity), the Arch news in between, the important packages and new major
versions, every package that changes (folded), and the known issues (open
`accepted-bug` issues). It is the text of the GitHub release, and it is in
the summary of the publishing run.
A stable version can have a text of its own, `docs/releases/<version>.md`
(`27.0.md`; one line per paragraph, because GitHub keeps the line breaks):
it takes the place of the list of pull requests, and the Arch part follows.

GitHub takes files up to 2 GiB: a bigger network ISO would not be published
(the run shows a warning); it stays in the run's artifact `xeeonos-iso-net`.

**Extensions** fit exactly one version (`SYSEXT_LEVEL=<version>`, see
[extensions.md](extensions.md)): every published version has its own.

Updates only go forward, by build code (see "Build codes and changing
channel"): a channel whose newest build is older than the running one offers
nothing until it has a newer one.

### Arch snapshots

XeeonOS is built from a dated snapshot of the Arch Linux Archive
(`Snapshot=` in `mkosi.conf`). It moves only through pull requests, and
**nothing is merged or published by itself**: GitHub runs no schedule
(it starts them many hours late). The Security check is started by hand
every morning and after every green testing build, and at most opens pull
requests.

| When | Workflow | What |
|---|---|---|
| By hand, usually Tuesday | **Update Arch snapshot** (`snapshot.yml`) | a pull request that moves testing to the newest complete snapshot (Monday's on a Tuesday); its CI runs, a broken patch is fixed in the same pull request, and merging it publishes testing |
| By hand, usually every other Monday, after the owner's OK | **Create new stable** (`release.yml`, on `testing`) | a pull request testing -> stable (`head`: testing now; `settled`: the newest green commit whose snapshot has been on testing for at least 5 days); merging it once green publishes the next stable version |
| By hand every morning, and whenever a testing build turns green | **Security check** (`security.yml`) | security fixes: opens the pull requests above at once (below) |

**Before moving testing**, `tools/arch-snapshot.py report` checks:

- the **Arch news** published since the current snapshot: each one holds
  the snapshot back until it is read. It gets an issue labelled
  `arch-news`; close it once XeeonOS is ready for the news (with a pull
  request to testing if it needs a change);
- the **Arch bug tracker** (gitlab.archlinux.org): open bugs of severity
  critical or high, reported since the current snapshot, for a package of
  XeeonOS that changes. Each one holds the snapshot back and gets an issue
  labelled `arch-bug`, which the workflow closes by itself when the bug no
  longer holds it back.

If anything holds it back, testing stays on its snapshot that week, and
the run comments on the issues that hold it. A news feed or bug tracker
that cannot be read holds it back too: the run fails, so GitHub notifies
you, and says why. Otherwise the pull request
`arch-snapshot-testing` is opened (or moved, if one is still open) and its
CI runs. It is not merged by itself: merged by hand, testing publishes; red,
it is fixed in the same pull request.

**Security.** Every morning (by hand) and after every green testing
build, `tools/arch-snapshot.py security` compares the
advisories of the Arch security tracker (security.archlinux.org), severity
Critical or High, with the packages of testing and of stable:

1. testing lacks a fix that the newest Arch snapshot has: Update Arch
   snapshot runs at once with that snapshot and opens its pull request;
2. stable lacks a fix that the newest green build of testing (or the
   newest Arch snapshot) has: Update Arch snapshot runs at once with
   branch `stable` and opens a pull request that changes **only**
   `Snapshot=` on top of stable as it is (the snapshot of the newest green
   testing build when it has the fix, already tested there; else the
   newest). None of the novelties of testing go to stable this way.
   Merging it publishes the next stable version, outside the two-week
   rhythm.

Neither pull request merges by itself. By the owner's standing OK, a
security pull request is merged as soon as its CI is green, unless
something blocks it (news or bugs that hold it back, or a fix that needs
real changes): then the owner decides.

Each advisory acted upon gets an issue labelled `security`, closed by
itself once neither branch is affected. Medium and low advisories wait for
the weekly update.

**A security update and a problem at the same time: you decide.** If Arch
news or bugs hold back the snapshot that has the fix (Critical or High
alike), no pull request is opened: the run comments on the `security`
issue what holds it back and how to ship anyway. Either wait (the next
check opens the pull request once nothing holds it back: news read, bug
closed in Arch), or
ship it now: Actions → Update Arch snapshot → Run workflow with that date
and `accept_problems` on. The bugs shipped that way get an issue labelled
`accepted-bug`; every later Update Arch snapshot checks whether a snapshot
has the fix (the bug is closed in Arch before that day): it closes the
issue once testing is on such a snapshot (merged, not only proposed), and
comments on it otherwise.

**Accepted bugs and stable.** While an `accepted-bug` issue is open, the
pull request of Create new stable lists those bugs, so the OK to merge it
is given knowing them.

**Notifications.** The issues are opened by the workflows' own token, so
they notify the owner of the repository (who is assigned to them): only
when something holds a snapshot back, when a security update has its pull
requests or needs your decision, or when an accepted bug is still not
fixed. The pull requests are opened with
`XEEONOS_BOT_TOKEN` (pull requests opened with the workflow's own token
would not start the CI).

**By hand.** Actions → Update Arch snapshot → Run workflow (a date, or
empty for the newest); Actions → Create new stable → Run workflow on
`testing` (`head`, `green` or `settled`).
Arch supports only whole upgrades: XeeonOS always moves the whole
snapshot, never single packages.

The Security check after a testing build (`workflow_run`) runs from the
default branch (`stable`), so the workflows change on both branches. A push to stable that changes only
`.github/`, `docs/` or `tools/ci/` publishes nothing (`stable.yml`).

## Signing key

The current key is **XeeonOS updates**, fingerprint
`58AE 3043 5152 8B13 481B  1317 A7AC BBA9 8DC0 A7D8` (ed25519), committed in
`mkosi.conf.d/xctl/mkosi.extra/usr/lib/xeeonos/update-keyring.gpg`.

### One-time setup (done)

Updates are only published once the signing key exists. On your own computer:

```sh
gpg --quick-gen-key "XeeonOS updates" ed25519 sign never   # no passphrase
gpg --armor --export-secret-keys "XeeonOS updates"          # -> repository secret
gpg --export "XeeonOS updates" > update-keyring.gpg        # -> public key
```

1. Save the armored secret key as the repository secret `XEEONOS_SIGNING_KEY`
   (Settings → Secrets and variables → Actions).
2. Commit the public key as
   `mkosi.conf.d/xctl/mkosi.extra/usr/lib/xeeonos/update-keyring.gpg`.
3. After the first publish, make the `xeeonos` package public (GitHub →
   Packages → xeeonos → Package settings → Change visibility).

Images built before step 2 carry no key and can only be updated with
`xctl update --keyring <file>`.

## Tests

CI builds every change twice (version N and N+1), boots N, updates it to N+1
over HTTP with a throwaway key, and boots again to check that N+1 runs from
the other slot (`tools/ci/update.sh`). Against a source holding only the
signed manifest (no images), `--check` must report the new version before the
update, and once updated both `--check` and `xctl update` must say "up to
date": had they tried to download anything, they would have failed. Rollback tests follow (see [rollback.md](rollback.md)).
