import { writable } from 'svelte/store';

const storageKey = 'penjaga.github-accounts';
const ownerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const maxOwners = 50;
const maxStoredChars = 8192;

type AccountState = { owners: string[]; ready: boolean; error: string };

export function createGithubAccounts(storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => globalThis.localStorage) {
  let state: AccountState = { owners: [], ready: false, error: '' };
  const { subscribe, set } = writable(state);

  function publish(next: AccountState) {
    state = next;
    set(state);
  }

  function load(): void {
    if (state.ready) return;
    try {
      const text = storage().getItem(storageKey);
      if (text !== null && text.length > maxStoredChars) throw new Error('Account list too large');
      const value: unknown = text === null ? [] : JSON.parse(text);
      if (!Array.isArray(value) || value.length > maxOwners
        || !value.every((owner): owner is string => typeof owner === 'string' && ownerPattern.test(owner))) {
        throw new Error('Invalid account list');
      }
      const seen = new Set<string>();
      const owners = value.filter((owner) => {
        const normalized = owner.toLowerCase();
        if (seen.has(normalized)) return false;
        seen.add(normalized);
        return true;
      });
      publish({ owners, ready: true, error: '' });
    } catch {
      publish({ ...state, ready: false, error: 'Could not read saved GitHub accounts. Check browser storage and retry.' });
    }
  }

  function save(owners: string[]): boolean {
    try {
      storage().setItem(storageKey, JSON.stringify(owners));
    } catch {
      publish({ ...state, error: 'Could not save GitHub accounts. Check browser storage and retry.' });
      return false;
    }
    publish({ owners, ready: true, error: '' });
    return true;
  }

  function add(input: string): string | null {
    if (!state.ready) load();
    if (!state.ready) return null;
    const owner = input.trim();
    if (!ownerPattern.test(owner)) {
      publish({ ...state, error: 'Enter a valid GitHub username or organization name.' });
      return null;
    }
    const existing = state.owners.find((saved) => saved.toLowerCase() === owner.toLowerCase());
    if (existing !== undefined) {
      if (state.error) publish({ ...state, error: '' });
      return existing;
    }
    if (state.owners.length >= maxOwners) {
      publish({ ...state, error: 'You can save up to 50 GitHub accounts. Remove an account before adding another.' });
      return null;
    }
    return save([...state.owners, owner]) ? owner : null;
  }

  function remove(owner: string): boolean {
    if (!state.ready) load();
    if (!state.ready) return false;
    const index = state.owners.findIndex((saved) => saved.toLowerCase() === owner.toLowerCase());
    if (index === -1) return false;
    return save(state.owners.filter((_, position) => position !== index));
  }

  return { subscribe, load, add, remove };
}

export const githubAccounts = createGithubAccounts();
