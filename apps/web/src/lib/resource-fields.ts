import { validateMetadata } from '@penjaga/validator';
import policy from '@penjaga/validator/policy' with { type: 'json' };

export type ResourceOption = { path: string; kind: 'file' | 'directory' };
export type ResourceFields = { name: string | null; path: string | null; title: string | null; format: string | null };
export type ResourceModel = { rows: ResourceFields[]; options: ResourceOption[]; required: string[]; message: string };
export const MAX_RESOURCE_ROWS = 200;

/** Compare root suggestions with draft paths; a directory entry covers its contents. */
export function unlistedResources(paths: (string | null)[], options: ResourceOption[]): ResourceOption[] {
  const listed = new Set(paths.map((path) => path?.replace(/\/$/, '')));
  return options.filter((option) => !listed.has(option.path));
}

export function resourceDefaults(path: string, kind: ResourceOption['kind'] = 'file'): { name: string; format: string } {
  const basename = path.replace(/\/$/, '').split('/').at(-1) ?? '';
  const dot = basename.lastIndexOf('.');
  return kind === 'directory' || dot <= 0
    ? { name: basename, format: '' }
    : { name: basename.slice(0, dot), format: basename.slice(dot + 1).toLowerCase() };
}

/** Preview a root entry without inferring a title or accepting it into the draft. */
export function resourceCandidate(option: ResourceOption): ResourceFields {
  return { ...resourceDefaults(option.path, option.kind), title: '',
    path: option.path + (option.kind === 'directory' ? '/' : '') };
}

/** Keep known removals, including nested paths; discover only supplied root options. */
export function availableResources(rows: { id: number; fields: ResourceFields; removed?: boolean }[], options: ResourceOption[]) {
  const removed = rows.filter((row) => row.removed && row.fields.path?.trim())
    .map(({ id, fields }) => ({ key: id, id, fields }));
  const discovered = unlistedResources(rows.map((row) => row.fields.path), options)
    .map((option) => ({ key: option.path, id: undefined, fields: resourceCandidate(option) }));
  return [...removed, ...discovered];
}

/** App-only issues; these do not participate in Save or publication gates. */
export function resourceListingIssues(available: ReturnType<typeof availableResources>): string[] {
  return available.map(({ fields }) => `Not listed in resources: ${fields.path}`);
}

export function resourceKind(path: string | null, options: ResourceOption[]): ResourceOption['kind'] | undefined {
  return options.find((option) => option.path === path?.replace(/\/$/, ''))?.kind;
}

export function changeResourcePath(fields: ResourceFields, path: string, options: ResourceOption[]): ResourceFields {
  const previous = resourceDefaults(fields.path ?? '', resourceKind(fields.path, options));
  const kind = resourceKind(path, options);
  const next = resourceDefaults(path, kind);
  return { ...fields, path,
    name: fields.name === '' || fields.name === previous.name ? next.name : fields.name,
    format: kind === 'directory' ? '' : fields.format === '' || fields.format === previous.format ? next.format : fields.format,
  };
}

export function resourceFieldEdits(edits: ResourceFields, fields: ResourceFields, key: keyof ResourceFields): ResourceFields {
  return { ...edits, [key]: fields[key], ...(key === 'path' ? { name: fields.name, format: fields.format } : {}) };
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function resourceFormModel(text: string, options: ResourceOption[]): ResourceModel {
  const model: ResourceModel = { rows: [], options, required: [...policy.resource.requiredFields], message: '' };
  let data: unknown;
  try { data = JSON.parse(text); } catch (cause) {
    if (!(cause instanceof SyntaxError)) throw cause;
    return { ...model, message: 'Resources cannot be loaded from invalid JSON.' };
  }
  if (!object(data) || data.resources === undefined) return model;
  if (!Array.isArray(data.resources)) return { ...model, message: 'Resources must be an array; see the raw descriptor.' };
  if (data.resources.length > MAX_RESOURCE_ROWS) return { ...model, message: 'Resource form limit: 200 rows. See the raw descriptor.' };
  model.rows = data.resources.map((entry) => {
    if (!object(entry)) {
      model.message = 'Some supplied resource values are unsupported; see the raw descriptor. Nothing is saved.';
      return { name: null, path: null, title: null, format: null };
    }
    const path = typeof entry.path === 'string' ? entry.path : entry.path === undefined ? '' : null;
    const kind = resourceKind(path, options);
    const supplied = (key: string, fallback: string): string | null => entry[key] === undefined
      ? fallback : typeof entry[key] === 'string' ? entry[key] : null;
    const row = { name: supplied('name', ''), path, title: supplied('title', ''),
      format: kind === 'directory' ? '' : supplied('format', '') };
    if (Object.values(row).some((value) => value === null)) {
      model.message = 'Some supplied resource values are unsupported (including path arrays); see the raw descriptor. Nothing is saved.';
    }
    return row;
  });
  return model;
}

const packageIssues = new Set(validateMetadata({}, policy));

export function resourceDraftIssues(rows: (ResourceFields & { count?: number })[]): string[] {
  const resources = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== '')));
  return validateMetadata({ resources }, policy).filter((issue) => !packageIssues.has(issue));
}
