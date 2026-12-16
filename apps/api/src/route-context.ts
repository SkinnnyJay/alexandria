import type { AlexandriaConfig } from "@alexandria/config";
import type { AlexandriaContainer } from "@alexandria/runtime";

export interface RouteContext {
  container: AlexandriaContainer;
  config: AlexandriaConfig;
}
