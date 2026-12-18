/**
 * Plugin types and in-memory registry.
 *
 * @packageDocumentation
 */
import type {
  KnowledgePage,
  KnowledgePatch,
  PluginManifest,
  SourceKind,
  SourceRevision,
} from "@alexandria/contracts";
import type { TrustLevel } from "@alexandria/domain";
import type { AppError, Result } from "@alexandria/errors";
import { ok, err, appError, ErrorCode, errorMessage } from "@alexandria/errors";

export interface PluginContext {
  /**
   * This plugin's entry from `pluginConfig` in `alexandria.yaml`, passed
   * through unvalidated — the host ships no JSON Schema validator, so a plugin
   * that declares `configSchema` is responsible for checking its own input.
   * `{}` when the config names no entry for this plugin.
   */
  config: Record<string, unknown>;
  /** Plugin-scoped logger name */
  loggerName: string;
}

/** Structural source adapter supplied by source-adapter plugins. */
export interface PluginSourceAdapter {
  readonly kind: SourceKind;
  canHandle(uri: string): boolean;
  acquire(
    uri: string,
    options?: { trust?: TrustLevel; timeoutMs?: number; maxBytes?: number },
  ): Promise<Result<SourceRevision>>;
}

/** Structural maintenance workflow supplied by workflow plugins. */
export interface PluginMaintenanceWorkflow {
  name: string;
  handles: string[];
  run(
    candidate: PluginMaintenanceCandidate,
  ): Promise<Result<KnowledgePatch | null>>;
}

/** Stable plugin-facing subset of a librarian maintenance candidate. */
export interface PluginMaintenanceCandidate {
  page: KnowledgePage;
  reasons: string[];
  priority: number;
}

export interface Plugin {
  readonly manifest: PluginManifest;
  onLoad?(ctx: PluginContext): Promise<Result<void>>;
  onUnload?(): Promise<void>;
  /** Registered into AdapterRegistry at bootstrap. */
  getSourceAdapter?(ctx?: PluginContext): PluginSourceAdapter;
  /** Merged into the librarian pass. */
  getWorkflows?(): PluginMaintenanceWorkflow[];
}

/** Single source of the plugin-id uniqueness failure, shared with the loader. */
export function duplicatePluginError(id: string): AppError {
  return appError(
    ErrorCode.enum.PLUGIN_EXECUTION_FAILED,
    `Plugin '${id}' is already registered`,
  );
}

export class PluginRegistry {
  private readonly plugins = new Map<string, Plugin>();

  /** Registers a plugin. Errs when the id is already taken; the first plugin wins. */
  register(plugin: Plugin): Result<void> {
    if (this.plugins.has(plugin.manifest.id)) {
      return err(duplicatePluginError(plugin.manifest.id));
    }
    this.plugins.set(plugin.manifest.id, plugin);
    return ok(undefined);
  }

  get(id: string): Plugin | undefined {
    return this.plugins.get(id);
  }

  list(): Plugin[] {
    return [...this.plugins.values()];
  }

  has(id: string): boolean {
    return this.plugins.has(id);
  }

  collectSourceAdapters(ctx?: PluginContext): PluginSourceAdapter[] {
    const adapters: PluginSourceAdapter[] = [];
    for (const p of this.list()) {
      if (p.getSourceAdapter !== undefined) {
        adapters.push(p.getSourceAdapter(ctx));
      }
    }
    return adapters;
  }

  collectWorkflows(): PluginMaintenanceWorkflow[] {
    const workflows: PluginMaintenanceWorkflow[] = [];
    for (const p of this.list()) {
      if (p.getWorkflows !== undefined) {
        workflows.push(...p.getWorkflows());
      }
    }
    return workflows;
  }

  /**
   * Release plugin resources in reverse registration order. Safe to call
   * repeatedly. One plugin throwing does not stop the rest; each failure comes
   * back as "<id>: <message>" so the caller can log it.
   */
  async unloadAll(): Promise<string[]> {
    const plugins = this.list().reverse();
    this.plugins.clear();
    const failures: string[] = [];
    for (const plugin of plugins) {
      try {
        await plugin.onUnload?.();
      } catch (e) {
        failures.push(`${plugin.manifest.id}: ${errorMessage(e)}`);
      }
    }
    return failures;
  }
}
