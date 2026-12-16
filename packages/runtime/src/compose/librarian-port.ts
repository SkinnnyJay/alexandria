import type { ClaimStorePort, LibrarianPort } from "@alexandria/application";
import { KnowledgePatchSchema } from "@alexandria/contracts";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import type { MaintenanceWorkflow } from "@alexandria/librarian";
import { runLibrarian } from "@alexandria/librarian";
import type { PluginRegistry } from "@alexandria/plugin-sdk";

type RunOptions = Parameters<LibrarianPort["runPass"]>[1];
type ExtraWorkflow = NonNullable<
  NonNullable<RunOptions>["extraWorkflows"]
>[number];

function pluginWorkflows(plugins: PluginRegistry): MaintenanceWorkflow[] {
  return plugins.collectWorkflows().map((workflow) => ({
    name: workflow.name,
    handles: workflow.handles,
    run: (candidate) => workflow.run(candidate),
  }));
}

/** Caller-supplied workflows return untyped values, so their patches are validated. */
function validated(workflow: ExtraWorkflow): MaintenanceWorkflow {
  return {
    name: workflow.name,
    handles: workflow.handles,
    run: async (candidate) => {
      const result = await workflow.run(candidate);
      if (!result.ok) return err(result.error);
      if (result.value === null) return ok(null);
      const patch = KnowledgePatchSchema.safeParse(result.value);
      return patch.success
        ? ok(patch.data)
        : err(
            appError(
              ErrorCode.enum.PATCH_INVALID,
              `Plugin workflow '${workflow.name}' returned an invalid patch: ${patch.error.message}`,
            ),
          );
    },
  };
}

export function createLibrarianPort(
  plugins: PluginRegistry,
  claimStore: ClaimStorePort,
): LibrarianPort {
  return {
    runPass: (pages, options) => {
      const extra = [
        ...pluginWorkflows(plugins),
        ...(options?.extraWorkflows ?? []).map(validated),
      ];
      return runLibrarian(pages, {
        ...(options?.maxCandidates !== undefined
          ? { maxCandidates: options.maxCandidates }
          : {}),
        ...(options?.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
        claimStore,
        ...(extra.length > 0 ? { extraWorkflows: extra } : {}),
      });
    },
  };
}
