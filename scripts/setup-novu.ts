/** Creates the e-mail workflow in Novu for NOTIFICATION_PROVIDER=novu. Safe to run again. See docs/email-options.md. */
import { ensureNovuWorkflow, novuSettings } from "./lib/novu-workflow.js";

try {
  const settings = novuSettings(process.env);
  const result = await ensureNovuWorkflow(settings);
  console.log(
    result === "created"
      ? `Created the workflow "${settings.workflowId}" in Novu.`
      : `The workflow "${settings.workflowId}" is already in Novu; left as it is.`,
  );
} catch (err) {
  console.error(err instanceof Error ? err.message : "Could not reach Novu.");
  process.exitCode = 1;
}
