import assert from 'node:assert/strict';
import { test } from 'node:test';
import { get } from 'svelte/store';
import { createGithubAccounts, githubAccounts } from '../src/lib/github-accounts.ts';

const key = 'penjaga.github-accounts';

function storage(initial: string | null = null) {
  let value = initial;
  let writes = 0;
  let readError = false;
  let writeError = false;
  return {
    get value() { return value; },
    get writes() { return writes; },
    set readError(value: boolean) { readError = value; },
    set writeError(value: boolean) { writeError = value; },
    getItem(name: string) {
      assert.equal(name, key);
      if (readError) throw new Error('private read details');
      return value;
    },
    setItem(name: string, next: string) {
      assert.equal(name, key);
      if (writeError) throw new Error('private write details');
      writes++;
      value = next;
    }
  };
}

test('bookmarks survive a new store instance and preserve display casing on duplicate add', () => {
  const saved = storage();
  const first = createGithubAccounts(() => saved);
  first.load();
  assert.equal(saved.writes, 0);
  assert.equal(first.add('  Example-Org  '), 'Example-Org');
  assert.equal(first.add('example-org'), 'Example-Org');
  assert.equal(saved.writes, 1);
  assert.equal(saved.value, '["Example-Org"]');
  const restarted = createGithubAccounts(() => saved);
  restarted.load();
  assert.deepEqual(get(restarted), { owners: ['Example-Org'], ready: true, error: '' });
  assert.equal(saved.writes, 1);
});

test('removal changes only the requested bookmark and an absent owner causes no mutation', () => {
  const saved = storage('["First","Second"]');
  const accounts = createGithubAccounts(() => saved);
  accounts.load();
  const before = get(accounts);
  assert.equal(accounts.remove('absent'), false);
  assert.equal(get(accounts), before);
  assert.equal(saved.writes, 0);
  assert.equal(accounts.remove('FIRST'), true);
  assert.equal(saved.value, '["Second"]');
  assert.deepEqual(get(accounts).owners, ['Second']);
});

test('invalid owner inputs cannot change persisted bookmarks', () => {
  const saved = storage('["Example"]');
  const accounts = createGithubAccounts(() => saved);
  for (const name of ['', ' ', '-start', 'end-', 'has_space', 'owner/repo', 'https://github.com/owner', 'a'.repeat(40)]) {
    assert.equal(accounts.add(name), null);
    assert.ok(get(accounts).error);
  }
  assert.equal(saved.value, '["Example"]');
  assert.equal(saved.writes, 0);
  assert.equal(accounts.add('a'.repeat(39)), 'a'.repeat(39));
});

test('corrupt or oversized saved lists never become an empty writable fallback', () => {
  for (const value of ['not json', '{}', 'null', '[1]', '["bad_name"]', '[" spaced "]', ' '.repeat(8193), JSON.stringify(Array.from({ length: 51 }, (_, i) => `owner${i}`))]) {
    const saved = storage(value);
    const accounts = createGithubAccounts(() => saved);
    accounts.load();
    assert.equal(get(accounts).ready, false);
    assert.ok(get(accounts).error);
    assert.equal(accounts.add('Valid'), null);
    assert.equal(accounts.remove('Valid'), false);
    assert.equal(saved.value, value);
    assert.equal(saved.writes, 0);
  }
});

test('the account count is bounded without blocking existing owners', () => {
  const owners = Array.from({ length: 50 }, (_, i) => `Owner${i}`);
  const saved = storage(JSON.stringify(owners));
  const accounts = createGithubAccounts(() => saved);
  accounts.load();
  assert.equal(accounts.add('overflow'), null);
  assert.equal(accounts.add('owner0'), 'Owner0');
  assert.deepEqual(get(accounts).owners, owners);
  assert.equal(saved.writes, 0);
});

test('read failures remain unready, expose no raw details and allow a later load retry', () => {
  const saved = storage('["Existing"]');
  saved.readError = true;
  const accounts = createGithubAccounts(() => saved);
  accounts.load();
  assert.equal(get(accounts).ready, false);
  assert.ok(get(accounts).error);
  assert.doesNotMatch(get(accounts).error, /private/);
  assert.equal(accounts.add('New'), null);
  assert.equal(saved.writes, 0);
  saved.readError = false;
  accounts.load();
  assert.deepEqual(get(accounts), { owners: ['Existing'], ready: true, error: '' });
});

test('failed writes retain the previous list for both additions and removals', () => {
  const saved = storage('["Existing"]');
  const accounts = createGithubAccounts(() => saved);
  accounts.load();
  saved.writeError = true;
  assert.equal(accounts.add('New'), null);
  assert.equal(accounts.remove('Existing'), false);
  assert.deepEqual(get(accounts).owners, ['Existing']);
  assert.equal(get(accounts).ready, true);
  assert.ok(get(accounts).error);
  assert.doesNotMatch(get(accounts).error, /private/);
  assert.equal(saved.value, '["Existing"]');
  saved.writeError = false;
  assert.equal(accounts.add('New'), 'New');
  assert.equal(get(accounts).error, '');
});

test('creating and subscribing to stores does not access browser storage during SSR', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SSR storage access'); } });
  try {
    // A fresh module evaluation is required to exercise the SSR initialization boundary.
    await import(new URL('../src/lib/github-accounts.ts?ssr', import.meta.url).href);
    assert.equal(get(githubAccounts).ready, false);
    assert.deepEqual(get(createGithubAccounts()), { owners: [], ready: false, error: '' });
    const accounts = createGithubAccounts(() => { throw new Error('unavailable'); });
    assert.equal(get(accounts).ready, false);
    accounts.load();
    assert.equal(get(accounts).ready, false);
    assert.ok(get(accounts).error);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
