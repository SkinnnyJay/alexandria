import { createLogger } from "@alexandria/observability";

export const log: ReturnType<typeof createLogger> = createLogger("adapter-git");
