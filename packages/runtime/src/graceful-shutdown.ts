/**
 * Register one-shot process shutdown hooks without duplicating signal handling
 * across long-running transports.
 *
 * @packageDocumentation
 */
import { createLogger } from "@alexandria/observability";

const logger = createLogger("runtime");

type SignalTarget = {
  once(
    event: NodeJS.Signals,
    listener: (signal: NodeJS.Signals) => void,
  ): unknown;
  off(
    event: NodeJS.Signals,
    listener: (signal: NodeJS.Signals) => void,
  ): unknown;
};

export function registerGracefulShutdown(
  shutdown: (signal: NodeJS.Signals) => Promise<void>,
  options: {
    target?: SignalTarget;
    onError?: (error: unknown, signal: NodeJS.Signals) => void;
  } = {},
): () => void {
  const target = options.target ?? process;
  let started = false;
  const handleSignal = (signal: NodeJS.Signals) => {
    if (started) return;
    started = true;
    void shutdown(signal).catch((error: unknown) => {
      if (options.onError !== undefined) {
        options.onError(error, signal);
      } else {
        logger.error({ err: error, signal }, "Graceful shutdown failed");
      }
    });
  };

  target.once("SIGINT", handleSignal);
  target.once("SIGTERM", handleSignal);
  return () => {
    target.off("SIGINT", handleSignal);
    target.off("SIGTERM", handleSignal);
  };
}
