/**
 * Public surface of the observability package.
 *
 * A barrel only. The logger lives in `logger.ts` so that `diagnostics.ts` can
 * depend on it without importing this file, which re-exports diagnostics and
 * would close a cycle.
 *
 * @packageDocumentation
 */
export {
  initLogger,
  isLoggerInitialized,
  getRootLogger,
  createLogger,
  type Logger,
} from "./logger.js";

export {
  beginProbe,
  diagnosticsSettings,
  DEFAULT_SLOW_MS,
  type Probe,
  type DiagnosticsSettings,
} from "./diagnostics.js";
