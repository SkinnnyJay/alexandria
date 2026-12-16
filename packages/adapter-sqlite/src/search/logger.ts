import { createLogger } from "@alexandria/observability";

export const logger: ReturnType<typeof createLogger> =
  createLogger("fts5-search");
