import type { ReadmeNode } from './readme.ts';

export interface GithubRepository {
  repository: string;
  id: number;
  name: string;
  private: boolean;
  archived: boolean;
}

export interface GithubDataset extends GithubRepository {
  sha: string | null;
  status: 'valid' | 'issues' | 'missing' | 'unavailable' | 'no-main';
  title: string;
  description: string;
  summary: { task: string[]; project: string[]; stage: string[]; creators: string[] } | null;
  issues: string[];
  message: string;
  localNames: string[];
  localError: string | null;
  cloneError: string | null;
}

export interface GithubDatasetList {
  owner: string;
  page: number;
  hasNext: boolean;
  datasets: GithubDataset[];
}

export interface GithubDatasetDetail {
  dataset: GithubDataset;
  text: string | null;
  readme: { nodes: ReadmeNode[]; template: boolean; empty: boolean } | null;
  readmeMessage: string;
  destination: string | null;
}

export interface GithubCloneInput {
  repository: string;
  id: number;
  private: boolean;
  sha: string;
}
