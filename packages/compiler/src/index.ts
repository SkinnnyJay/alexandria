/**
 * Evidence extraction, claim analysis, conflict detection, and patch generation.
 *
 * @packageDocumentation
 */
export type { CompilerPort, PatchHints } from "./types.js";
export { OfflineCompiler } from "./offline-compiler.js";
export { LlmCompiler } from "./llm-compiler.js";
export type { WorkflowRunSink } from "./llm-compiler.js";
