import { z } from "zod";

/** Lifecycle states shared by workflow runs, steps and research runs. */
export const RunState = z.enum([
  "pending",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
