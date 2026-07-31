/**
 * Plugin types and in-memory registry.
 *
 * @packageDocumentation
 */
import type { PluginManifest, SourceKind, SourceRevision } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";

export interface PluginContext {
  /** Plugin's own config, validated against manifest.configSchema */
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
    options?: { trust?: string; timeoutMs?: number; maxBytes?: number },
  ): Promise<Result<SourceRevision>>;
}

/** Structural maintenance workflow supplied by workflow plugins. */
export interface PluginMaintenanceWorkflow {
  name: string;
  handles: string[];
  run(candidate: unknown): Promise<Result<unknown>>;
}

export interface Plugin {
  readonly manifest: PluginManifest;
  onLoad?(ctx: PluginContext): Promise<Result<void>>;
  onUnload?(): Promise<void>;
  /** B1a: register into AdapterRegistry at bootstrap */
  getSourceAdapter?(ctx?: PluginContext): PluginSourceAdapter;
  /** B1b: merge into librarian pass */
  getWorkflows?(): PluginMaintenanceWorkflow[];
}

export class PluginRegistry {
  private readonly plugins = new Map<string, Plugin>();

  register(plugin: Plugin): Result<void> {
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

  listByCategory(category: PluginManifest["category"]): Plugin[] {
    return this.list().filter((p) => p.manifest.category === category);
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
}

export const globalRegistry = new PluginRegistry();
