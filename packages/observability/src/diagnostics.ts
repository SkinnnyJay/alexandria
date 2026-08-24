/**
 * Resource diagnostics for operations that take longer than they should.
 *
 * Silent by default and silent in the normal case: a probe costs two
 * `resourceUsage()` reads and logs nothing unless the operation crosses a
 * threshold. When it does cross, the record is meant to answer one question —
 * *why* was this slow — without anyone having to reproduce it under a
 * profiler.
 *
 * Read the record like this:
 *
 * - `cpu.percent` near 100 with `cpu.userMs` dominant — genuinely computing.
 * - `cpu.percent` near 100 with `cpu.systemMs` dominant — in the kernel,
 *   which in this codebase means filesystem or SQLite work.
 * - `cpu.percent` low — waiting. On a lock, on I/O, or on a child process.
 * - `contention.involuntary` high, or `cpu.loadAvg1` well above `cpu.cores` —
 *   descheduled by the OS because something else wanted the CPU. The slowness
 *   is not ours. This is not hypothetical: the first real use of this probe
 *   found load average 34 on an 8-core machine, caused entirely by unrelated
 *   projects, and invalidated a throughput run that looked like a regression.
 * - `eventLoop.maxDelayMs` far above `durationMs / 100` — something blocked
 *   the loop synchronously.
 * - `memory.majorPageFaults` non-zero — paging from disk, i.e. memory
 *   pressure showing up as slowness.
 *
 * Disable with `ALEXANDRIA_DIAGNOSTICS=0`; retune with
 * `ALEXANDRIA_DIAGNOSTICS_SLOW_MS`.
 *
 * @packageDocumentation
 */
import { statfs } from "node:fs/promises";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { IntervalHistogram } from "node:perf_hooks";
import { createLogger, getRootLogger } from "./logger.js";
import type { Logger } from "./logger.js";

/**
 * Resolved on first report, not at import.
 *
 * Creating it at module scope initialises the root logger as a side effect of
 * importing this package, which then ignores the name a later `initLogger`
 * asks for — the root is only created once.
 */
let logger: Logger | undefined;

/**
 * Reports emit at `warn`, so a vault configured with `logLevel: error`
 * swallowed them: diagnostics announced themselves as enabled and then printed
 * nothing, which is worse than being off. When the environment asked for
 * diagnostics, the child logger carries its own level so the report survives a
 * raised root level. Left to its default, it respects whatever is configured.
 */
function diagnosticsLogger(explicit: boolean): Logger {
  if (logger === undefined) {
    logger = explicit
      ? getRootLogger().child({ module: "diagnostics" }, { level: "warn" })
      : createLogger("diagnostics");
  }
  return logger;
}

/** Operations slower than this are reported, unless overridden. */
export const DEFAULT_SLOW_MS = 5_000;

export interface DiagnosticsSettings {
  enabled: boolean;
  slowMs: number;
  /**
   * Whether the environment asked for this, rather than it being on by
   * default. An explicit request outranks a raised log level; the default
   * does not.
   */
  explicit: boolean;
}

/**
 * Read settings from the environment.
 *
 * On by default. It reports nothing until an operation is slow, so the cost of
 * leaving it on is two counter reads per operation, and the cost of leaving it
 * off is that the one run you needed to explain is the run without data.
 */
export function diagnosticsSettings(
  env: NodeJS.ProcessEnv = process.env,
): DiagnosticsSettings {
  const flag = env["ALEXANDRIA_DIAGNOSTICS"]?.trim().toLowerCase();
  const enabled = !(flag === "0" || flag === "false" || flag === "off");

  const rawSlow = env["ALEXANDRIA_DIAGNOSTICS_SLOW_MS"];
  const raw = Number(rawSlow);
  const slowMs = Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_SLOW_MS;

  return {
    enabled,
    slowMs,
    explicit: flag !== undefined || rawSlow !== undefined,
  };
}

/** A started measurement. `end()` decides whether it is worth reporting. */
export interface Probe {
  readonly name: string;
  /**
   * Finish the measurement, logging a report if it ran long.
   *
   * Resolves true when a report was emitted. Callers can ignore it; it exists
   * so the threshold gate is observable without capturing log output.
   */
  end(details?: Record<string, unknown>): Promise<boolean>;
}

/**
 * The event loop histogram is process-wide, so one instance is shared and
 * reset per probe rather than created per call. It does not hold the loop
 * open, so nothing needs to disable it on the way out.
 */
let histogram: IntervalHistogram | undefined;

function eventLoopHistogram(): IntervalHistogram {
  if (histogram === undefined) {
    histogram = monitorEventLoopDelay({ resolution: 10 });
    histogram.enable();
  }
  return histogram;
}

/** Free space on the filesystem holding `path`, or null if it cannot be read. */
async function diskFor(
  path: string,
): Promise<{ path: string; freeBytes: number; totalBytes: number } | null> {
  try {
    const fs = await statfs(path);
    return {
      path,
      freeBytes: fs.bsize * fs.bavail,
      totalBytes: fs.bsize * fs.blocks,
    };
  } catch {
    return null;
  }
}

/**
 * Begin measuring an operation.
 *
 * Returns null when diagnostics are disabled, so callers write `probe?.end()`
 * and pay nothing when the feature is off.
 */
export function beginProbe(
  name: string,
  options: { diskPath?: string; settings?: DiagnosticsSettings } = {},
): Probe | null {
  const settings = options.settings ?? diagnosticsSettings();
  if (!settings.enabled) return null;

  const startedAt = process.hrtime.bigint();
  const startUsage = process.resourceUsage();
  const loop = eventLoopHistogram();
  loop.reset();

  return {
    name,
    async end(details) {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      if (durationMs < settings.slowMs) return false;

      const usage = process.resourceUsage();
      const memory = process.memoryUsage();
      const userMs = (usage.userCPUTime - startUsage.userCPUTime) / 1000;
      const systemMs = (usage.systemCPUTime - startUsage.systemCPUTime) / 1000;
      const disk =
        options.diskPath === undefined ? null : await diskFor(options.diskPath);

      diagnosticsLogger(settings.explicit).warn(
        {
          op: name,
          durationMs: Math.round(durationMs),
          pid: process.pid,
          cpu: {
            userMs: Math.round(userMs),
            systemMs: Math.round(systemMs),
            // Above 100 means more than one core was busy on our behalf.
            percent: Math.round(((userMs + systemMs) / durationMs) * 100),
            loadAvg1: Number(loadavg()[0]?.toFixed(2) ?? 0),
            cores: cpus().length,
          },
          memory: {
            rssBytes: memory.rss,
            heapUsedBytes: memory.heapUsed,
            // Kilobytes on Linux, bytes on macOS — Node passes through what
            // getrusage reports, so compare it against itself, not across
            // machines.
            maxRss: usage.maxRSS,
            majorPageFaults: usage.majorPageFault - startUsage.majorPageFault,
            // macOS underreports this badly: freemem() excludes purgeable
            // and cached pages, so it can read 138 MB of 17 GB while the
            // system reports half its memory free. Treat a low value as a
            // prompt to check `memory_pressure`, not as proof of exhaustion.
            systemFreeBytes: freemem(),
            systemTotalBytes: totalmem(),
          },
          contention: {
            voluntary:
              usage.voluntaryContextSwitches -
              startUsage.voluntaryContextSwitches,
            involuntary:
              usage.involuntaryContextSwitches -
              startUsage.involuntaryContextSwitches,
          },
          // Populated on Linux only: Darwin leaves getrusage's block counters
          // at zero, so a macOS run reports 0 having written gigabytes. Use
          // cpu.systemMs as the I/O proxy there.
          io: {
            fsRead: usage.fsRead - startUsage.fsRead,
            fsWrite: usage.fsWrite - startUsage.fsWrite,
          },
          eventLoop: {
            maxDelayMs: Number((loop.max / 1e6).toFixed(1)),
            meanDelayMs: Number((loop.mean / 1e6).toFixed(1)),
          },
          ...(disk === null ? {} : { disk }),
          ...(details ?? {}),
        },
        `slow operation: ${name}`,
      );
      return true;
    },
  };
}
