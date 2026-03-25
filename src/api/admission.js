export class BusyError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'BusyError';
    this.code = code;
    this.statusCode = 409;
  }
}

export function createAdmissionController({
  maxActiveRunsGlobal = 1,
} = {}) {
  const activeAccounts = new Set();
  let activeRuns = 0;

  return {
    async acquire(accountAlias) {
      if (!accountAlias) {
        throw new Error('account alias is required');
      }

      if (activeAccounts.has(accountAlias)) {
        throw new BusyError(`Account "${accountAlias}" is busy`, 'ACCOUNT_BUSY');
      }

      if (activeRuns >= maxActiveRunsGlobal) {
        throw new BusyError('Global capacity is busy', 'GLOBAL_CAPACITY_REACHED');
      }

      activeAccounts.add(accountAlias);
      activeRuns += 1;

      let released = false;

      return async () => {
        if (released) {
          return;
        }

        released = true;
        activeAccounts.delete(accountAlias);
        activeRuns = Math.max(0, activeRuns - 1);
      };
    },

    snapshot() {
      return {
        activeAccounts: [...activeAccounts].sort(),
        activeRuns,
        maxActiveRunsGlobal,
      };
    },
  };
}

export default createAdmissionController;
