# Local Dataset Steward

A local SvelteKit app for datasets under `DATASET_ROOT`. It discovers
immediate `ds-*` directories, shows metadata status, and opens each dataset's
README by default. Directories without a descriptor remain visible. The dashboard
supports search and metadata-status filters. Its Branch and Git status columns
show the current branch, saved metadata/generated README changes, locally known
unpushed commits and missing upstream tracking. These read-only checks never
fetch source history or scan research files. Unavailable Git state does not hide
the dataset or change its metadata status. Refresh reloads both statuses.

## GitHub datasets

In the sidebar's **GitHub** section, choose **Add account** and enter an account
or organisation. Added owners appear beneath that section; select one to see its
`ds-*` repositories in the same dense table layout as local datasets, including
supplied Task/Project/Stage/Creators metadata and remote visibility/availability.
Open a dataset name for its read-only preview and explicit clone action.

The account page opens immediately with **Loading datasets…** while GitHub is
queried. You can switch accounts during loading. A failed request shows its
failure and **Retry loading datasets**, without removing the saved account.
JavaScript is required for the streamed dataset table; README and metadata
preview URLs remain readable without it.

Accounts are bookmarks, not additional logins. Only their names are remembered in
this browser's local storage, for this app origin, across reloads and app
restarts. Other browsers/profiles or a different app origin have their own list.
Use an owner's **Remove from sidebar** action to forget it; removal never deletes
or changes GitHub repositories or local clones. Storage errors are shown rather
than pretending an account was saved.

Steward uses the existing local `gh` login, including private repositories that
login can access. Pages include other repository names: use **Next** when
available, even if the current page has no dataset candidates. Authentication,
SSO or permission failures require fixing the local login; Steward does not
change permissions or visibility.

Remote previews read only root `datapackage.json` and `README.md` from **main**,
at one identified commit. Missing main is reported without substituting another
default branch or release. Supplied metadata, shared metadata-check results,
visibility and archived status remain distinct. Browsing does not download
resources, buckets, images or linked sources, and never modifies local datasets.
Private metadata stays in the local app; browsing does not submit it to the portal.

**Available locally** matches verified GitHub origin destinations, not folder or
metadata names. **Open local** opens an existing copy; multiple copies are shown
separately. Unresolved local identity is labelled rather than assumed absent.

To bring a remote-only dataset into the workspace, open its preview, review the
repository, visibility, main snapshot and absolute destination, then select
**Clone locally**. No extra confirmation checkbox is required. This downloads
tracked repository files, not just metadata. It creates a new immediate child of
`DATASET_ROOT`, preserving the
repository name without normalization. Existing paths, including empty folders
and links, are never overwritten or adopted. Names must satisfy the same local
lowercase `ds-*` naming rules as new datasets.

The clone is shallow and main-only: it downloads the confirmed commit's tree, not
historical file versions. Checkout permits at most 10,000 tree entries, 10 path
segments, 1,024 UTF-8 bytes per path, 16 MiB per file and 64 MiB of tracked file
contents; Git/gh commands have a 120-second timeout and bounded output.
Symbolic links, unsafe paths and checkout filters (including LFS filters) are
refused. Submodule contents and external LFS objects are not downloaded. Hooks
and dataset scripts do not run, and dependencies are not installed.

Successful checkout opens the normal local README view. Editing, Save, Publish
and portal submission remain separate actions. If main, repository identity or
visibility changes before checkout, refresh and review again. Failed
checkouts retain their new folder for inspection; retry refuses that destination
rather than deleting or overwriting it. Inspect partial output outside Steward.
No remote commit, push, PR or release is created by cloning.

## New dataset

Choose **New dataset** on the dashboard and enter the exact folder name, such as
`ds-my-dataset`. Names use lowercase letters, numbers and single hyphens, start
with `ds-`, and are at most 100 characters. Creation refuses existing paths,
including empty directories and links. Success opens Metadata for the new folder
under `DATASET_ROOT`.

Steward automatically caches the fixed `budaya-lab/tpl-dataset` revision
`4f501bf934322edf16593fb85732d5e368432a2c` at
`~/.cache/penjaga/tpl-dataset`. First use needs Git and network access; later
creations reuse the snapshot without fetching. No additional environment variable
or template checkout is needed. The cache must remain outside `DATASET_ROOT`.
Existing unmarked/linked caches are refused, not adopted or reset.

The new folder keeps template tooling, workflows, documentation and ignore rules,
but omits example data and inherited changelog/release history. Metadata starts
with the entered name, version `0.0.0`, blank Title/Description, and empty
Keywords/Resources. No dates, contributors, sources or licences are inferred.
The release manifest is empty; do not run `init:dataset` again. A fresh local Git
repository starts on `main`, without commits, tags or remotes. Template scripts
never run and dependencies are not installed. The reviewed template README stays
until a valid Save replaces it with the generated README.

Local creation publishes nothing on GitHub. **Publish to GitHub** is a separate,
explicit action described below; it handles first publication and PR branches.
If creation fails
after making the new folder, its files remain for local inspection; retry will
not overwrite them. Template copy limits are 200 regular UTF-8 files, 1 MiB per
file, 8 MiB total and 10 path segments; links and submodules are refused.

## Views

All dataset views share one content width, section heading, description and
spacing. Read-only previews scroll within their content area; Metadata keeps its
form navigation and explicit Save/push actions. Portal review uses the same
section layout rather than a separate card treatment.

- **README** renders Markdown as escaped text and allowlisted elements. Embedded
  HTML and images are disabled. Only credential-free HTTPS links are clickable.
  Task/project/stage/version Shields badges render as local app badges, without fetching
  their images. Other images remain text-only.
  Exact matches to reviewed template README fingerprints are labelled; this does
  not prove dataset origin or quality. Opening the README tab requests fresh
  server data without a full-page reload, so saved changes appear immediately.
  Optional root `buckets.csv` appears as a local horizontal chart with a values
  table, using its supplied headers. The view shows at most 100 buckets in file
  order and flags invalid files. No chart assets or README changes are written.
- **Metadata** provides local form controls for Overview, Keywords, Resources,
  Sources, Licenses and Contributors, plus shared metadata checks. Edits update
  one in-memory object. They appear in the read-only `datapackage.json` preview
  after Metadata is opened and survive switching between the views. **Save
  changes** writes the draft to the dataset's existing descriptor and generates
  its README when metadata checks pass. Reset remains
  disabled; direct JSON editing is not implemented.
- **datapackage.json** displays the saved JSON as escaped, syntax-highlighted text unless Metadata
  has been opened in the current page session, in which case it previews the
  synchronized draft. Normal JSON serialization may change whitespace, escapes
  and number notation. Editing requires strict object JSON with unique keys and is
  bounded to 5 MiB, 128 levels and 100,000 values. Malformed documents and unsafe
  numbers remain viewable but cannot be edited.

Checks use the shared validator and re-run locally 500 ms after edits. They do not
read resource contents. Metadata policy remains authoritative; the form does not
repair or infer values. Unknown properties and metadata on surviving rows are
preserved. A failed or pending edit stays visible and is not silently represented
as saved data.

Overview requires Name, Title and Description. Version and Created are optional;
Created preserves its supplied timestamp until changed, then uses local midnight
for the selected date. Keywords provides Tasks, Projects, Stage and optional
extra tags. Sources accept a safe relative path or a fully qualified HTTP(S) URL;
URLs are never fetched. Licenses allow custom names with common SPDX suggestions.
Contributors map Name to Data Package `title` and support optional Roles.

Resources allow local row edits and safe root-path suggestions. Below the added
rows, **Available resources** shows read-only candidate rows for
unlisted root files/folders. New discoveries preview Name, Path and Format with
a blank Title. Removed rows remain available in the current page session, even
for nested or excluded paths that were explicitly listed. Re-adding one restores
its latest fields, supplied count and other metadata. Retaining removed rows
requires no filesystem reads. Reload discards this removal history. **Add** puts a candidate in
the editable resource list and JSON draft, then focuses Title. Each available
entry appears in Metadata's Issues count and list as a nonblocking unlisted-resource
issue. Add clears that listing issue; removing a row adds it back. These issues
do not block Save or Publish to GitHub. Shared metadata checks and existing
publication gates are unchanged. Candidates stay outside the JSON draft and are
not counted until added. Both Add controls respect the 200-active-row form limit.
The list updates as paths or rows change. A listed folder covers its contents;
listing individual nested files does not cover their parent folder. This reuses
the bounded root listing without reading file contents or changing shared checks
or Save. Existing hidden/template/link exclusions still apply. Package scaffolding
(`AGENTS.md`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`,
`release-please-config.json` and `tsconfig.json`) and the default `docs/` folder
are excluded; `scripts/` remains available for description. Reload to see
filesystem changes. Listing/form errors suppress new discoveries, but supported
removed rows remain available from memory; the existing message explains errors.
Choosing a path also fills and synchronizes its generated Name and Format, while preserving manual
overrides. The path extension selects the live counter, even when Format is
overridden. Unsupported formats are marked “Not countable”; read and safety
failures are not reported as zero. Live counts never enter the metadata draft.

The word “count” refers to different values:

- **Live Resource counter:** CSV/TSV data rows (header excluded), top-level JSON
  array items, nonblank JSONL records, or visible regular files recursively inside
  a selected directory. Directory counts do not inspect or count rows inside those
  files; dot-prefixed files and directories are omitted.
- **`datapackage.json` `resources[].count`:** a supplied, non-negative safe
  integer for the resource's item count. Steward does not infer or update it from
  live counts.
- **`buckets.csv` numeric values:** metrics associated with bucket labels, not
  resource item counts or directory file totals. Values may be non-negative
  integers or decimals.

## Save

Save sends the current JSON draft to one same-origin endpoint. The server repeats
strict JSON admission and shared metadata checks, then writes the exact text using
a same-directory temporary file and atomic rename. Metadata policy issues do not
block saving incomplete work; malformed or unsafe JSON does. Unrepresentable form
inputs block Save. Failed requests retain the draft; edits made during a save
remain unsaved until the next Save.

This first version assumes one user and no external file changes. There is no
revision/conflict detection: Save overwrites the descriptor currently on disk.
Basic file permissions and ownership are retained, but ACLs and extended
attributes are not preserved. After the descriptor is saved, passing metadata
checks trigger `README.md` generation. The README includes supplied metadata,
existing descriptor resource counts and optional `buckets.csv` (item labels
followed by non-negative numeric values, at most 1 MB). Both supplied column
headers appear in the generated table. Resource `count` still requires a
non-negative safe integer. Save never scans resources, recalculates counts or
changes bucket files.
The generated layout is title, name/Created-date subtitle, badges (including
Version when supplied), then description paragraphs. Contributors and sources
use lists; only resources and buckets use tables. The subtitle shows the supplied
Created calendar date without timezone conversion; missing dates/versions are
omitted. The viewer hides Penjaga's generated header, its legacy header and the notes delimiter, not
arbitrary HTML, and renders tight lists without extra paragraph wrappers.

Text below `<!-- notes -->` is kept exactly. An unmarked handwritten README is
moved below that marker; only exact reviewed template bytes are discarded.
Missing READMEs are created privately (mode `0600`). Existing READMEs require a
regular, single-link UTF-8 file, and retain basic permissions and ownership.
Generation is bounded to 5 MiB; identical output is not rewritten. Metadata issues
skip generation. Unreadable/invalid buckets or README write failures leave the
README untouched and show a warning without undoing a successful metadata Save.
The two files are replaced separately, not as one transaction.

## Publish to GitHub

The Metadata footer shows the current branch and passive, metadata-only Git
status. **Check Git** refreshes local tracking information without scanning
research files or contacting GitHub. A clean metadata status does not disable
Publish: resource-only changes may still need publishing.

Choose **Publish to GitHub** to inspect repository-wide changes and the GitHub
destination. Nothing is committed or pushed until you confirm. The dialog shows
changed files and an editable `chore(dataset): update dataset files` message
(up to 200 characters, including multiline subject/body). Save stays local;
unsaved/unrepresentable metadata and shared metadata-check errors block Publish.
Unlisted-resource issues do not block it.

- **First publication:** for a Steward-created local dataset without a remote,
  enter the GitHub username or organization that will own the repository. Steward
  creates a **private** repository named after the dataset folder and pushes
  `main`. It does not pre-create an unnecessary feature branch. An existing repo
  with the chosen name is never silently adopted.
- **Existing GitHub repository:** Steward handles a feature branch and opens or
  updates its PR against the actual default branch. Starting on `main` or having
  no tracking branch does not require manual setup. After a PR is merged, later
  changes use a new app-managed branch. The dialog identifies public destinations;
  it never changes an existing repository's visibility or pushes its default branch.

Publication includes **all tracked modifications/deletions and nonignored new
files**, plus existing local commits. This includes resources, scripts, buckets,
handwritten READMEs and previously staged work. You decide what belongs in the
repository. Normal Git ignore rules apply: `.gitignore` does not remove tracked
files or content already present in history. No sensitivity classifier or
metadata-only publication allowlist is imposed. There is a 10,000-file limit.

Use Git with `check-attr --source` support and an existing `gh` login
with repository-creation/push/PR permissions. With a standard gh OAuth login,
pushing the template's `.github/workflows` files also needs the `workflow` scope.
Run `gh auth refresh -h github.com -s workflow` and complete authorization before
first publication. If a push was already rejected, use **Retry inspection** and
Publish after authorizing; the local commit and created private repository remain.
The dataset must own its `.git` directory; linked
Git directories/worktrees and detached HEAD are refused. Existing origin fetch
and push URLs must identify the same credential-free GitHub dataset repository.

The explicit operation may fetch the verified default branch to prepare the PR
branch. It never resets, stashes, rebases, force-pushes or performs conflict merges.
Safe fast-forwards are allowed; divergence or checkout conflicts stop with local
work retained. If branch setup brings in different metadata, reload Metadata and
review it before publishing. Hooks, commit signing and Git clean/smudge filters
are not executed; attributes are checked before status, checkout and staging.

Requests are same-origin and bounded. Save is disabled during confirmed
publication. A failed push retains the local commit; **Retry inspection** checks
the current branch/repository and reuses existing commits and PRs. A local Git
marker identifies a newly created private remote for bootstrap retries. Ambiguous
repository-creation failures may need inspection on GitHub before retrying; no
remote is deleted or adopted by name. Success provides the repository or PR link.
There is no automatic PR merge, release, dependency installation, script execution
or portal submission.

## Portal submission

The **Portal** tab previews catalogue content and prepares a catalogue-data PR
using a dedicated local clone of `budaya-lab/data-portal`. Opening the tab loads
a readiness checklist for Save → Push to GitHub → Review portal PR, then a unified
current-to-proposed JSON diff; **Refresh preview** reloads it. A saved/pushed
mismatch is an expected **needs push** state, not a generic failed action: it shows
the actual repository/branch/pushed commit, a GitHub-versus-saved diff and an
**Open Metadata to commit & push** link. No catalogue setup/write is attempted
until those metadata snapshots match. Real errors identify source verification,
portal setup, validation, proposal push or PR creation, with a next action. The
diff marks added/removed lines with +/− and background highlighting, shows
unchanged context and uses the same JSON syntax colours as the JSON view,
without line-number columns. Both previews support keyboard scrolling. Syntax
highlighting uses the existing JSON scanner and escaped text, not injected HTML;
it never validates, rewrites or truncates the content. Highlighting is limited
to 20,000 scanner tokens per preview (shared across diff lines); any remainder
stays visible as plain text. Object field order is ignored
at every level, both in the preview and when deciding whether a PR is needed.
Dataset resource order remains significant. Retained portal-only public bucket
summaries keep their existing catalogue slot (or the end if the list becomes
shorter). Resource fields align by unique name, not array index, so an insertion
or removal does not make an unchanged neighbour look edited. Real updates also
keep existing object field order in the written proposal. Order-only object
field differences keep catalogue bytes unchanged and cannot create a PR,
including through direct submission.
During submission the page
uses a busy cursor and the action reads **Submitting…**; both reset when the
request finishes or the tab is left.
No portal code or workflow changes are needed. Save remains local; it never
commits, pushes or submits metadata.

Only `DATASET_ROOT` is required:

```sh
DATASET_ROOT="/absolute/path/to/datasets" pnpm --filter @penjaga/steward dev
```

Steward uses `~/.cache/penjaga/data-portal` as its dedicated portal clone.
Optionally set `PORTAL_CLONE` to a different absolute path outside
`DATASET_ROOT` and developer checkouts. Empty or relative overrides are refused.
Existing unmarked directories are never adopted, including at the default path.

Use the existing local GitHub CLI login. The `gh` account must read source
metadata, push portal branches and create/edit portal PRs. Portal HTTPS Git calls
use `gh auth git-credential` as a per-command helper; Steward does not modify
saved Git/gh authentication settings or put tokens in arguments, remotes or app
forms. Your Git commit identity must be configured.
No login or permission change runs automatically. Steward installs the portal's
locked dependencies inside its dedicated clone; Git, `gh`, Node and pnpm must
already be installed.

1. Save the dataset metadata, then use **Publish to GitHub** in Metadata (or Git
   manually). First publication pushes main; later publication prepares a source PR branch. The dataset must be its own Git repository with a credential-free
   GitHub origin (`https://github.com/ACCOUNT/REPO.git` or
   `git@github.com:ACCOUNT/REPO.git`). Unsaved edits block the action; saved metadata
   must match the pushed branch snapshot. No manual SHA entry is needed.
2. Open **Portal**. On first use, Steward clones portal main into
   the new directory and marks it as app-managed. Existing unmarked directories,
   symlinked paths and unexpected remotes are refused. In a verified app-managed
   clone, unfinished tracked/staged/untracked edits are saved in a named local
   recovery stash before retrying from main; nothing is reset or discarded.
   Preview fast-forwards local main and automatically prepares its dependencies
   with `pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile`.
   Dependency/project install scripts and pnpm hooks are disabled. This does not
   apply catalogue edits or create a PR. Committed proposal branches are retained.
3. Wait for setup to finish. Steward repeats the frozen install on preview and
   before a changed submission, so refreshed portal dependencies stay aligned.
   Installation failures stop before catalogue writes; use **Refresh preview**
   to retry after fixing network/tooling issues. Unexpected install edits stop
   that attempt and are preserved in a recovery stash on the next retry. No
   global tools are installed. Portal package commands do not inherit Steward's
   `NODE_ENV`: installs include development tools, and the portal chooses its
   normal test/build modes.
4. Review the current/proposed entries and confirm their **public disclosure**.
   Metadata for private repositories, restricted listings and PR branches are public.
   Select **Create / update portal PR**. Steward writes only `datasets.json` on a
   per-dataset branch, runs the existing portal checks, pushes and creates/updates
   its PR. Open the returned link for review; nothing auto-merges.

Existing identity, publication, dates, confirmed parents and portal-only fields
survive. Matching uses the pushed Data Package `name` as the exact portal `slug`,
not the GitHub repository name or `sources[]` provenance links. Duplicate slugs
stop the action. Source titles/descriptions/keywords/licences/sources/resource
listings, version and supplied counts replace their catalogue counterparts;
omitted optional source-owned values are removed, not retained as stale metadata.
The current repository landing page is included. Source links require
credential-free HTTPS without query strings or fragments. Unsupported or unsafe
mappings stop the proposal instead of silently keeping old metadata. Counts are
not calculated and parents are not inferred. Restricted listings never become
data links. Source metadata checks must pass, even though local Save allows
incomplete work.

Portal resources follow the dataset's `resources` array and order, with one
explicit exception: a validated root `buckets.csv` from the latest suitable
SemVer release reachable from `main` is included even when the dataset does not
declare it. A declared `buckets` resource must use `path: buckets.csv` and
`format: csv`; it is never duplicated. The summary is copied to
`public/data/buckets/<namespace>/<slug>.csv` and referenced as
`buckets/<namespace>/<slug>.csv`. The preview shows its release and up to 100
rows; the full CSV is included in the PR. Labels and counts are public, including
for restricted datasets, so review them before confirming. Existing mapped
summary files may be refreshed from a newer suitable release. Other
portal-only resources are removed. Ordinary resource files are never copied,
refreshed or deleted. Restricted paths remain metadata-only, with the portal's
directory-path syntax. Public resources retain only existing reviewed release
URLs; new or changed public download mappings are blocked rather than guessed.
Portal format/path rules still apply. The current portal also requires the
second CSV header to be `count`, with non-negative safe-integer counts written
using decimal digits only. Incompatible summaries stop the preview before any
proposal edits. Flexible headers and numeric values remain supported locally.

The confirmation is tied to the previewed source and portal base. Changed inputs
require another preview. Validation or write failures leave recoverable edits in
the managed clone. **Refresh preview** automatically saves unfinished tracked,
staged and untracked work in a local Git recovery stash and starts from portal
main. The preview notes show the recovery stash ID; use `git stash list` in the
clone to find saved attempts later. Stashes are never automatically applied,
dropped or pushed. Ignored dependency/build caches stay in place. If Git cannot
preserve the work, Steward stops without resetting or deleting it. Developer
checkouts and dataset repositories are never stashed. Push/PR failures retain the
proposal commit/branch for retry. Never edit proposal branches as general working
branches. Conflicting changes from another PR may require manual resolution.
Some existing portal tests pin historical wording/keywords/counts; an intended
source update can fail those checks. Steward reports the failure and does not
rewrite or bypass portal tests. Run `pnpm validate` in the clone to inspect details.

Submission never clones/fetches source histories, reads ordinary resource bytes
or file patches, executes dataset scripts, changes source Git state, or updates
source metadata/README files. It reads the fixed descriptor and bounded Git
metadata, plus only the root `buckets.csv` blob from a verified release. Release
verification uses metadata-only GraphQL selections for comparison status and
commit/tree IDs, not REST commit/compare responses containing file patches.
Credentials stay server-side. Continue to run this single-user tool on loopback only. Portal code remains unchanged; superseded portal PR #49 is not used.

## Run locally

Use Node.js 24+ and pnpm 12.x. Install from the `penjaga/` workspace root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
DATASET_ROOT="/absolute/path/to/datasets" pnpm --filter @penjaga/steward dev
```

`DATASET_ROOT` must name the parent directory, not a dataset. To open the
three included demo datasets from the repository root, run:

```sh
DATASET_ROOT="$PWD/datasets" pnpm --filter @penjaga/steward dev
```

The demos show valid countable CSV/JSON/JSONL resources plus an uncounted PDF,
metadata issues and an unavailable descriptor. See [`datasets/README.md`](../../datasets/README.md)
for details. The development server binds to loopback. For a built server:

```sh
pnpm --filter @penjaga/steward build
DATASET_ROOT="/absolute/path/to/datasets" pnpm --filter @penjaga/steward start
```

The start wrapper binds to `127.0.0.1` and uses port 3000 unless `PORT` is set.
Do not expose or reverse-proxy this local tool onto a network.

README, descriptor and bucket reads are limited to discovered datasets and the
fixed filenames `README.md`, `datapackage.json` and `buckets.csv`. They are bounded
to 5 MiB (1 MB for buckets) and require regular, single-link UTF-8 files. The
separate resource counter reads only safe selected paths and has byte, traversal,
depth and time limits. Directory
counts omit dot-prefixed files and directories. These checks
reduce risk but do not sandbox hostile concurrent filesystem changes. Only an
explicit Save writes the descriptor and, when checks pass, its generated README.

## Checks

From the workspace root:

```sh
pnpm lint
pnpm --filter @penjaga/steward check
pnpm --filter @penjaga/steward test
```

Tests use temporary fixtures and exercise dev/build HTTP behavior. A Vite bundle
and VM probe checks that browser draft code has no Node built-ins; it is not an
interactive browser test. CI runs the app check and tests, but not ESLint.

The full dependency audit reports one owner-deferred moderate `minimatch`
advisory in the lint dependency graph
([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)). No
override or advisory ignore is configured. Recheck it during dependency updates
and before release; this is not release clearance.
