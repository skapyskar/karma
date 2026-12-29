/** Local regression harness. Uses synthetic providers/storage; no deployment or production writes. */
import { spawnSync } from 'node:child_process';
const suites = [
  'tests/assistant-capabilities.test.mjs',
  'tests/assistant-provider-runtime.test.mjs',
  'tests/assistant-session-sync.test.mjs',
  'tests/assistant-composition-intent.test.mjs',
  'tests/assistant-workflow.test.mjs',
  'tests/assistant-local-language.test.mjs',
  'tests/assistant-local-routing.test.mjs',
  'tests/assistant-capability-discovery.test.mjs',
  'tests/assistant-capability-discovery-transport.test.mjs',
  'tests/assistant-capability-discovery-runtime.test.mjs',
  'tests/assistant-capability-reads.test.mjs',
  'tests/assistant-capability-controls.test.mjs',
  'tests/assistant-availability-edit.test.mjs',
  'tests/assistant-availability-route.test.mjs',
  'tests/assistant-routine-delete-route.test.mjs',
  'tests/assistant-routine-update-route.test.mjs',
  'tests/assistant-routine-check-route.test.mjs',
  'tests/assistant-routine-create-route.test.mjs',
  'tests/assistant-rule-create-route.test.mjs',
  'tests/fam-account-boundary.test.mjs',
  'tests/fam-achievements-route.test.mjs',
  'tests/fam-activity-route.test.mjs',
  'tests/fam-rankings-route.test.mjs',
  'tests/fam-member-removal-route.test.mjs',
  'tests/fam-delete-route.test.mjs',
  'tests/fam-create-cost-route.test.mjs',
  'tests/fam-invitation-response-route.test.mjs',
  'tests/assistant-capability-controls-executor.test.mjs',
  'tests/assistant-task-duplication.test.mjs',
  'tests/assistant-task-duplication-executor.test.mjs',
  'tests/assistant-background-text-route.test.mjs',
  'tests/assistant-dependent-workflow.test.mjs',
  'tests/assistant-mixed-capability-plan.test.mjs',
  'tests/assistant-local-workflow.test.mjs',
  'tests/assistant-local-task-graph.test.mjs',
];
const result = spawnSync(process.execPath, ['--test', ...suites], { stdio: 'inherit' });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
if (process.argv.includes('--layout')) {
  const layout = spawnSync(process.execPath, ['tests/assistant-settings-layout.browser.mjs'], { stdio: 'inherit' });
  if (layout.error) throw layout.error;
  if (layout.status !== 0) process.exit(layout.status ?? 1);
}
console.log('Local composition checks passed. Live providers, authenticated browser flow and physical Android acceptance are not implied.');
