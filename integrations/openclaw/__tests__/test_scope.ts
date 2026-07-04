/**
 * Unit tests for OpenClaw scope routing and session-id handling (#3555).
 *
 * Covers:
 * - glob scope routing (matchGlob + routeFileToScope edge cases)
 * - `open_claw_` session-id prefixing (cogneeSessionId)
 * - session-id sanitization edge cases
 * - agent-id normalization used by multi-scope routing
 */
import {
  matchGlob,
  routeFileToScope,
  cogneeSessionId,
  normalizeAgentId,
  datasetNameForScope,
  isMultiScopeEnabled,
} from "../src/scope";
import type { CogneePluginConfig, MemoryScope, ScopeRoute } from "../src/types";

function baseCfg(overrides: Partial<CogneePluginConfig> = {}): Required<CogneePluginConfig> {
  return {
    baseUrl: "http://test",
    apiKey: "key",
    username: "",
    password: "",
    datasetName: "test",
    companyDataset: "",
    userDatasetPrefix: "",
    agentDatasetPrefix: "",
    agentDatasetTemplate: "",
    userId: "",
    agentId: "default",
    recallScopes: ["agent", "user", "company"] as MemoryScope[],
    defaultWriteScope: "agent" as MemoryScope,
    scopeRouting: [],
    perAgentMemory: false,
    enableSessions: true,
    persistSessionsAfterEnd: true,
    searchPrompt: "",
    searchType: "FEELING_LUCKY",
    deleteMode: "soft",
    maxResults: 6,
    minScore: 0,
    maxTokens: 512,
    autoRecall: true,
    autoIndex: true,
    autoCognify: true,
    autoMemify: false,
    improveOnSessionEnd: true,
    requestTimeoutMs: 30_000,
    ingestionTimeoutMs: 300_000,
    ...overrides,
  } as Required<CogneePluginConfig>;
}

// ---------------------------------------------------------------------------
// matchGlob — additional edge cases beyond test_syncFiles.ts
// ---------------------------------------------------------------------------

describe("matchGlob (edge cases)", () => {
  it("matches ** at the end of a pattern (any remaining depth)", () => {
    expect(matchGlob("memory/company/**", "memory/company/foo.md")).toBe(true);
    expect(matchGlob("memory/company/**", "memory/company/sub/deep/foo.md")).toBe(true);
    expect(matchGlob("memory/company/**", "memory/company")).toBe(false);
  });

  it("does not let * cross path segments", () => {
    expect(matchGlob("a/*/c", "a/b/c")).toBe(true);
    expect(matchGlob("a/*/c", "a/b/d/c")).toBe(false);
  });

  it("supports negated character classes", () => {
    expect(matchGlob("memory/[!x].md", "memory/a.md")).toBe(true);
    expect(matchGlob("memory/[!x].md", "memory/x.md")).toBe(false);
  });

  it("escapes regex metacharacters in literal path segments", () => {
    expect(matchGlob("memory/file.name.md", "memory/file.name.md")).toBe(true);
    expect(matchGlob("memory/file.name.md", "memory/fileXname.md")).toBe(false);
  });

  it("normalizes backslashes in both pattern and path", () => {
    expect(matchGlob("memory\\user\\**", "memory/user/prefs.md")).toBe(true);
    expect(matchGlob("memory/user/**", "memory\\user\\prefs.md")).toBe(true);
  });

  it("requires a full-path match (anchors)", () => {
    expect(matchGlob("foo.md", "dir/foo.md")).toBe(false);
    expect(matchGlob("**/foo.md", "dir/foo.md")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// routeFileToScope — first-match wins and defaults
// ---------------------------------------------------------------------------

describe("routeFileToScope (edge cases)", () => {
  it("uses the first matching rule when patterns overlap", () => {
    const routes: ScopeRoute[] = [
      { pattern: "memory/**", scope: "agent" },
      { pattern: "memory/company/**", scope: "company" },
    ];
    // Broader rule is listed first, so company files stay on agent scope.
    expect(routeFileToScope("memory/company/policy.md", routes, "user")).toBe("agent");
  });

  it("prefers a more specific earlier rule over a later broad one", () => {
    const routes: ScopeRoute[] = [
      { pattern: "memory/company/**", scope: "company" },
      { pattern: "memory/**", scope: "agent" },
    ];
    expect(routeFileToScope("memory/company/policy.md", routes, "user")).toBe("company");
    expect(routeFileToScope("memory/tools.md", routes, "user")).toBe("agent");
  });

  it("returns defaultScope when routes are empty", () => {
    expect(routeFileToScope("memory/company/x.md", [], "user")).toBe("user");
  });

  it("normalizes Windows separators before matching", () => {
    const routes: ScopeRoute[] = [{ pattern: "memory/user/**", scope: "user" }];
    expect(routeFileToScope("memory\\user\\prefs.md", routes, "agent")).toBe("user");
  });

  it("does not partially match a non-glob prefix", () => {
    const routes: ScopeRoute[] = [{ pattern: "memory/company", scope: "company" }];
    expect(routeFileToScope("memory/company/policy.md", routes, "agent")).toBe("agent");
    expect(routeFileToScope("memory/company", routes, "agent")).toBe("company");
  });
});

// ---------------------------------------------------------------------------
// cogneeSessionId — open_claw_ prefix + sanitization
// ---------------------------------------------------------------------------

describe("cogneeSessionId", () => {
  it("prefixes a clean session id with open_claw_", () => {
    expect(cogneeSessionId("abc-123")).toBe("open_claw_abc-123");
    expect(cogneeSessionId("session_1")).toBe("open_claw_session_1");
    expect(cogneeSessionId("sess.ion")).toBe("open_claw_sess.ion");
  });

  it("returns empty string for missing or blank input", () => {
    expect(cogneeSessionId(undefined)).toBe("");
    expect(cogneeSessionId("")).toBe("");
    expect(cogneeSessionId("   ")).toBe("");
  });

  it("trims surrounding whitespace before sanitizing", () => {
    expect(cogneeSessionId("  chat-42  ")).toBe("open_claw_chat-42");
  });

  it("replaces disallowed characters with underscores", () => {
    expect(cogneeSessionId("session:123")).toBe("open_claw_session_123");
    expect(cogneeSessionId("session/id")).toBe("open_claw_session_id");
    expect(cogneeSessionId("a b c")).toBe("open_claw_a_b_c");
    expect(cogneeSessionId("user@host")).toBe("open_claw_user_host");
  });

  it("strips leading and trailing dots and underscores after sanitization", () => {
    expect(cogneeSessionId("...dots...")).toBe("open_claw_dots");
    expect(cogneeSessionId("___foo___")).toBe("open_claw_foo");
    expect(cogneeSessionId("._mixed_.")).toBe("open_claw_mixed");
  });

  it("returns empty when sanitization leaves nothing", () => {
    expect(cogneeSessionId("!!!")).toBe("");
    expect(cogneeSessionId("...")).toBe("");
    expect(cogneeSessionId("___")).toBe("");
  });

  it("caps the sanitized native id at 120 characters", () => {
    const longId = "a".repeat(200);
    const result = cogneeSessionId(longId);
    expect(result.startsWith("open_claw_")).toBe(true);
    expect(result.slice("open_claw_".length).length).toBe(120);
    expect(result.length).toBe("open_claw_".length + 120);
  });

  it("preserves alphanumerics, hyphen, underscore, and dot", () => {
    expect(cogneeSessionId("A-z_0.9")).toBe("open_claw_A-z_0.9");
  });

  it("is stable for the same input", () => {
    const a = cogneeSessionId("gateway/session#1");
    const b = cogneeSessionId("gateway/session#1");
    expect(a).toBe(b);
    expect(a).toBe("open_claw_gateway_session_1");
  });
});

// ---------------------------------------------------------------------------
// normalizeAgentId — keeps startup seed and runtime hooks aligned
// ---------------------------------------------------------------------------

describe("normalizeAgentId", () => {
  it("lowercases a provided agent id", () => {
    expect(normalizeAgentId("William", baseCfg())).toBe("william");
  });

  it("falls back to cfg.agentId when runtime id is missing", () => {
    expect(normalizeAgentId(undefined, baseCfg({ agentId: "Coder" }))).toBe("coder");
    expect(normalizeAgentId("  ", baseCfg({ agentId: "Coder" }))).toBe("coder");
  });

  it("falls back to default when both are empty", () => {
    expect(normalizeAgentId(undefined, baseCfg({ agentId: "" }))).toBe("default");
  });
});

// ---------------------------------------------------------------------------
// datasetNameForScope — perAgentMemory lowercasing edge cases
// ---------------------------------------------------------------------------

describe("datasetNameForScope (perAgentMemory)", () => {
  it("lowercases agent ids only when perAgentMemory is enabled", () => {
    const perAgent = baseCfg({
      agentDatasetPrefix: "proj-agent",
      agentId: "William",
      perAgentMemory: true,
    });
    expect(datasetNameForScope("agent", perAgent)).toBe("proj-agent-william");
    expect(datasetNameForScope("agent", perAgent, "Research")).toBe("proj-agent-research");

    const singleAgent = baseCfg({
      agentDatasetPrefix: "proj-agent",
      agentId: "William",
      perAgentMemory: false,
    });
    // Preserve exact casing for non-per-agent installs (no orphaning on upgrade).
    expect(datasetNameForScope("agent", singleAgent)).toBe("proj-agent-William");
    expect(datasetNameForScope("agent", singleAgent, "Research")).toBe("proj-agent-Research");
  });
});

describe("isMultiScopeEnabled", () => {
  it("returns false for an empty multi-scope config", () => {
    expect(isMultiScopeEnabled(baseCfg())).toBe(false);
  });
});
