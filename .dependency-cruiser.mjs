/** @type {import("dependency-cruiser").IConfiguration} */
export default {
  forbidden: [
    // ── Ring 0: no imports from any other ring ──────────────────────────────
    {
      name: "ring-0-no-upstream",
      comment:
        "Ring 0 (domain, contracts, errors) must not import from Ring 1+. " +
        "These packages are the foundation; they have zero workspace dependencies.",
      severity: "error",
      from: {
        path: "^(packages/(domain|contracts|errors))/",
      },
      to: {
        path: "^packages/(application|workflow|policy|vault|intake|compiler|librarian|research|retrieval|config|observability|adapter-|plugin-sdk|evaluation)/",
      },
    },

    // ── Ring 1: no imports from Ring 2+ ────────────────────────────────────
    {
      name: "ring-1-no-ring-2-plus",
      comment:
        "Ring 1 (application, workflow, policy) must not import Ring 2 capability " +
        "packages or Ring 3 adapters. Use ports (interfaces) only.",
      severity: "error",
      from: {
        path: "^packages/(application|workflow|policy)/",
      },
      to: {
        path: "^packages/(vault|intake|compiler|librarian|research|retrieval|config|observability|adapter-|plugin-sdk|evaluation)/",
      },
    },

    // ── Ring 2: no imports from Ring 3 adapters or apps ────────────────────
    {
      name: "ring-2-no-adapters-or-apps",
      comment:
        "Ring 2 capability packages must not import Ring 3 adapters or apps. " +
        "Infrastructure concerns must not leak into the domain service layer.",
      severity: "error",
      from: {
        path: "^packages/(vault|intake|compiler|librarian|research|retrieval|config|observability|evaluation|plugin-sdk)/",
      },
      to: {
        path: "^(packages/adapter-|apps/)",
      },
    },

    // ── Apps: no direct imports of domain, capabilities, or adapters ───────
    {
      name: "apps-thin-transports",
      comment:
        "Apps (cli, mcp, api, tui, ws) are thin transports. They may only import from application, " +
        "contracts, config, observability, evaluation, and runtime (composition root). " +
        "No domain, capability, or adapter imports.",
      severity: "error",
      from: {
        path: "^apps/",
      },
      to: {
        path: "^packages/(domain|vault|intake|compiler|librarian|research|retrieval|adapter-)/",
      },
    },

    // ── Runtime is the composition root: it may import adapters ────────────
    // (no forbidden rule — runtime is intentionally outside the ring model)

    // ── plugins: restricted to plugin-sdk and contracts only ───────────────
    // No `plugins/` directory exists yet; this rule documents the intended
    // boundary for future plugin directories.
    {
      name: "plugins-restricted",
      comment:
        "Plugins may only import from plugin-sdk and contracts. " +
        "No direct access to application, capabilities, adapters, or other plugins.",
      severity: "error",
      from: {
        path: "^plugins/",
      },
      to: {
        path: "^packages/(application|workflow|policy|vault|intake|compiler|librarian|research|retrieval|adapter-|evaluation)/",
      },
    },

    // ── Universal: no circular dependencies ────────────────────────────────
    {
      name: "no-circular",
      comment: "Circular dependencies are forbidden in all rings.",
      severity: "error",
      from: {},
      to: {
        circular: true,
      },
    },

    // ── Universal: no orphan modules ───────────────────────────────────────
    {
      name: "no-orphans",
      comment: "Every module must be reachable from the package entry point.",
      severity: "warn",
      from: {
        orphan: true,
        pathNot: [
          "\\.d\\.ts$",
          "vitest\\.config\\.ts$",
          "__tests__",
          "\\.test\\.ts$",
          "\\.spec\\.ts$",
        ],
      },
      to: {},
    },
  ],

  options: {
    doNotFollow: {
      path: "node_modules",
    },
    exclude: {
      path: "vitest\\.config\\.ts$|eslint\\.config\\.mjs$",
    },
    tsPreCompilationDeps: true,
    moduleSystems: ["es6"],
    prefix: "${workspaceRoot}/",
    tsConfig: {
      fileName: "tsconfig.base.json",
    },
    reporterOptions: {
      dot: {
        collapsePattern: "node_modules/[^/]+",
      },
      text: {
        highlightFocused: true,
      },
    },
  },
};
