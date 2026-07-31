/**
 * Structured logger built on pino.
 * Each package should create a child logger with its own name.
 *
 * @packageDocumentation
 */
import pino from "pino";

export type Logger = pino.Logger;

let _root: pino.Logger | undefined;

/** Initialize the root logger (call once at process startup) */
export function initLogger(options: {
  level?: string;
  name?: string;
  pretty?: boolean;
} = {}): pino.Logger {
  const { level = "info", name = "alexandria", pretty = false } = options;

  const opts: pino.LoggerOptions = { name, level };
  if (pretty) {
    opts.transport = {
      target: "pino-pretty",
      options: { colorize: true, translateTime: "SYS:HH:MM:ss.l" },
    };
  }
  _root = pino(opts);

  return _root;
}

/** Get or lazily initialize the root logger */
export function getRootLogger(): pino.Logger {
  if (!_root) {
    _root = initLogger();
  }
  return _root;
}

/** Create a named child logger. Use this in every package. */
export function createLogger(name: string): pino.Logger {
  return getRootLogger().child({ module: name });
}
