import { createHash } from 'node:crypto';
import { parseBuckets } from '@penjaga/validator';
import type { Command } from './portal-checkout.ts';
import { PortalError } from './portal-checkout.ts';

const MAX_RELEASE_PAGES = 10;
const semver = /^(?:v)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const releaseQuery = `query($owner: String!, $name: String!, $tag: String!) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $tag) {
      compare(headRef: "refs/heads/main") {
        status
        baseTarget { oid ... on Commit { tree { oid } } }
      }
    }
  }
}`;

type Release = { tag_name: string; draft: boolean; prerelease: boolean };
type Commit = { sha: string; tree: { sha: string } };
type BucketTreeEntry = { path: string; type: string; mode: string };
export type ReleasedBucketFile = {
  bytes: Buffer;
  ref: string;
  digest: string;
  labelColumn: string;
  valueColumn: string;
  total: number;
  rows: { label: string; value: number }[];
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(text: string, message: string): unknown {
  try { return JSON.parse(text); } catch (cause) { throw new PortalError(message, { cause }); }
}

function compareVersions(left: string, right: string): number {
  const a = left.replace(/^v/, '').split('.').map(BigInt) as [bigint, bigint, bigint];
  const b = right.replace(/^v/, '').split('.').map(BigInt) as [bigint, bigint, bigint];
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] > b[index] ? -1 : 1;
  }
  return 0;
}

async function api(run: Command, repository: string, endpoint: string, message: string): Promise<unknown> {
  return parseJson(await run('gh', ['api', `repos/${repository}${endpoint}`]), message);
}

async function releases(run: Command, repository: string): Promise<Release[]> {
  const found: Release[] = [];
  for (let page = 1; page <= MAX_RELEASE_PAGES; page++) {
    const value = await api(run, repository, `/releases?per_page=100&page=${page}`, 'GitHub returned invalid release metadata.');
    if (!Array.isArray(value) || value.some((item) => !record(item)
      || typeof item.tag_name !== 'string' || item.tag_name.length > 128 || typeof item.draft !== 'boolean' || typeof item.prerelease !== 'boolean')) {
      throw new PortalError('GitHub returned invalid release metadata.');
    }
    found.push(...value as Release[]);
    if (value.length < 100) return found;
  }
  throw new PortalError('The source has too many releases to select a safe bucket summary.');
}

async function selectedRelease(run: Command, repository: string): Promise<{ tag: string; commit: Commit } | undefined> {
  const candidates = (await releases(run, repository))
    .filter((release) => !release.draft && !release.prerelease && semver.test(release.tag_name))
    .sort((a, b) => compareVersions(a.tag_name, b.tag_name));
  const [owner, name] = repository.split('/');
  for (const release of candidates) {
    const message = 'Could not verify the source release and its reachability from main.';
    const response = parseJson(await run('gh', ['api', 'graphql', '--hostname', 'github.com',
      '-f', `query=${releaseQuery}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `tag=refs/tags/${release.tag_name}`]), message);
    if (!record(response) || response.errors !== undefined || !record(response.data) || !record(response.data.repository)
      || !record(response.data.repository.ref) || !record(response.data.repository.ref.compare)) throw new PortalError(message);
    const compare = response.data.repository.ref.compare;
    if (!['AHEAD', 'IDENTICAL', 'BEHIND', 'DIVERGED'].includes(String(compare.status))) throw new PortalError(message);
    const target = compare.baseTarget;
    if (!record(target) || typeof target.oid !== 'string' || !/^[a-f0-9]{40}$/.test(target.oid)
      || !record(target.tree) || typeof target.tree.oid !== 'string' || !/^[a-f0-9]{40}$/.test(target.tree.oid)) throw new PortalError(message);
    if (compare.status === 'AHEAD' || compare.status === 'IDENTICAL') {
      return { tag: release.tag_name, commit: { sha: target.oid, tree: { sha: target.tree.oid } } };
    }
  }
  return undefined;
}

function decodeContent(value: unknown): { bytes: Buffer; labelColumn: string; valueColumn: string; total: number; rows: { label: string; value: number }[] } {
  if (!record(value) || value.encoding !== 'base64' || typeof value.content !== 'string') {
    throw new PortalError('The advertised public bucket summary is unavailable at the selected release.');
  }
  const encoded = value.content.replace(/\s/g, '');
  if (encoded.length > 1_400_004 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new PortalError('The advertised public bucket summary is invalid or exceeds the 1 MB limit.');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded || bytes.byteLength > 1_000_000) {
    throw new PortalError('The advertised public bucket summary is invalid or exceeds the 1 MB limit.');
  }
  if (bytes.toString('utf8').startsWith('version https://git-lfs.github.com/spec/v1')) {
    throw new PortalError('The advertised public bucket summary is not a regular CSV file.');
  }
  let buckets;
  try { buckets = parseBuckets(bytes); } catch (cause) {
    throw new PortalError('The advertised public bucket summary is not valid. Review its labels and counts before submitting.', { cause });
  }
  // Shared parsing admits the CSV; this narrower gate matches the portal's current count-only contract.
  // Check original cells too: numeric conversion would turn unsupported `1e2` or `1.0` into integers.
  const records = [...new TextDecoder().decode(bytes).matchAll(/(?:^|[\r\n])(?:"(?:[^"]|"")*"|[^",\r\n]*),("(?:[^"]|"")*"|[^",\r\n]*)(?=$|[\r\n])/g)];
  const counts = records.slice(1).map((match) => match[1].replace(/^"|"$/g, '').trim());
  if (buckets.valueColumn !== 'count' || counts.length !== buckets.rows.length || counts.some((count) => !/^\d+$/.test(count))) {
    throw new PortalError('The portal currently requires a count column containing decimal digits only. Flexible numeric headers and values remain supported locally, but cannot be submitted to the portal.');
  }
  return {
    bytes,
    labelColumn: buckets.labelColumn,
    valueColumn: buckets.valueColumn,
    total: buckets.rows.length,
    rows: buckets.rows.slice(0, 100).map((row) => ({ label: String(row[buckets.labelColumn]), value: Number(row[buckets.valueColumn]) })),
  };
}

export async function readReleasedBucketFile(repository: string, run: Command): Promise<ReleasedBucketFile | undefined> {
  const selected = await selectedRelease(run, repository);
  if (!selected) return undefined;
  const tree = await api(run, repository, `/git/trees/${selected.commit.tree.sha}`, 'Could not verify source release files.');
  if (!record(tree) || tree.truncated !== false || !Array.isArray(tree.tree)) {
    throw new PortalError('Could not verify source release files.');
  }
  const entries = tree.tree.filter((entry: unknown): entry is BucketTreeEntry => record(entry)
    && typeof entry.path === 'string' && typeof entry.type === 'string' && typeof entry.mode === 'string' && entry.path === 'buckets.csv');
  if (entries.length > 1) throw new PortalError('The source release has an ambiguous public bucket summary.');
  if (!entries.length) return undefined;
  const entry = entries[0];
  if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode)) {
    throw new PortalError('The advertised public bucket summary is not a regular CSV file.');
  }
  const content = await api(run, repository, `/contents/buckets.csv?ref=${selected.commit.sha}`, 'The advertised public bucket summary is unavailable at the selected release.');
  const bucket = decodeContent(content);
  const sha = createHash('sha256').update(bucket.bytes).digest('hex');
  return { ...bucket, ref: selected.tag, digest: sha };
}
