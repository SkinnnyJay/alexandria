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
export function initLogger(
  options: {
    level?: string;
    name?: string;
    pretty?: boolean;
  } = {},
): pino.Logger {
  const { level = "info", name = "alexandria", pretty = false } = options;

  // Reconfigure the shared root: replacing it would strand existing child loggers.
  if (_root !== undefined) {
    _root.level = level;
    return _root;
  }

  const opts: pino.LoggerOptions = { name, level };
  if (pretty) {
    opts.transport = {
      target: "pino-pretty",
      options: {
        colorize: true,
        translateTime: "SYS:HH:MM:ss.l",
        destination: 2,
      },
    };
  }
  // Logs go to stderr: stdout carries command output and the MCP protocol.
  _root = opts.transport ? pino(opts) : pino(opts, pino.destination(2));

  return _root;
}

/**
 * Whether `initLogger` has already run.
 *
 * Lets a caller that would otherwise apply a *default* level (e.g. the
 * composition root applying `config.logLevel`) avoid overriding a level a
 * transport already set deliberately from a `--log-level` flag.
 */
export function isLoggerInitialized(): boolean {
  return _root !== undefined;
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
