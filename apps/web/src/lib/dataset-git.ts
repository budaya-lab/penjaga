export const DEFAULT_COMMIT_MESSAGE = 'chore(dataset): update dataset files';
export type DatasetBranch = { status: 'ready'; branch: string; changes: string[]; ahead: number | null } | { status: 'unavailable'; message: string };

export function readDatasetBranch(value: unknown): DatasetBranch {
  if (value !== null && typeof value === 'object' && 'status' in value) {
    if (value.status === 'unavailable' && 'message' in value && typeof value.message === 'string') return value as DatasetBranch;
    if (value.status === 'ready' && 'branch' in value && typeof value.branch === 'string' && 'changes' in value && Array.isArray(value.changes)
      && value.changes.every((path) => path === 'datapackage.json' || path === 'README.md') && 'ahead' in value
      && (value.ahead === null || (Number.isSafeInteger(value.ahead) && Number(value.ahead) >= 0))) return value as DatasetBranch;
  }
  throw new Error('Could not read dataset Git status. Refresh its status before committing.');
}

export function datasetGitStatus(state: DatasetBranch): string {
  if (state.status === 'unavailable') return 'Unavailable';
  const files = state.changes.length;
  const parts = [files ? `${files} changed file${files === 1 ? '' : 's'}` : 'No file changes'];
  if (state.ahead === null) parts.push('no upstream');
  else if (state.ahead > 0) parts.push(`${state.ahead} unpushed commit${state.ahead === 1 ? '' : 's'}`);
  return parts.join('; ');
}

export function hasDatasetChanges(state: DatasetBranch | undefined): boolean {
  return state?.status === 'ready' && (state.changes.length > 0 || state.ahead === null || state.ahead > 0);
}
export type DatasetPublishPreview = {
  kind: 'create' | 'pr'; repository: string; owner: string; private: boolean;
  sourceBranch: string; branch: string; changes: string[];
};
export type DatasetPublishInput = { text: string; message: string; branch: string; targetBranch: string; destination: string; private: boolean; owner?: string };

export function readDatasetPublishPreview(value: unknown): DatasetPublishPreview {
  if (value && typeof value === 'object' && 'kind' in value && typeof value.kind === 'string' && ['create', 'pr'].includes(value.kind)
    && 'repository' in value && typeof value.repository === 'string' && /^[A-Za-z0-9-]+\/ds-[A-Za-z0-9._-]+$/.test(value.repository)
    && 'owner' in value && typeof value.owner === 'string' && 'private' in value && typeof value.private === 'boolean'
    && 'sourceBranch' in value && typeof value.sourceBranch === 'string' && 'branch' in value && typeof value.branch === 'string'
    && 'changes' in value && Array.isArray(value.changes) && value.changes.every((path) => typeof path === 'string')) return value as DatasetPublishPreview;
  throw new Error('Could not inspect publication. Retry Publish to GitHub.');
}

export type DatasetCommitResult = { status: 'pushed' | 'pr' | 'unchanged'; branch: string; commit: string; message: string; url?: string };
export type DatasetCommitReply = DatasetCommitResult | { status: 'error'; message: string };

export async function requestDatasetCommit(endpoint: string, text: () => string, message: string, preview: DatasetPublishPreview, owner: string, send: typeof fetch = fetch): Promise<DatasetCommitReply> {
  const destination = preview.kind === 'create' ? `${owner}/${preview.repository.split('/')[1]}` : preview.repository;
  const response = await send(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    text: text(), message, branch: preview.sourceBranch, targetBranch: preview.branch, destination, private: preview.private,
    ...(preview.kind === 'create' ? { owner } : {}),
  }) });
  const value: unknown = await response.json();
  if (value !== null && typeof value === 'object' && 'message' in value && typeof value.message === 'string') {
    if (!response.ok || ('status' in value && value.status === 'error')) return { status: 'error', message: value.message };
    if ('url' in value && (typeof value.url !== 'string' || !/^https:\/\/github\.com\/[A-Za-z0-9-]+\/ds-[A-Za-z0-9._-]+(?:\/pull\/[1-9][0-9]*)?$/.test(value.url)))
      throw new Error('GitHub returned an unrecognized publication link.');
    if ('status' in value && typeof value.status === 'string' && ['pushed', 'pr', 'unchanged'].includes(value.status)
      && (value.status !== 'pr' || 'url' in value)
      && 'branch' in value && typeof value.branch === 'string' && 'commit' in value && typeof value.commit === 'string' && /^[a-f0-9]{40}$/.test(value.commit)) return value as DatasetCommitResult;
  }
  throw new Error('Commit/push response could not be confirmed. Refresh Git status before retrying.');
}
