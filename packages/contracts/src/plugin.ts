/**
 * Plugin manifest: the capability declaration for a pluggable extension.
 * Two execution tiers: in-process (fast) and worker-isolated (sandboxed).
 *
 * @packageDocumentation
 */
import { z } from "zod";
import { Capability } from "@alexandria/domain";

// ── Plugin tier ───────────────────────────────────────────────────────────────

export const PluginTier = z.enum([
  "in-process", // runs in main Node process; trusted, low latency
  "worker", // runs in a Worker thread; isolated, can request capabilities
]);
export type PluginTier = z.infer<typeof PluginTier>;

// ── Plugin categories ─────────────────────────────────────────────────────────

export const PluginCategory = z.enum([
  "source-adapter", // ingests content from a source type
  "storage-adapter", // provides a storage backend
  "search-adapter", // provides a search/retrieval backend
  "llm-adapter", // wraps an LLM provider
  "workflow", // provides a named workflow
  "evaluator", // provides an eval suite
  "skill", // defines a skill behavior
]);
export type PluginCategory = z.infer<typeof PluginCategory>;

// ── Manifest ──────────────────────────────────────────────────────────────────

export const PluginManifest = z.object({
  /** Scoped identifier: `@publisher/plugin-name` */
  id: z.string().regex(/^@[a-z0-9-]+\/[a-z0-9-]+$/),
  version: z.string().regex(/^\d+\.\d+\.\d+/),
  category: PluginCategory,
  tier: PluginTier,
  /** Capabilities this plugin requires at runtime */
  capabilities: z.array(Capability).default([]),
  /**
   * JSON Schema describing this plugin's config, for documentation and for
   * editor tooling. Alexandria passes `pluginConfig[<id>]` from
   * `alexandria.yaml` through to `onLoad` as-is; validating it against this
   * schema is the plugin's job, since the host ships no JSON Schema validator.
   */
  configSchema: z.record(z.string(), z.unknown()).optional(),
  /** Human-readable description */
  description: z.string().min(1),
  /**
   * Minimum Alexandria version this plugin runs on (semver). Enforced at load
   * time — a plugin below the floor is refused with PLUGIN_VERSION_MISMATCH.
   */
  minAlexandriaVersion: z.string().optional(),
});
export type PluginManifest = z.infer<typeof PluginManifest>;
