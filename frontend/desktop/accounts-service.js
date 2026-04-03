import fs from 'node:fs/promises';
import { AccountManager } from '../../src/core/accounts.js';

function compareAccounts(left, right) {
  const leftTime = left.lastUsed || left.createdAt || '';
  const rightTime = right.lastUsed || right.createdAt || '';
  return rightTime.localeCompare(leftTime);
}

export function createAccountsService({
  accountManager = new AccountManager(),
  removePath = fs.rm,
} = {}) {
  return {
    async list() {
      const accounts = await accountManager.loadAccounts();
      return Object.values(accounts).sort(compareAccounts);
    },

    async add(alias) {
      const normalizedAlias = String(alias || '').trim();
      if (!normalizedAlias) {
        throw new Error('alias is required');
      }

      await accountManager.addAccount(normalizedAlias);
      const accounts = await accountManager.loadAccounts();
      return accounts[normalizedAlias] || { alias: normalizedAlias };
    },

    async remove(alias, options = {}) {
      const normalizedAlias = String(alias || '').trim();
      if (!normalizedAlias) {
        throw new Error('alias is required');
      }

      const accounts = await accountManager.loadAccounts();
      const existing = accounts[normalizedAlias];
      if (!existing) {
        throw new Error('Account not found');
      }

      delete accounts[normalizedAlias];
      await accountManager.saveAccounts(accounts);

      if (options.deleteProfile && existing.profileDir) {
        await removePath(existing.profileDir, { recursive: true, force: true });
      }

      return {
        alias: normalizedAlias,
        removed: true,
      };
    },
  };
}

export default createAccountsService;
