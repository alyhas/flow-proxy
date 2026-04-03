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
  const activeAccounts = new Map();
  let activeRuns = 0;

  return {
    async acquire(accountAlias) {
      if (!accountAlias) {
        throw new Error('account alias is required');
      }

      if (activeRuns >= maxActiveRunsGlobal) {
        throw new BusyError('Global capacity is busy', 'GLOBAL_CAPACITY_REACHED');
      }

      activeAccounts.set(accountAlias, (activeAccounts.get(accountAlias) || 0) + 1);
      activeRuns += 1;

      let released = false;

      return async () => {
        if (released) {
          return;
        }

        released = true;
        const nextCount = Math.max(0, (activeAccounts.get(accountAlias) || 1) - 1);
        if (nextCount > 0) {
          activeAccounts.set(accountAlias, nextCount);
        } else {
          activeAccounts.delete(accountAlias);
        }
        activeRuns = Math.max(0, activeRuns - 1);
      };
    },

    snapshot() {
      return {
        activeAccounts: [...activeAccounts.keys()].sort(),
        activeRuns,
        maxActiveRunsGlobal,
      };
    },
  };
}

export default createAdmissionController;
