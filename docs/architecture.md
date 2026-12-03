# Architecture

## Package boundaries

```text
Portable consumers ──> @penjaga/validator
                        metadata / policy / stages / bucket parser

Node tools ───────────> @penjaga/validator/repository
                        portable checks + bundled policy + filesystem checks

CLI ─────────────────> repository adapter
Steward checks ──────> portable metadata checks
Steward resource UI ─> separate bounded read-only counter
```

The validator owns shared rules and matched policy. Portable APIs perform no I/O
and accept untrusted values. The Node adapter loads the package's bundled policy
and checks referenced paths and optional root buckets. Neither entry point
modifies files, runs dataset code, counts resources or establishes publication
authority. API details and release procedures are in the
[validator reference](reference.md).

## Steward data flow

The SvelteKit app runs locally against an explicit `DATASET_ROOT` parent. Server
loads discover immediate `ds-*` directories. The dashboard returns folder names,
metadata status, allowlisted summary values and read-only metadata Git state,
not descriptor text or private resource paths. Git state reuses the detail
view's safe branch inspector: current branch, changes to `datapackage.json` and
marked generated `README.md`, and ahead counts from local tracking refs. It does
not fetch, refresh the index or scan research files. Git-unavailable rows retain
their independent metadata status.
Dataset detail defaults to README; Metadata and `datapackage.json` are separate
views. README, Metadata, JSON and Portal share a semantic section/header layout
and one content width; navigation still preserves the dataset-scoped draft.
JSON and diff previews share escaped syntax tokens from the installed
`jsonc-parser` scanner. Raw lexemes preserve whitespace, escapes and numeric
spelling, including malformed read-only input. A 20,000-token highlighting
budget keeps the complete remainder as plain text. No HTML injection or
additional dependency is used; diffs retain change markers/backgrounds without
line-number columns.
The reader accepts only discovered datasets and the fixed filenames
`README.md`, `datapackage.json` and optional `buckets.csv`. The README view parses
buckets with the shared parser and shows a local shadcn-svelte/LayerChart bar
chart and values table, capped at 100 rows in file order. Missing buckets are
omitted; invalid files show a warning without blocking the README. No chart
assets are written or added to generated READMEs.

README Markdown is parsed on the server into an allowlisted tree. Svelte renders
escaped text and elements; raw HTML and images are disabled, and only credential-
free HTTPS links are clickable. Recognized task/project/stage/version Shields image tokens
become escaped local Badge components; no image URL is sent to the client or
fetched. Other image tokens remain alt text. Reviewed template fingerprints identify exact
README matches only; they do not establish provenance.

Metadata checks use the portable validator and matched policy. They do not read
resource files or infer, migrate or normalize metadata. The Metadata form edits
one page-scoped working object; the JSON preview and checks use its
`JSON.stringify` output. Unknown properties and metadata on surviving rows are
preserved. Strict admission rejects malformed or duplicate-key JSON and unsafe
number conversions. Formatting and equivalent number notation may normalize.

After Metadata has opened, shallow Metadata/JSON navigation retains the form,
draft and loaded revision. README tab navigation uses `goto` with `refreshAll`
to re-run server loads even when returning from a shallow URL to the underlying
README route. It keeps the dataset-scoped draft and does not reload the document. Failed or pending inputs remain visible and do not
silently replace the last representable JSON. A direct JSON visit shows saved
text until Metadata is opened. Reset remains disabled. Direct JSON editing and
first-time GitHub repository creation are not implemented.

### GitHub dataset browsing

The sidebar's **GitHub** section holds browser-local owner bookmarks. Explicit
Add/remove operations persist only validated account/organisation names in local
storage; they neither change authentication nor touch source repositories.
Storage is read only after browser mount, never during server rendering, and
read/write failures remain visible without silently discarding saved entries.
The list is scoped to browser profile and app origin, with no server file or
additional settings service.

Selecting an owner opens `/github?owner=...`, a separate, explicit network-backed
dashboard using the same table density and supplied metadata columns as local
discovery. Owner-scoped pages use the existing server-side GitHub CLI login,
including accessible private repositories, and filter `ds-*` candidates without
treating names as metadata. A page with no candidates may still have a next page.
Local discovery remains network-free. Remote responses are not publicly cached.

The owner page streams its listing separately from the initial shell, so slow
GitHub calls render an explicit pending state rather than blocking navigation.
The promise handles failures before rendering starts; settled errors display a
safe message and explicit retry, not an empty catalogue or a page-level loading
error. Replacing the awaited listing on account/page changes prevents a late
result from replacing the active account's table. This table needs JavaScript;
server-rendered README/metadata detail previews remain independent.

The browser service resolves **main explicitly** to a commit and reads only root
metadata and README at that snapshot. Strict JSON admission and compiled shared
checks remain separate from filesystem validation; README uses the existing
escaped allowlisted renderer, never remote images or HTML injection. There are
no remote bucket/resource reads. Missing main never falls back to another ref.
Existing local copies are matched by safe matching GitHub origins, not names;
passive matching does not fetch or modify those repositories.

Selecting **Clone locally** sends a same-origin, bounded form POST containing the
preview's repository ID, privacy and main SHA; there is no separate confirmation
checkbox or flag. The checkout service repeats provider/ref verification,
inspects the immutable recursive GitHub tree, and bounds entry count, paths,
depth and file bytes before allocating a new immediate dataset directory.
It initializes without templates/hooks and fetches only the confirmed commit
with depth one, excluding historical resource versions. It compares the
downloaded tree with the admitted tree, refuses checkout filters, verifies
identity/main again, then checks out local main tracking origin/main. Git hooks,
submodule recursion, LFS downloads and dataset scripts never run.

Existing destinations are never adopted or overwritten. A temporary local
`.git/penjaga-clone-pending` marker prevents interrupted checkouts being matched
as ready; it is removed only after successful HEAD/branch/origin verification.
Failures retain partial output and retries refuse collisions. Cloning does not
commit, push, create PRs or submit portal records. Later Publish keeps its
existing actual-default-branch PR behaviour, independent of the browser's fixed
main preview/checkout policy. See [GitHub usage](../apps/web/README.md#github-datasets)
for limits and user-facing failure handling.

### Local dataset creation

An explicit native form POST to `/datasets/new` creates one immediate `ds-*`
child under `DATASET_ROOT`, then redirects to Metadata. Names are validated
without normalization, and exclusive directory creation refuses collisions and
links. A 1 KiB request limit and same-origin checks precede template setup.

The app lazily prepares an owned bare Git cache at
`~/.cache/penjaga/tpl-dataset`, outside the dataset root, using one fixed upstream
and pinned commit. No new environment variable or template-selection mechanism
is introduced. A bounded regular-file marker identifies the cache and completed
fetch; unmarked or linked caches are never adopted/reset. Later creations read
the pinned tree without fetching. Git object reads avoid working-tree filters,
hooks and inherited template Git configuration. Template tree/file/depth limits
bound copying; no dataset scripts or dependency installers run.

Creation copies tooling/workflows/docs/ignore rules, replaces the descriptor with
the entered name and empty research fields, sets the explicitly approved new-repo
version `0.0.0`, clears the release manifest and omits example data/inherited
CHANGELOG. The exact reviewed template README remains eligible for replacement
by normal Save generation. A fresh, uncommitted local `main` repository and local
template-revision marker are created; no remote, tags or template history are
inherited. This marker records scaffolding, not data provenance. Operations
serialize in the app's single process. Failures before allocation create no
dataset; later failures retain the new folder and refuse overwrite on retry.
As with other local filesystem operations, this is not a sandbox against hostile
concurrent filesystem changes.

Creation remains separate from explicit first-time GitHub bootstrap and
repository-wide PR publication, described below.

### Metadata Save

Explicit Save posts the serialized document as UTF-8 `application/json` to
`/datasets/[name]/save`. The server bounds the body to 5 MiB, repeats strict
admission and shared metadata checks, then replaces only the discovered dataset's
existing regular descriptor using an exclusive same-directory temporary file,
file sync and atomic rename. Policy issues are reported but do not block saving
incomplete work. No resource contents are read. Success advances the browser's
saved baseline without replacing newer edits or row identities; failure retains
the draft. This single-user version assumes no external changes and has no
revision/conflict protocol. Basic mode and ownership survive; ACLs and extended
attributes do not.

After descriptor Save, passing metadata checks trigger an app-only README
renderer/writer. It uses the saved object, existing resource counts and optional
`buckets.csv` through the shared `parseBuckets` API. It never counts resources or
changes the descriptor/buckets. The same bounded reader admits this additional
fixed filename with a 1 MB limit. README generation preserves notes after
`<!-- notes -->`, keeps unmarked handwritten text and discards only exact
reviewed templates. Exact template recognition precedes notes extraction so
inline marker examples in template instructions are not mistaken for notes. It caps output at 5 MiB and atomically replaces changed
README bytes using the same writer as the descriptor. A README failure returns a
separate warning with metadata Save success. The writes are not a two-file
transaction. Generated READMEs start with title, name/Created-date subtitle,
badges and escaped description paragraphs. Contributors/sources use lists;
resources/buckets keep comparison tables. Version joins the badge row when
supplied. The viewer suppresses Penjaga's known bookkeeping markers (and the legacy generated header) and
honors Markdown's hidden tight-list paragraph tokens. Portable validation remains read-only. See
[Save usage](../apps/web/README.md#save).

## Explicit dataset Git operations

Passive `/datasets/[name]/git` status remains metadata-only and uses local
tracking refs without network fetches, index writes or research scans. Clean
metadata does not disable Publish, because resources may have changed. Explicit
`GET /datasets/[name]/commit/preview` checks the complete file scope and GitHub
identity, then returns the destination, privacy and proposed branch for the
confirmation dialog. Only the same-origin confirmed POST commits/pushes. It
rechecks saved metadata, shared checks, source/target branch, destination and
visibility. Save and unlisted-resource issues remain independent.

Publication uses normal Git scope: all tracked changes/deletions, nonignored
new files and existing local commits. Previously staged work and handwritten
READMEs are included intentionally. There is no content classification. The
source must own its `.git` directory; detached HEAD, linked Git directories and
worktrees are refused. Matching credential-free GitHub fetch/push origins and
provider repository IDs establish identity. A 10,000-file limit bounds inspection.
Executable filters are checked before full status/staging, and against both the
working attributes and target tree before checkout. Hooks and commit signing are
disabled. Git must support `check-attr --source`.

With no remote, only a Steward-created local dataset may bootstrap a new private
repository under the chosen owner. The GitHub create API enforces name collision
refusal; no existing name is silently adopted. A bounded local `.git/penjaga-publish`
marker records the returned repository ID before origin setup. Verified empty
private remotes with this marker can retry the initial main push. Once the remote
has its main history, future publications take the existing-repository PR path,
regardless of local tracking configuration. First publication leaves local main
in place instead of creating a speculative feature branch.

Existing repositories always use a PR against the verified default branch.
Steward creates/reuses the work branch automatically; an app-created branch name
uses `feat/dataset-<default-sha-prefix>`. Existing feature branches remain usable.
A merged PR at the current HEAD triggers a new branch from the default tip,
including after squash merges. The explicit operation may fetch the verified
default branch and perform safe fast-forwards. It does not reset, stash, rebase,
force-push or merge conflicts; divergence and remote feature advancement stop
without overwriting work. Metadata is rechecked after branch preparation, and
GitHub ID/privacy/default branch are verified again before push. Existing PRs are
matched by repository, non-fork head and base, then reused after push; a new PR
is created only when needed. Retries preserve commits and already-created remotes
or PRs. Ambiguous create-response failures stop for inspection rather than adopt
an unverified existing repository. Operations serialize per dataset. Success
returns a verified GitHub repository/PR URL; no PR merge, release or portal
submission occurs automatically.

## Portal proposals

The web app manages a dedicated, marked clone of `budaya-lab/data-portal` at
`~/.cache/penjaga/data-portal` by default, outside the dataset root. An optional
absolute `PORTAL_CLONE` overrides that location. Empty/relative overrides and
existing unmarked directories are refused; it does not adopt developer checkouts.
Opening the dataset's Portal tab (or refreshing its preview) fetches and
fast-forwards local portal main, then prepares an entry comparison without
applying proposal edits. The source reader checks the current dataset branch's pushed
head through local `gh` authentication. It reads only a verified regular root
descriptor at that SHA and compares its parsed metadata with the saved file.
Git database metadata avoids file-diff endpoints; source histories and ordinary
resource bytes are never fetched. Release verification uses GraphQL
[Ref.compare](https://docs.github.com/en/graphql/reference/objects#ref) to request
only comparison status and base commit/tree IDs. It supports lightweight and
annotated tags without REST commit/compare file patches. The non-recursive root
tree and `buckets.csv` content use that verified commit. Only this allowlisted
blob is additionally fetched for public-summary inclusion. Unsaved edits block the UI action. A saved/pushed
mismatch returns a typed `needs-push` result before clone/dependency work, carrying
only the two descriptors and verified source identity/branch/SHA. The Portal tab
shows its readiness checklist, local-vs-GitHub diff and Metadata navigation rather
than treating this expected state as a generic error. Failures from external
commands identify their safe workflow stage without exposing command output.

The app-local adapter matches the pushed Data Package `name` to the exact
catalogue `slug`; repository names and provenance `sources[]` never select an
entry. Duplicate slugs stop the operation. It preserves catalogue identity,
publication, dates and confirmed lineage. New entries remain drafts. Supported
source-owned metadata replaces catalogue values, including sources, version and
supplied totals; absent optional values remove stale catalogue values. Source
links must be credential-free HTTPS without queries/fragments. Private resource paths stay
metadata-only; counts are supplied, not inferred. Resource membership and order
come from the pushed descriptor, with existing public bucket summaries retained
as an approved exception when not already listed. A valid root `buckets.csv`
from the latest suitable SemVer release reachable from main is also copied to
`public/data/buckets/<namespace>/<slug>.csv`, including for restricted sources.
Its preview shows the release and up to 100 rows; its labels and counts are
public. A portal-specific compatibility gate rejects summaries before preview
unless the numeric header is `count` and counts use decimal digits only. Shared
validation and local flexible-number support remain unchanged. Other portal-only listings are removed; a declared bucket resource must
refer to root `buckets.csv` in CSV format and is not duplicated. A summary file
can be refreshed only when the current catalogue record or matching record on
the existing proposal branch already owns that exact path. Ordinary resource bytes are never copied or deleted. Object field order
is not a semantic change. Both the preview and written proposal preserve
existing field order, matching resources by unique name rather than array index.
Resource metadata is replaced, not merged with stale portal values. Public
download updates keep reviewed release URLs for listed resources; new or changed
public mappings require separate review and are blocked here.

Explicit disclosure confirmation creates/updates a per-repository portal branch
and PR using local Git/gh credentials. HTTPS Git calls delegate to the existing
`gh` login via per-command credential-helper options, not persistent Git settings
or token-bearing arguments/remotes. Git failures name the allowlisted operation
without exposing arguments/output. The server rechecks the preview, runs the
unchanged portal's `pnpm validate`, rechecks source identity/visibility and portal
main, and stages only `datasets.json` plus a validated released bucket summary when present. Preview and changed submission prepare
dependencies on verified portal main with a frozen pnpm install, disabling
lifecycle scripts and pnpmfile hooks. Portal pnpm subprocesses omit the inherited
Steward `NODE_ENV`, so development/production server mode cannot alter portal
installs or its test/build modes. Setup rechecks repository cleanliness and
refuses linked dependency directories. Install failures stop before catalogue
writes and can be retried from the tab. Unexpected files or stale inputs stop the
operation. On the next retry, failed writes/validation and other unfinished
tracked/staged/untracked edits are preserved in a named local Git recovery stash
before switching to portal main. Recovery runs only after clone marker/path/remote
verification, and stops on failure; it never applies/drops/pushes stashes. Preview
notes expose the recovery ID. Ignored caches and committed proposal branches stay
in place. No automatic reset, global tool installation, PR merge or source Git write occurs. The app
serializes portal operations within its single local process. Portal application
code/workflows and the portable validator are unchanged. See
[portal setup](../apps/web/README.md#portal-submission).

## Filesystem boundaries

README and descriptor reads require discovered directory names and fixed
filenames. The reader uses bounded UTF-8 reads, no-follow opens, regular
single-link files and identity checks. These checks detect ordinary races but
are not a sandbox against hostile concurrent filesystem changes.

Resource path suggestions list safe root entries without reading their contents.
The Resources form compares these suggestions with its current row paths and
shows unlisted entries as read-only candidates below the added rows. It accepts
directory paths with or without a trailing slash and does not enumerate children.
New candidates have path-based Name/Format defaults and no inferred Title.
Removed rows remain in page memory, including explicitly listed nested/excluded
paths. Resource row identities retain their latest full metadata in MetadataDraft
so re-adding restores supplied counts and unexposed properties too. Retained rows
are absent from serialized JSON until Add; this history is not persisted across
reloads. Available entries generate app-only, nonblocking issues in the Metadata
Issues count/list. Resource edits update these alongside the rows, without new
filesystem reads. Only shared draft issues feed the publish gate; unlisted-resource
issues affect neither Save nor Publish to GitHub. Only Add returns a candidate to
the editable rows/JSON draft and enables live counting. Adding respects the
200-active-row limit. Listing/form errors suppress new discoveries, not known
removals.
A separate GET endpoint counts a selected resource on demand. It refuses unsafe
paths, links and special files, and returns totals/status only. CSV/TSV, JSON,
JSONL and directory counts have byte, entry, depth, concurrency and time limits.
Counts are display-only and never enter metadata or shared validation. See the
[Steward README](../apps/web/README.md) for local usage and checks.

## Build and verification

The app imports compiled public exports from the workspace validator. App
`dev`, `build` and `check` compile the validator first. The app's browser bundle
and VM probe check portable draft code; they are not interactive browser tests.
Tests use synthetic temporary datasets. Read-only routes leave files unchanged;
Save tests cover exact descriptor replacement, refused input, README generation,
note preservation, optional bucket handling and pre-rename failure cleanup.
CI runs validator checks/tests and Steward checks/tests. ESLint is available
locally with `pnpm lint` but is not a CI step.
