/**
 * Plugin SDK: base types and helpers for building Alexandria plugins.
 *
 * @packageDocumentation
 */
export {
  PluginRegistry,
  globalRegistry,
} from "./registry.js";
export type { Plugin, PluginContext } from "./registry.js";

export { loadPluginsFromDir } from "./loader.js";
export type {
  LoadPluginsOptions,
  LoadPluginsResult,
  PluginPolicyLevel,
} from "./loader.js";
