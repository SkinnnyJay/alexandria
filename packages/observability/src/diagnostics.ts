/**
 * Resource diagnostics for operations that take longer than they should.
 *
 * Silent by default and silent in the normal case: a probe reads
 * `resourceUsage()` once at the start and logs nothing unless the operation
 * crosses a threshold. When it does cross, the record is meant to answer one question —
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
 *   is not ours.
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

// Lazy: creating at import would initialise the root logger too early.
let logger: Logger | undefined;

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

const LOOP_RESOLUTION_MS = 10;
const NS_PER_MS = 1e6;
const MICROS_PER_MS = 1_000;
const PERCENT = 100;
const LOAD_DECIMALS = 2;
const DELAY_DECIMALS = 1;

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
 * leaving it on is one counter read per fast operation, and the cost of leaving it
 * off is that the one run you needed to explain is the run without data.
 */
export function diagnosticsSettings(
  env: NodeJS.ProcessEnv = process.env,
): DiagnosticsSettings {
  const flag = env.ALEXANDRIA_DIAGNOSTICS?.trim().toLowerCase();
  const enabled = !(flag === "0" || flag === "false" || flag === "off");

  const rawSlow = env.ALEXANDRIA_DIAGNOSTICS_SLOW_MS;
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

let histogram: IntervalHistogram | undefined;

function eventLoopHistogram(): IntervalHistogram {
  if (histogram === undefined) {
    histogram = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
    histogram.enable();
  }
  return histogram;
}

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

type Usage = NodeJS.ResourceUsage;

function cpuReport(start: Usage, usage: Usage, durationMs: number) {
  const userMs = (usage.userCPUTime - start.userCPUTime) / MICROS_PER_MS;
  const systemMs = (usage.systemCPUTime - start.systemCPUTime) / MICROS_PER_MS;
  return {
    userMs: Math.round(userMs),
    systemMs: Math.round(systemMs),
    percent: Math.round(((userMs + systemMs) / durationMs) * PERCENT),
    loadAvg1: Number(loadavg()[0]?.toFixed(LOAD_DECIMALS) ?? 0),
    cores: cpus().length,
  };
}

function memoryReport(start: Usage, usage: Usage) {
  const memory = process.memoryUsage();
  return {
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    // Kilobytes on Linux, bytes on macOS.
    maxRss: usage.maxRSS,
    majorPageFaults: usage.majorPageFault - start.majorPageFault,
    // macOS underreports free memory.
    systemFreeBytes: freemem(),
    systemTotalBytes: totalmem(),
  };
}

function schedulingReport(start: Usage, usage: Usage) {
  return {
    contention: {
      voluntary:
        usage.voluntaryContextSwitches - start.voluntaryContextSwitches,
      involuntary:
        usage.involuntaryContextSwitches - start.involuntaryContextSwitches,
    },
    // Always 0 on macOS.
    io: {
      fsRead: usage.fsRead - start.fsRead,
      fsWrite: usage.fsWrite - start.fsWrite,
    },
  };
}

function eventLoopReport(loop: IntervalHistogram) {
  const millis = (ns: number) =>
    Number((ns / NS_PER_MS).toFixed(DELAY_DECIMALS));
  return { maxDelayMs: millis(loop.max), meanDelayMs: millis(loop.mean) };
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
      const elapsed = process.hrtime.bigint() - startedAt;
      const durationMs = Number(elapsed) / NS_PER_MS;
      if (durationMs < settings.slowMs) return false;

      const usage = process.resourceUsage();
      const cpu = cpuReport(startUsage, usage, durationMs);
      const memory = memoryReport(startUsage, usage);
      const disk =
        options.diskPath === undefined ? null : await diskFor(options.diskPath);

      diagnosticsLogger(settings.explicit).warn(
        {
          op: name,
          durationMs: Math.round(durationMs),
          pid: process.pid,
          cpu,
          memory,
          ...schedulingReport(startUsage, usage),
          eventLoop: eventLoopReport(loop),
          ...(disk === null ? {} : { disk }),
          ...(details ?? {}),
        },
        `slow operation: ${name}`,
      );
      return true;
    },
  };
}
