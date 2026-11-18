/**
 * Mock for N/runtime — returns canned values for governance testing.
 */

let _remainingUsage = 10000;

export const executionContext = 'userinterface';

export function getCurrentScript(): {
  id: string;
  deploymentId: string;
  getRemainingUsage: () => number;
  getParameter: (options: { name: string }) => string | number | boolean | null;
} {
  return {
    id: 'customscript_test',
    deploymentId: 'customdeploy_test',
    getRemainingUsage: () => _remainingUsage,
    getParameter: (_options: { name: string }) => null,
  };
}

/** Test helper: set remaining usage for governance tests */
export function _setRemainingUsage(value: number): void {
  _remainingUsage = value;
}

const _features = new Set<string>();

export function isFeatureInEffect(options: { feature: string }): boolean {
  return _features.has(options.feature);
}

/** Test helper: toggle an account feature such as 'SUBSIDIARIES' */
export function _setFeature(feature: string, on: boolean): void {
  if (on) _features.add(feature);
  else _features.delete(feature);
}
