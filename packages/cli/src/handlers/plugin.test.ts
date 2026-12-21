import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { vol } from "memfs";
import { dirname } from "node:path";
import type { RegistryItem } from "@seedr/shared";

const PROJECT_A = "/project-a";

// Mock fs/promises with memfs
vi.mock("node:fs/promises", async () => {
  const memfs = await import("memfs");
  return memfs.fs.promises;
});

const execFileMock = vi.fn((_cmd: string, _args: string[], cb: (err: Error | null) => void) => cb(null));
vi.mock("node:child_process", () => ({
  execFile: (...args: unknown[]) => execFileMock(...(args as [string, string[], (err: Error | null) => void])),
}));

// Mock the registry module
vi.mock("../config/registry.js", () => ({
  getItem: vi.fn(async () => undefined),
  getItemSourcePath: vi.fn(() => null),
  fetchItemToDestination: vi.fn(),
  fetchItemFile: vi.fn(),
}));

// Mock homedir
vi.mock("node:os", () => ({
  homedir: () => "/home/testuser",
}));

const HOME = "/home/testuser";
const PLUGINS_DIR = `${HOME}/.claude/plugins`;
const CACHE_DIR = `${PLUGINS_DIR}/cache`;
const INSTALLED_PATH = `${PLUGINS_DIR}/installed_plugins.json`;
const KNOWN_MARKETPLACES_PATH = `${PLUGINS_DIR}/known_marketplaces.json`;
const MARKETPLACES_DIR = `${PLUGINS_DIR}/marketplaces`;
const PROJECT = "/my/project";
const PROJECT_SETTINGS = `${PROJECT}/.claude/settings.json`;
const SHA = "0123456789abcdef0123456789abcdef01234567";
const ISO_DATE = "2025-01-01T00:00:00.000Z";
const MARKETPLACE = "marketplace";
const CLAUDE_PLUGIN_MANIFEST = ".claude-plugin/plugin.json";
const OFFICIAL = "claude-plugins-official";
const COPILOT_SETTINGS = `${HOME}/.copilot/settings.json`;
const COPILOT_PLUGINS_DIR = `${HOME}/.copilot/installed-plugins`;
const COPILOT_HOOKS = `${HOME}/.copilot/hooks/my-plugin/hooks.json`;
const COPILOT_CACHE_PATH = `${COPILOT_PLUGINS_DIR}/${MARKETPLACE}/my-plugin`;
const CODEX_CONFIG = `${HOME}/.codex/config.toml`;
const CODEX_CACHE_DIR = `${HOME}/.codex/plugins/cache`;
const OPENCODE_PROJECT_CONFIG = `${PROJECT}/opencode.json`;
const ANTIGRAVITY_MANIFEST = `${HOME}/.gemini/config/import_manifest.json`;
const ANTIGRAVITY_PLUGINS_DIR = `${HOME}/.gemini/config/plugins`;
/** Where a local registry checkout keeps the fixture plugin's own copy. */
const LOCAL_SOURCE = "/registry/plugins/my-plugin";

interface EntryOverrides {
  scope?: "project" | "user" | "local";
  projectPath?: string;
  installPath?: string;
}

function entry(overrides: EntryOverrides = {}) {
  return {
    scope: "project",
    projectPath: PROJECT,
    installPath: `${CACHE_DIR}/${MARKETPLACE}/my-plugin/1.0.0`,
    version: "1.0.0",
    installedAt: ISO_DATE,
    lastUpdated: ISO_DATE,
    gitCommitSha: "",
    ...overrides,
  };
}

function writeInstalled(plugins: Record<string, unknown[]>): void {
  vol.mkdirSync(PLUGINS_DIR, { recursive: true });
  vol.writeFileSync(INSTALLED_PATH, JSON.stringify({ version: 2, plugins }));
}

function writeProjectSettings(settings: unknown, projectPath = PROJECT): void {
  vol.mkdirSync(`${projectPath}/.claude`, { recursive: true });
  vol.writeFileSync(`${projectPath}/.claude/settings.json`, JSON.stringify(settings));
}

// Inferred from JSON.parse on purpose: fixtures are free-form documents.
function readJsonFile(path: string) {
  return JSON.parse(vol.readFileSync(path, "utf-8") as string);
}

function pluginItem(overrides: Partial<RegistryItem> = {}): RegistryItem {
  return {
    slug: "my-plugin",
    name: "My Plugin",
    type: "plugin",
    description: "A plugin",
    compatibility: ["claude"],
    sourceType: "community",
    externalUrl: "https://github.com/owner/my-plugin",
    marketplace: MARKETPLACE,
    sourceRevision: SHA,
    ...overrides,
  };
}

/** Make the mocked download produce a plugin.json with the given identity. */
async function serveDownload(pluginJson: Record<string, unknown> | string): Promise<void> {
  const { fetchItemToDestination } = await import("../config/registry.js");
  vi.mocked(fetchItemToDestination).mockImplementation(async (_item: RegistryItem, dest: string) => {
    vol.mkdirSync(`${dest}/.claude-plugin`, { recursive: true });
    vol.writeFileSync(`${dest}/.claude-plugin/plugin.json`, typeof pluginJson === "string" ? pluginJson : JSON.stringify(pluginJson));
    vol.writeFileSync(`${dest}/README.md`, "readme");
    return { sourceRevision: SHA, contentDigest: "f".repeat(64), files: [CLAUDE_PLUGIN_MANIFEST, "README.md"] };
  });
}

/** Writes ~/.copilot/hooks/my-plugin/hooks.json with one preToolUse command. */
function writeHooksFile(bash: string): void {
  vol.mkdirSync(dirname(COPILOT_HOOKS), { recursive: true });
  vol.writeFileSync(COPILOT_HOOKS, JSON.stringify({ version: 1, hooks: { preToolUse: [{ type: "command", bash }] } }));
}

/** Like `serveDownload`, plus the `hooks/hooks-copilot.json` a plugin ships for Copilot. */
async function serveDownloadWithCopilotHooks(): Promise<void> {
  const { fetchItemToDestination } = await import("../config/registry.js");
  vi.mocked(fetchItemToDestination).mockImplementation(async (_item: RegistryItem, dest: string) => {
    vol.mkdirSync(`${dest}/.claude-plugin`, { recursive: true });
    vol.writeFileSync(`${dest}/.claude-plugin/plugin.json`, JSON.stringify({ name: "my-plugin", version: "2.1.0" }));
    vol.mkdirSync(`${dest}/hooks`, { recursive: true });
    vol.writeFileSync(
      `${dest}/hooks/hooks-copilot.json`,
      JSON.stringify({
        version: 1,
        hooks: { preToolUse: [{ type: "command", bash: 'python3 "${PLUGIN_ROOT}/hooks/guard.py" copilot', timeoutSec: 10 }] },
      })
    );
    vol.writeFileSync(`${dest}/README.md`, "readme");
    return { sourceRevision: SHA, contentDigest: "f".repeat(64), files: [CLAUDE_PLUGIN_MANIFEST, "README.md"] };
  });
}

function cacheTempEntries(): string[] {
  const tmp = `${CACHE_DIR}/.tmp`;
  return vol.existsSync(tmp) ? (vol.readdirSync(tmp) as string[]) : [];
}

describe("plugin handler", () => {
  beforeEach(() => {
    vol.reset();
    vol.mkdirSync(KNOWN_MARKETPLACES_PATH.replace("/known_marketplaces.json", ""), { recursive: true });
    vol.writeFileSync(KNOWN_MARKETPLACES_PATH, JSON.stringify({ [MARKETPLACE]: { source: { source: "github", repo: "owner/my-plugin" }, installLocation: `${MARKETPLACES_DIR}/${MARKETPLACE}`, lastUpdated: ISO_DATE } }));
  });

  afterEach(() => {
    vol.reset();
    vi.resetAllMocks();
  });

  describe("installPlugin", () => {
    it("copies verified content into the cache, records the revision and enables the plugin", async () => {
      await serveDownload({ name: "my-plugin", version: "2.1.0" });
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem(), ["claude"], "project", "copy", true, PROJECT);

      const cachePath = `${CACHE_DIR}/${MARKETPLACE}/my-plugin/2.1.0`;
      expect(results[0]).toEqual({ agent: "claude", success: true, path: cachePath, version: "2.1.0" });
      expect(vol.readFileSync(`${cachePath}/README.md`, "utf-8")).toBe("readme");
      const registry = readJsonFile(INSTALLED_PATH);
      expect(registry.version).toBe(2);
      expect(registry.plugins["my-plugin@marketplace"]).toHaveLength(1);
      expect(registry.plugins["my-plugin@marketplace"][0]).toMatchObject({ scope: "project", projectPath: PROJECT, installPath: cachePath, version: "2.1.0", gitCommitSha: SHA });
      expect(readJsonFile(PROJECT_SETTINGS).enabledPlugins["my-plugin@marketplace"]).toBe(true);
      expect(cacheTempEntries()).toEqual([]);
    });

    it("installs into Copilot's own store without touching Claude's", async () => {
      await serveDownload({ name: "my-plugin", version: "2.1.0" });
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem(), ["copilot"], "project", "copy", true, PROJECT);

      const cachePath = `${COPILOT_PLUGINS_DIR}/${MARKETPLACE}/my-plugin`;
      expect(results[0]).toEqual({ agent: "copilot", success: true, path: cachePath, version: "2.1.0" });
      expect(vol.readFileSync(`${cachePath}/README.md`, "utf-8")).toBe("readme");
      const settings = readJsonFile(COPILOT_SETTINGS);
      expect(settings.enabledPlugins["my-plugin@marketplace"]).toBe(true);
      // The downloaded tree is the marketplace, not the upstream repository:
      // Copilot validates a fetched marketplace whole, and the Anthropic
      // marketplaces every mirrored item names fail that validation, so a
      // `github` source here installs nothing and reports nothing.
      expect(settings.extraKnownMarketplaces[MARKETPLACE]).toEqual({ source: { source: "directory", path: cachePath } });
      const selfMarketplace = readJsonFile(`${cachePath}/.claude-plugin/marketplace.json`);
      expect(selfMarketplace.name).toBe(MARKETPLACE);
      expect(selfMarketplace.plugins).toEqual([expect.objectContaining({ name: "my-plugin", source: "./" })]);
      expect(vol.existsSync(INSTALLED_PATH)).toBe(false);
      expect(vol.existsSync(CACHE_DIR)).toBe(false);
    });

    // Copilot runs a plugin's own hooks, so a copy in ~/.copilot/hooks/ would
    // run each hook a second time.
    it("plants no copy of a plugin's Copilot hooks", async () => {
      await serveDownloadWithCopilotHooks();
      const { installPlugin } = await import("./plugin.js");

      await installPlugin(pluginItem(), ["copilot"], "project", "copy", true, PROJECT);

      expect(vol.existsSync(COPILOT_HOOKS)).toBe(false);
    });

    it("removes the hooks copy that an earlier seedr planted", async () => {
      await serveDownloadWithCopilotHooks();
      const { installPlugin } = await import("./plugin.js");
      writeHooksFile(`python3 "${COPILOT_CACHE_PATH}/hooks/guard.py" copilot`);

      await installPlugin(pluginItem(), ["copilot"], "project", "copy", true, PROJECT);

      expect(vol.existsSync(COPILOT_HOOKS)).toBe(false);
    });

    it("keeps a hooks file that does not point into the plugin's tree", async () => {
      await serveDownloadWithCopilotHooks();
      const { installPlugin, uninstallPlugin } = await import("./plugin.js");
      writeHooksFile("bash /home/me/my-own-hook.sh");

      await installPlugin(pluginItem(), ["copilot"], "project", "copy", true, PROJECT);
      expect(await uninstallPlugin("my-plugin", "copilot", "project", PROJECT)).toBe(true);

      expect(vol.existsSync(COPILOT_HOOKS)).toBe(true);
    });

    // A hooks.json outliving its tree runs a script that is no longer there,
    // and Copilot reports a failing preToolUse as a denial of every tool call.
    it("takes an earlier seedr's hooks copy away with the plugin", async () => {
      await serveDownloadWithCopilotHooks();
      const { installPlugin, uninstallPlugin } = await import("./plugin.js");
      await installPlugin(pluginItem(), ["copilot"], "project", "copy", true, PROJECT);
      writeHooksFile(`python3 "${COPILOT_CACHE_PATH}/hooks/guard.py" copilot`);

      expect(await uninstallPlugin("my-plugin", "copilot", "project", PROJECT)).toBe(true);

      expect(vol.existsSync(COPILOT_HOOKS)).toBe(false);
    });

    it.each([
      ["name", "../../x"],
      ["name", "/etc"],
      ["name", "C:\\x"],
      ["name", "a/b"],
      ["name", ".."],
      ["name", "-rf"],
      ["name", "bad\u0000name"],
      ["name", "a".repeat(101)],
      ["version", "../../x"],
      ["version", "/etc"],
      ["version", "a/b"],
      ["version", ".."],
      ["version", "-rf"],
      ["version", "1.0\n0"],
      ["version", "v".repeat(101)],
    ])("refuses a malicious plugin.json %s %j and writes nothing outside the staging dir", async (field, value) => {
      await serveDownload({ name: "my-plugin", version: "1.0.0", [field]: value });
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem(), ["claude"], "project", "copy", true, PROJECT);

      expect(results[0]?.success).toBe(false);
      expect(results[0]?.error).toMatch(new RegExp(`plugin ${field}`));
      expect(vol.existsSync(INSTALLED_PATH)).toBe(false);
      expect(vol.existsSync(PROJECT_SETTINGS)).toBe(false);
      expect(vol.existsSync("/etc")).toBe(false);
      expect(vol.existsSync("/x")).toBe(false);
      expect(cacheTempEntries()).toEqual([]);
      const cacheEntries = vol.existsSync(CACHE_DIR) ? (vol.readdirSync(CACHE_DIR) as string[]) : [];
      expect(cacheEntries.filter((name) => name !== ".tmp")).toEqual([]);
    });

    it.each(["../../x", "/etc", "a/b", "..", "-rf", "C:\\x", "mar ket"])("refuses a malicious marketplace %j before downloading", async (marketplace) => {
      await serveDownload({ name: "my-plugin" });
      const { installPlugin } = await import("./plugin.js");
      const { fetchItemToDestination } = await import("../config/registry.js");

      const results = await installPlugin(pluginItem({ marketplace }), ["claude"], "project", "copy", true, PROJECT);

      expect(results[0]?.success).toBe(false);
      expect(results[0]?.error).toMatch(/plugin marketplace/);
      expect(fetchItemToDestination).not.toHaveBeenCalled();
      expect(vol.existsSync(CACHE_DIR)).toBe(false);
    });

    it("falls back to the author name as marketplace and validates it too", async () => {
      await serveDownload({ name: "my-plugin" });
      const { installPlugin } = await import("./plugin.js");
      const item = pluginItem({ marketplace: undefined, author: { name: "../escape" } });
      const results = await installPlugin(item, ["claude"], "project", "copy", true, PROJECT);
      expect(results[0]?.error).toMatch(/Unsafe plugin marketplace/);
    });

    it.each([
      ["a.b", "1.0.0"],
      ["my-plugin", "1.0.0-beta.1"],
      ["Plugin_1", "v2"],
    ])("accepts the boundary identity %s@%s", async (name, version) => {
      await serveDownload({ name, version });
      const { installPlugin } = await import("./plugin.js");
      const results = await installPlugin(pluginItem(), ["claude"], "project", "copy", true, PROJECT);
      expect(results[0]?.success).toBe(true);
      expect(results[0]?.path).toBe(`${CACHE_DIR}/${MARKETPLACE}/${name}/${version}`);
    });

    it("defaults name and version when plugin.json omits them", async () => {
      await serveDownload({});
      const { installPlugin } = await import("./plugin.js");
      const results = await installPlugin(pluginItem(), ["claude"], "project", "copy", true, PROJECT);
      expect(results[0]?.path).toBe(`${CACHE_DIR}/${MARKETPLACE}/my-plugin/1.0.0`);
    });

    it("refuses a cache path whose parent is a symlink escaping the cache root", async () => {
      await serveDownload({ name: "my-plugin", version: "1.0.0" });
      vol.mkdirSync(CACHE_DIR, { recursive: true });
      vol.mkdirSync("/outside", { recursive: true });
      vol.symlinkSync("/outside", `${CACHE_DIR}/${MARKETPLACE}`);
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem(), ["claude"], "project", "copy", true, PROJECT);

      expect(results[0]?.success).toBe(false);
      expect(results[0]?.error).toMatch(/Refusing path outside .*cache/);
      expect(vol.readdirSync("/outside")).toEqual([]);
      expect(vol.existsSync(INSTALLED_PATH)).toBe(false);
    });

    it("refuses to overwrite an existing cache directory without force", async () => {
      await serveDownload({ name: "my-plugin", version: "1.0.0" });
      vol.mkdirSync(`${CACHE_DIR}/${MARKETPLACE}/my-plugin/1.0.0`, { recursive: true });
      vol.writeFileSync(`${CACHE_DIR}/${MARKETPLACE}/my-plugin/1.0.0/keep`, "keep");
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem(), ["claude"], "project", "copy", false, PROJECT);

      expect(results[0]?.error).toMatch(/already exists; pass --force/);
      expect(vol.existsSync(`${CACHE_DIR}/${MARKETPLACE}/my-plugin/1.0.0/keep`)).toBe(true);
      expect(cacheTempEntries()).toEqual([]);
    });

    it("fails when no source revision can be recorded (never an empty gitCommitSha)", async () => {
      const { fetchItemToDestination } = await import("../config/registry.js");
      vi.mocked(fetchItemToDestination).mockImplementation(async (_item: RegistryItem, dest: string) => {
        vol.mkdirSync(`${dest}/.claude-plugin`, { recursive: true });
        vol.writeFileSync(`${dest}/.claude-plugin/plugin.json`, "{}");
        return { sourceRevision: null, contentDigest: null, files: [] };
      });
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem({ sourceRevision: undefined }), ["claude"], "project", "copy", true, PROJECT);

      expect(results[0]?.error).toMatch(/Cannot record a source revision for "my-plugin"/);
      expect(vol.existsSync(INSTALLED_PATH)).toBe(false);
    });

    it("uses pluginSource.sha for a locally sourced plugin", async () => {
      const { getItemSourcePath } = await import("../config/registry.js");
      vi.mocked(getItemSourcePath).mockReturnValue(LOCAL_SOURCE);
      vol.mkdirSync(`${LOCAL_SOURCE}/.claude-plugin`, { recursive: true });
      vol.writeFileSync(`${LOCAL_SOURCE}/.claude-plugin/plugin.json`, JSON.stringify({ name: "my-plugin", version: "3.0.0" }));
      const { installPlugin } = await import("./plugin.js");
      const item = pluginItem({ sourceType: "seedr", sourceRevision: undefined, pluginSource: { kind: "github", url: "https://github.com/owner/my-plugin", sha: SHA } });

      const results = await installPlugin(item, ["claude"], "user", "copy", true, PROJECT);

      expect(results[0]?.success).toBe(true);
      const registry = readJsonFile(INSTALLED_PATH);
      expect(registry.plugins["my-plugin@marketplace"][0]).toMatchObject({ scope: "user", gitCommitSha: SHA, version: "3.0.0" });
      expect(registry.plugins["my-plugin@marketplace"][0].projectPath).toBeUndefined();
      expect(readJsonFile(`${HOME}/.claude/settings.json`).enabledPlugins["my-plugin@marketplace"]).toBe(true);
    });

    it("replaces the entry for the same scope and project, keeping others", async () => {
      await serveDownload({ name: "my-plugin", version: "1.0.0" });
      writeInstalled({ "my-plugin@marketplace": [entry({ projectPath: "/other" }), entry()] });
      const { installPlugin } = await import("./plugin.js");

      await installPlugin(pluginItem(), ["claude"], "project", "copy", true, PROJECT);

      const entries = readJsonFile(INSTALLED_PATH).plugins["my-plugin@marketplace"];
      expect(entries).toHaveLength(2);
      expect(entries.map((e: { projectPath: string }) => e.projectPath)).toEqual(["/other", PROJECT]);
      expect(entries[1].gitCommitSha).toBe(SHA);
    });
  });

  describe("marketplace registration", () => {
    it("clones the marketplace into a contained directory and records it", async () => {
      await serveDownload({ name: "my-plugin" });
      vol.writeFileSync(KNOWN_MARKETPLACES_PATH, "{}");
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem({ marketplace: OFFICIAL, externalUrl: `https://github.com/anthropics/${OFFICIAL}/tree/main/plugins/x` }), ["claude"], "project", "copy", true, PROJECT);

      expect(results[0]?.success).toBe(true);
      expect(execFileMock).toHaveBeenCalledTimes(1);
      expect(execFileMock.mock.calls[0]![0]).toBe("git");
      expect(execFileMock.mock.calls[0]![1]).toEqual(["clone", "--depth", "1", `https://github.com/anthropics/${OFFICIAL}.git`, `${MARKETPLACES_DIR}/${OFFICIAL}`]);
      expect(readJsonFile(KNOWN_MARKETPLACES_PATH)[OFFICIAL]).toMatchObject({ source: { source: "github", repo: `anthropics/${OFFICIAL}` }, installLocation: `${MARKETPLACES_DIR}/${OFFICIAL}` });
    });

    it("prefers the pinned marketplaceRef url and skips the clone when the directory exists", async () => {
      await serveDownload({ name: "my-plugin" });
      vol.writeFileSync(KNOWN_MARKETPLACES_PATH, "{}");
      vol.mkdirSync(`${MARKETPLACES_DIR}/${MARKETPLACE}`, { recursive: true });
      const { installPlugin } = await import("./plugin.js");

      await installPlugin(pluginItem({ marketplaceRef: { name: MARKETPLACE, url: "https://github.com/pinned/repo.git", sha: SHA } }), ["claude"], "project", "copy", true, PROJECT);

      expect(execFileMock).not.toHaveBeenCalled();
      expect(readJsonFile(KNOWN_MARKETPLACES_PATH)[MARKETPLACE].source.repo).toBe("pinned/repo");
    });

    it.each([
      "https://github.com/../evil",
      "https://github.com/owner/..",
      "https://gitlab.com/owner/repo",
      "https://github.com/owner",
      "https://github.com/ow ner/repo",
    ])("never clones from %s", async (url) => {
      await serveDownload({ name: "my-plugin" });
      vol.writeFileSync(KNOWN_MARKETPLACES_PATH, "{}");
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem({ externalUrl: url }), ["claude"], "project", "copy", true, PROJECT);

      expect(results[0]?.success).toBe(true);
      expect(execFileMock).not.toHaveBeenCalled();
      expect(readJsonFile(KNOWN_MARKETPLACES_PATH)).toEqual({});
    });

    it("does not clone a marketplace that is already known", async () => {
      await serveDownload({ name: "my-plugin" });
      const { installPlugin } = await import("./plugin.js");
      await installPlugin(pluginItem(), ["claude"], "project", "copy", true, PROJECT);
      expect(execFileMock).not.toHaveBeenCalled();
    });
  });

  describe("rollback", () => {
    async function installAndExpectFailure(): Promise<string> {
      const { installPlugin } = await import("./plugin.js");
      const results = await installPlugin(pluginItem(), ["claude"], "project", "copy", true, PROJECT);
      expect(results[0]?.success).toBe(false);
      return results[0]!.error!;
    }

    it("removes the cache copy when installed_plugins.json cannot be written", async () => {
      await serveDownload({ name: "my-plugin", version: "1.0.0" });
      const json = await import("../utils/json.js");
      const writeSpy = vi.spyOn(json, "writeJson").mockImplementation(async (path: string) => {
        if (path === INSTALLED_PATH) throw new Error("disk full");
      });

      const error = await installAndExpectFailure();
      writeSpy.mockRestore();

      expect(error).toBe("disk full");
      expect(vol.existsSync(`${CACHE_DIR}/${MARKETPLACE}/my-plugin/1.0.0`)).toBe(false);
      expect(vol.existsSync(INSTALLED_PATH)).toBe(false);
      expect(vol.existsSync(PROJECT_SETTINGS)).toBe(false);
      expect(cacheTempEntries()).toEqual([]);
    });

    it("restores installed_plugins.json and removes the cache copy when settings.json cannot be written", async () => {
      await serveDownload({ name: "my-plugin", version: "1.0.0" });
      const previousRegistry = JSON.stringify({ version: 2, plugins: { "other@m": [entry()] } });
      vol.mkdirSync(PLUGINS_DIR, { recursive: true });
      vol.writeFileSync(INSTALLED_PATH, previousRegistry);
      writeProjectSettings({ existing: true });
      const fsp = await import("node:fs/promises");
      const originalRename = fsp.rename;
      const renameSpy = vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
        if (String(to) === PROJECT_SETTINGS) throw new Error("EACCES: settings locked");
        return originalRename.call(fsp, from, to);
      });

      const error = await installAndExpectFailure();
      renameSpy.mockRestore();

      expect(error).toMatch(/EACCES/);
      expect(vol.readFileSync(INSTALLED_PATH, "utf-8")).toBe(previousRegistry);
      expect(readJsonFile(PROJECT_SETTINGS)).toEqual({ existing: true });
      expect(vol.existsSync(`${CACHE_DIR}/${MARKETPLACE}/my-plugin/1.0.0`)).toBe(false);
      expect(cacheTempEntries()).toEqual([]);
    });

    it("leaves nothing behind when the download itself fails", async () => {
      const { fetchItemToDestination } = await import("../config/registry.js");
      vi.mocked(fetchItemToDestination).mockRejectedValue(new Error("Registry integrity error: boom"));

      const error = await installAndExpectFailure();

      expect(error).toMatch(/Registry integrity error/);
      expect(cacheTempEntries()).toEqual([]);
      expect(vol.existsSync(INSTALLED_PATH)).toBe(false);
    });

    it("reports an incomplete rollback instead of hiding it", async () => {
      await serveDownload({ name: "my-plugin", version: "1.0.0" });
      const json = await import("../utils/json.js");
      const writeSpy = vi.spyOn(json, "writeJson").mockRejectedValue(new Error("disk full"));
      const fsUtils = await import("../utils/fs.js");
      const originalRemove = fsUtils.removePathEntry;
      let cacheRemovals = 0;
      const removeSpy = vi.spyOn(fsUtils, "removePathEntry").mockImplementation(async (path: string) => {
        // The first call clears the destination before the move; the second is the rollback.
        if (path.includes("/cache/marketplace/") && ++cacheRemovals === 2) throw new Error("EBUSY");
        return originalRemove(path);
      });

      const error = await installAndExpectFailure();
      writeSpy.mockRestore();
      removeSpy.mockRestore();

      expect(error).toBe("disk full (rollback incomplete: EBUSY)");
    });
  });

  describe("uninstallPlugin", () => {
    it("should remove plugin from installed_plugins.json and settings.json", async () => {
      const { uninstallPlugin } = await import("./plugin.js");

      writeInstalled({ [`skill-creator@${OFFICIAL}`]: [entry({ installPath: `${CACHE_DIR}/${OFFICIAL}/skill-creator/1.0.0` })] });
      writeProjectSettings({ enabledPlugins: { [`skill-creator@${OFFICIAL}`]: true } });

      const result = await uninstallPlugin("skill-creator", "claude", "project", PROJECT);

      expect(result).toBe(true);
      expect(readJsonFile(INSTALLED_PATH).plugins[`skill-creator@${OFFICIAL}`]).toBeUndefined();
      expect(readJsonFile(PROJECT_SETTINGS).enabledPlugins[`skill-creator@${OFFICIAL}`]).toBeUndefined();
    });

    it("should only remove matching scope/projectPath entry and keep the shared cache", async () => {
      const { uninstallPlugin } = await import("./plugin.js");
      const installPath = `${CACHE_DIR}/${MARKETPLACE}/my-plugin/1.0.0`;
      vol.mkdirSync(installPath, { recursive: true });
      vol.writeFileSync(`${installPath}/f`, "f");
      writeInstalled({ "my-plugin@marketplace": [entry({ projectPath: PROJECT_A }), entry({ projectPath: "/project-b" })] });
      writeProjectSettings({ enabledPlugins: { "my-plugin@marketplace": true } }, PROJECT_A);

      const result = await uninstallPlugin("my-plugin", "claude", "project", PROJECT_A);

      expect(result).toBe(true);
      const registry = readJsonFile(INSTALLED_PATH);
      expect(registry.plugins["my-plugin@marketplace"]).toHaveLength(1);
      expect(registry.plugins["my-plugin@marketplace"][0].projectPath).toBe("/project-b");
      expect(vol.existsSync(`${installPath}/f`)).toBe(true);
    });

    it("removes the cache directory once no entry references it (item 39)", async () => {
      const { uninstallPlugin } = await import("./plugin.js");
      const installPath = `${CACHE_DIR}/${MARKETPLACE}/my-plugin/1.0.0`;
      vol.mkdirSync(installPath, { recursive: true });
      vol.writeFileSync(`${installPath}/f`, "f");
      writeInstalled({ "my-plugin@marketplace": [entry({ installPath })] });
      writeProjectSettings({ enabledPlugins: { "my-plugin@marketplace": true } });

      expect(await uninstallPlugin("my-plugin", "claude", "project", PROJECT)).toBe(true);

      expect(vol.existsSync(installPath)).toBe(false);
      expect(readJsonFile(INSTALLED_PATH).plugins["my-plugin@marketplace"]).toBeUndefined();
    });

    it("never removes an installPath outside the cache, even when unreferenced", async () => {
      const { uninstallPlugin } = await import("./plugin.js");
      vol.mkdirSync("/outside/victim", { recursive: true });
      vol.writeFileSync("/outside/victim/f", "f");
      vol.mkdirSync(CACHE_DIR, { recursive: true });
      vol.symlinkSync("/outside", `${CACHE_DIR}/escape`);
      writeInstalled({
        "a@m": [entry({ installPath: "/outside/victim" })],
        "b@m": [entry({ installPath: `${CACHE_DIR}/../../evil` })],
        "c@m": [entry({ installPath: `${CACHE_DIR}/escape/victim` })],
      });

      expect(await uninstallPlugin("a", "claude", "project", PROJECT)).toBe(true);
      expect(await uninstallPlugin("b", "claude", "project", PROJECT)).toBe(true);
      expect(await uninstallPlugin("c", "claude", "project", PROJECT)).toBe(true);

      expect(vol.existsSync("/outside/victim/f")).toBe(true);
    });

    it("matches the installed id exactly and never by prefix", async () => {
      const { uninstallPlugin } = await import("./plugin.js");
      writeInstalled({ "my-plugin-extra@marketplace": [entry()], "my-plugin@other": [entry()], "my-plugin@marketplace": [entry()] });
      writeProjectSettings({ enabledPlugins: { "my-plugin-extra@marketplace": true } });

      // Ambiguous without registry knowledge: two marketplaces carry "my-plugin"
      expect(await uninstallPlugin("my-plugin", "claude", "project", PROJECT)).toBe(false);
      expect(Object.keys(readJsonFile(INSTALLED_PATH).plugins)).toHaveLength(3);

      // With the registry item, the exact name@marketplace is removed
      const { getItem } = await import("../config/registry.js");
      vi.mocked(getItem).mockResolvedValue(pluginItem());
      expect(await uninstallPlugin("my-plugin", "claude", "project", PROJECT)).toBe(true);
      const plugins = readJsonFile(INSTALLED_PATH).plugins;
      expect(Object.keys(plugins).sort()).toEqual(["my-plugin-extra@marketplace", "my-plugin@other"]);
      expect(readJsonFile(PROJECT_SETTINGS).enabledPlugins["my-plugin-extra@marketplace"]).toBe(true);
    });

    it("returns false when the registry knows a different marketplace than the installed one", async () => {
      const { uninstallPlugin } = await import("./plugin.js");
      const { getItem } = await import("../config/registry.js");
      vi.mocked(getItem).mockResolvedValue(pluginItem({ marketplace: "elsewhere" }));
      writeInstalled({ "my-plugin@marketplace": [entry()] });
      expect(await uninstallPlugin("my-plugin", "claude", "project", PROJECT)).toBe(false);
    });

    it("returns false when no entry matches the scope", async () => {
      const { uninstallPlugin } = await import("./plugin.js");
      writeInstalled({ "my-plugin@marketplace": [entry({ scope: "user", projectPath: undefined })] });
      expect(await uninstallPlugin("my-plugin", "claude", "project", PROJECT)).toBe(false);
      expect(readJsonFile(INSTALLED_PATH).plugins["my-plugin@marketplace"]).toHaveLength(1);
    });

    it("should handle user having changed enabledPlugins to false", async () => {
      const { uninstallPlugin } = await import("./plugin.js");
      writeInstalled({ "disabled-plugin@marketplace": [entry()] });
      writeProjectSettings({ enabledPlugins: { "disabled-plugin@marketplace": false } });

      expect(await uninstallPlugin("disabled-plugin", "claude", "project", PROJECT)).toBe(true);
      expect(readJsonFile(PROJECT_SETTINGS).enabledPlugins["disabled-plugin@marketplace"]).toBeUndefined();
    });

    it("should return false for non-existent plugin slug or missing registry file", async () => {
      const { uninstallPlugin } = await import("./plugin.js");
      expect(await uninstallPlugin("non-existent", "claude", "project", PROJECT)).toBe(false);
      writeInstalled({});
      expect(await uninstallPlugin("non-existent", "claude", "project", PROJECT)).toBe(false);
    });

    it("should return false for non-claude tools", async () => {
      const { uninstallPlugin } = await import("./plugin.js");
      expect(await uninstallPlugin("any-plugin", "copilot", "project", PROJECT)).toBe(false);
    });

    it.each(["../x", "../../x", "/etc", "a/b", "a\\b", "", "%2e%2e", "ünï", "a".repeat(101)])("rejects invalid slug %j before reading anything", async (slug) => {
      const { uninstallPlugin } = await import("./plugin.js");
      writeInstalled({ "my-plugin@marketplace": [entry()] });
      await expect(uninstallPlugin(slug, "claude", "project", PROJECT)).rejects.toThrow(/Invalid plugin slug/);
      expect(readJsonFile(INSTALLED_PATH).plugins["my-plugin@marketplace"]).toHaveLength(1);
    });
  });

  describe("getInstalledPlugins", () => {
    it("should list plugins matching scope and project", async () => {
      const { getInstalledPlugins } = await import("./plugin.js");
      writeInstalled({ "plugin-a@marketplace": [entry({ installPath: "/cache/a" })], "plugin-b@marketplace": [entry({ installPath: "/cache/b" })] });

      expect(await getInstalledPlugins("claude", "project", PROJECT)).toEqual(["plugin-a", "plugin-b"]);
    });

    it("should return empty for no plugins", async () => {
      const { getInstalledPlugins } = await import("./plugin.js");
      writeInstalled({});
      expect(await getInstalledPlugins("claude", "project", PROJECT)).toEqual([]);
      expect(await getInstalledPlugins("copilot", "project", PROJECT)).toEqual([]);
    });

    it("should filter by scope correctly", async () => {
      const { getInstalledPlugins } = await import("./plugin.js");
      writeInstalled({
        "user-plugin@marketplace": [entry({ scope: "user", projectPath: undefined, installPath: "/cache/user-plugin" })],
        "project-plugin@marketplace": [entry({ installPath: "/cache/project-plugin" })],
      });

      expect(await getInstalledPlugins("claude", "project", PROJECT)).toEqual(["project-plugin"]);
      expect(await getInstalledPlugins("claude", "user")).toEqual(["user-plugin"]);
    });
  });

  describe("planPlugin", () => {
    it("describes the exact cache path, registry file, marketplace clone and settings key without writing", async () => {
      const { fetchItemFile } = await import("../config/registry.js");
      vi.mocked(fetchItemFile).mockResolvedValue(JSON.stringify({ name: "my-plugin", version: "4.0.0" }));
      vol.writeFileSync(KNOWN_MARKETPLACES_PATH, "{}");
      const { planPlugin } = await import("./plugin.js");

      const plan = await planPlugin(pluginItem(), ["claude"], "project", "copy", PROJECT);

      // Content first, then the marketplace it is filed under, then the records.
      expect(plan).toEqual([
        { agent: "claude", kind: "create", path: `${CACHE_DIR}/${MARKETPLACE}/my-plugin/4.0.0`, detail: "plugin files (digest-verified download)" },
        { agent: "claude", kind: "modify", path: KNOWN_MARKETPLACES_PATH, detail: 'marketplace "marketplace"' },
        { agent: "claude", kind: "create", path: `${MARKETPLACES_DIR}/${MARKETPLACE}`, detail: "git clone https://github.com/owner/my-plugin.git" },
        { agent: "claude", kind: "create", path: INSTALLED_PATH, detail: 'plugins["my-plugin@marketplace"] entry for project scope' },
        { agent: "claude", kind: "create", path: PROJECT_SETTINGS, detail: 'enabledPlugins["my-plugin@marketplace"] = true' },
      ]);
      expect(vol.existsSync(CACHE_DIR)).toBe(false);
      expect(vol.existsSync(INSTALLED_PATH)).toBe(false);
      expect(fetchItemFile).toHaveBeenCalledWith(pluginItem(), CLAUDE_PLUGIN_MANIFEST);
    });

    it("reads plugin.json from a local checkout and reports modifications of existing files", async () => {
      const { getItemSourcePath } = await import("../config/registry.js");
      vi.mocked(getItemSourcePath).mockReturnValue("/registry/plugins/my-plugin");
      vol.mkdirSync("/registry/plugins/my-plugin/.claude-plugin", { recursive: true });
      vol.writeFileSync("/registry/plugins/my-plugin/.claude-plugin/plugin.json", JSON.stringify({ version: "1.0.0" }));
      vol.mkdirSync(`${CACHE_DIR}/${MARKETPLACE}/my-plugin/1.0.0`, { recursive: true });
      writeInstalled({});
      const { planPlugin } = await import("./plugin.js");

      const plan = await planPlugin(pluginItem(), ["claude"], "project", "copy", PROJECT);

      expect(plan.map((change) => [change.kind, change.path])).toEqual([
        ["modify", `${CACHE_DIR}/${MARKETPLACE}/my-plugin/1.0.0`],
        ["modify", INSTALLED_PATH],
        ["create", PROJECT_SETTINGS],
      ]);
    });

    it("rejects unsafe identities for every agent", async () => {
      const { fetchItemFile } = await import("../config/registry.js");
      vi.mocked(fetchItemFile).mockResolvedValue(JSON.stringify({ name: "../evil" }));
      const { planPlugin } = await import("./plugin.js");
      await expect(planPlugin(pluginItem(), ["copilot"], "project", "copy", PROJECT)).rejects.toThrow(/Unsafe plugin name/);
      await expect(planPlugin(pluginItem(), ["claude"], "project", "copy", PROJECT)).rejects.toThrow(/Unsafe plugin name/);
    });
  });

  describe("pluginHandler", () => {
    it("should implement ContentHandler interface", async () => {
      const { pluginHandler } = await import("./plugin.js");

      expect(pluginHandler.type).toBe("plugin");
      expect(typeof pluginHandler.install).toBe("function");
      expect(typeof pluginHandler.uninstall).toBe("function");
      expect(typeof pluginHandler.listInstalled).toBe("function");
      expect(typeof pluginHandler.plan).toBe("function");
    });
  });
  // Each agent's plugin store has its own on-disk shape. These were verified by
  // installing a real plugin into an isolated HOME with each CLI and diffing
  // the result; the assertions below encode what each tool actually wrote.
  describe("per-agent stores", () => {
    /** A download carrying the agent's own manifest alongside the Claude one. */
    async function serveDownloadWith(extraManifest: string, pluginJson: Record<string, unknown>): Promise<void> {
      const { fetchItemToDestination } = await import("../config/registry.js");
      vi.mocked(fetchItemToDestination).mockImplementation(async (_item: RegistryItem, dest: string) => {
        vol.mkdirSync(`${dest}/.claude-plugin`, { recursive: true });
        vol.writeFileSync(`${dest}/.claude-plugin/plugin.json`, JSON.stringify({ name: "my-plugin", version: "0.0.1-claude" }));
        vol.mkdirSync(`${dest}/${extraManifest.split("/")[0]}`, { recursive: true });
        vol.writeFileSync(`${dest}/${extraManifest}`, JSON.stringify(pluginJson));
        vol.writeFileSync(`${dest}/README.md`, "readme");
        return { sourceRevision: SHA, contentDigest: "f".repeat(64), files: [extraManifest, "README.md"] };
      });
    }

    // Copilot reads `.github/plugin/marketplace.json` in preference to the
    // Claude one where a tree ships both — verified against ponytail, whose
    // copy registered under the name in that file and not the name seedr had
    // chosen, so `plugin@<seedr marketplace>` did not resolve at all.
    it("aligns Copilot's own marketplace manifest when the tree ships one", async () => {
      const { fetchItemToDestination } = await import("../config/registry.js");
      vi.mocked(fetchItemToDestination).mockImplementation(async (_item: RegistryItem, dest: string) => {
        vol.mkdirSync(`${dest}/.claude-plugin`, { recursive: true });
        vol.writeFileSync(`${dest}/.claude-plugin/plugin.json`, JSON.stringify({ name: "my-plugin", version: "2.1.0" }));
        vol.mkdirSync(`${dest}/.claude-plugin`, { recursive: true });
        vol.writeFileSync(`${dest}/.claude-plugin/marketplace.json`, JSON.stringify({ name: "upstream", plugins: [{ name: "my-plugin", source: "./" }] }));
        vol.mkdirSync(`${dest}/.github/plugin`, { recursive: true });
        vol.writeFileSync(
          `${dest}/.github/plugin/marketplace.json`,
          JSON.stringify({ name: "upstream", plugins: [{ name: "my-plugin", source: "./", skills: "skills/", hooks: "hooks/copilot-hooks.json" }] })
        );
        vol.writeFileSync(`${dest}/README.md`, "readme");
        return { sourceRevision: SHA, contentDigest: "f".repeat(64), files: [CLAUDE_PLUGIN_MANIFEST, "README.md"] };
      });
      const { installPlugin } = await import("./plugin.js");

      await installPlugin(pluginItem(), ["copilot"], "project", "copy", true, PROJECT);

      const cachePath = `${COPILOT_PLUGINS_DIR}/${MARKETPLACE}/my-plugin`;
      const copilotManifest = readJsonFile(`${cachePath}/.github/plugin/marketplace.json`);
      expect(copilotManifest.name).toBe(MARKETPLACE);
      // The per-plugin keys are what tell Copilot where the skills and hooks
      // are; aligning the name must not cost them.
      expect(copilotManifest.plugins).toEqual([{ name: "my-plugin", source: "./", skills: "skills/", hooks: "hooks/copilot-hooks.json" }]);
      expect(readJsonFile(`${cachePath}/.claude-plugin/marketplace.json`).name).toBe(MARKETPLACE);
    });

    it("does not invent a Copilot marketplace manifest for a tree without one", async () => {
      await serveDownload({ name: "my-plugin", version: "2.1.0" });
      const { installPlugin } = await import("./plugin.js");

      await installPlugin(pluginItem(), ["copilot"], "project", "copy", true, PROJECT);

      // Copilot falls back to the Claude manifest, and a second sparser file
      // would change which per-plugin keys it reads.
      const cachePath = `${COPILOT_PLUGINS_DIR}/${MARKETPLACE}/my-plugin`;
      expect(vol.existsSync(`${cachePath}/.github/plugin/marketplace.json`)).toBe(false);
      expect(readJsonFile(`${cachePath}/.claude-plugin/marketplace.json`).name).toBe(MARKETPLACE);
    });

    it("writes Codex marketplace and plugin tables into config.toml", async () => {
      await serveDownload({ name: "my-plugin", version: "2.1.0" });
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem(), ["codex"], "project", "copy", true, PROJECT);

      expect(results[0]?.success).toBe(true);
      // Real Codex cache entries are <marketplace>/<name>/<version> — dropping the
      // version segment writes a tree Codex does not look in.
      expect(results[0]?.path).toBe(`${CODEX_CACHE_DIR}/${MARKETPLACE}/my-plugin/2.1.0`);
      const toml = vol.readFileSync(CODEX_CONFIG, "utf-8") as string;
      expect(toml).toContain(`[marketplaces.${MARKETPLACE}]`);
      expect(toml).toContain('source_type = "git"');
      expect(toml).toContain('source = "https://github.com/owner/my-plugin.git"');
      expect(toml).toContain('[plugins."my-plugin@marketplace"]');
      expect(toml).toContain("enabled = true");
    });

    it("appends a git spec to OpenCode's plugin array and stages no tree", async () => {
      const { installPlugin } = await import("./plugin.js");
      const { fetchItemFile } = await import("../config/registry.js");
      vi.mocked(fetchItemFile).mockResolvedValue(JSON.stringify({ name: "my-plugin", version: "2.1.0" }));

      const results = await installPlugin(pluginItem(), ["opencode"], "project", "copy", true, PROJECT);

      expect(results[0]).toEqual({ agent: "opencode", success: true, path: "", version: "2.1.0" });
      const config = readJsonFile(OPENCODE_PROJECT_CONFIG);
      // The plugin's OWN repository, pinned — not the marketplace it is indexed in.
      expect(config.plugin).toEqual([`my-plugin@git+https://github.com/owner/my-plugin.git#${SHA}`]);
      expect(config.$schema).toBe("https://opencode.ai/config.json");
      // OpenCode resolves the module itself, so seedr writes no plugin tree.
      expect(vol.existsSync(CACHE_DIR)).toBe(false);
    });

    // Most marketplace entries point at a monorepo. Handing OpenCode that root
    // installs a different module entirely under this plugin's name.
    it("uses the plugin's own repository for OpenCode, never the marketplace it was indexed in", async () => {
      const { fetchItemFile } = await import("../config/registry.js");
      vi.mocked(fetchItemFile).mockResolvedValue(JSON.stringify({ name: "my-plugin", version: "2.1.0" }));
      const { installPlugin } = await import("./plugin.js");

      const item = pluginItem({
        marketplaceRef: { url: "https://github.com/anthropics/claude-plugins-official", sha: SHA },
        pluginSource: { kind: "url", url: "https://github.com/obra/real-plugin.git", sha: SHA },
      } as Partial<RegistryItem>);

      await installPlugin(item, ["opencode"], "project", "copy", true, PROJECT);

      const config = readJsonFile(OPENCODE_PROJECT_CONFIG);
      expect(config.plugin[0]).toContain("obra/real-plugin");
      expect(config.plugin[0]).not.toContain("claude-plugins-official");
    });

    // An npm-style git spec has no subpath, so a plugin that lives in a
    // subdirectory cannot be expressed at all — the repository root is a
    // different module, and installing it silently would be the worse answer.
    it("refuses an OpenCode install for a plugin that lives in a subdirectory", async () => {
      const { fetchItemFile } = await import("../config/registry.js");
      vi.mocked(fetchItemFile).mockResolvedValue(JSON.stringify({ name: "my-plugin", version: "2.1.0" }));
      const { installPlugin } = await import("./plugin.js");

      const item = pluginItem({
        pluginSource: { kind: "marketplace-path", path: "plugins/my-plugin", url: "https://github.com/owner/mono.git", sha: SHA },
      } as Partial<RegistryItem>);

      const results = await installPlugin(item, ["opencode"], "project", "copy", true, PROJECT);

      expect(results[0]?.success).toBe(false);
      expect(results[0]?.error).toMatch(/cannot name a subdirectory/);
      expect(vol.existsSync(OPENCODE_PROJECT_CONFIG)).toBe(false);
    });

    it("records an Antigravity import and copies the tree under ~/.gemini", async () => {
      await serveDownload({ name: "my-plugin", version: "2.1.0" });
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem(), ["antigravity"], "project", "copy", true, PROJECT);

      expect(results[0]?.path).toBe(`${ANTIGRAVITY_PLUGINS_DIR}/my-plugin`);
      expect(vol.readFileSync(`${ANTIGRAVITY_PLUGINS_DIR}/my-plugin/README.md`, "utf-8")).toBe("readme");
      const manifest = readJsonFile(ANTIGRAVITY_MANIFEST);
      expect(manifest.imports).toHaveLength(1);
      expect(manifest.imports[0]).toMatchObject({ name: "my-plugin", source: "seedr" });
    });

    // Antigravity discovers a plugin by a `plugin.json` at the tree ROOT.
    // `.claude-plugin/plugin.json` is a migration path (`agy plugin import
    // claude`), never a reader: `agy plugin validate` on a Claude-manifest-only
    // tree answers "missing plugin.json". Without this the install reported
    // success and Antigravity saw no plugin at all.
    it("writes a root plugin.json for Antigravity when the tree has none", async () => {
      await serveDownload({ name: "my-plugin", version: "2.1.0" });
      const { installPlugin } = await import("./plugin.js");

      await installPlugin(pluginItem(), ["antigravity"], "project", "copy", true, PROJECT);

      const manifest = readJsonFile(`${ANTIGRAVITY_PLUGINS_DIR}/my-plugin/plugin.json`);
      expect(manifest.name).toBe("my-plugin");
      expect(manifest.version).toBe("2.1.0");
    });

    it("leaves a plugin's own root manifest alone", async () => {
      const { fetchItemToDestination } = await import("../config/registry.js");
      vi.mocked(fetchItemToDestination).mockImplementation(async (_item: RegistryItem, dest: string) => {
        vol.mkdirSync(`${dest}/.claude-plugin`, { recursive: true });
        vol.writeFileSync(`${dest}/.claude-plugin/plugin.json`, JSON.stringify({ name: "my-plugin", version: "2.1.0" }));
        vol.writeFileSync(`${dest}/plugin.json`, JSON.stringify({ name: "my-plugin", version: "9.9.9", ours: true }));
        return { sourceRevision: SHA, contentDigest: "f".repeat(64), files: ["plugin.json"] };
      });
      const { installPlugin } = await import("./plugin.js");

      await installPlugin(pluginItem(), ["antigravity"], "project", "copy", true, PROJECT);

      expect(readJsonFile(`${ANTIGRAVITY_PLUGINS_DIR}/my-plugin/plugin.json`).ours).toBe(true);
    });

    // Only Antigravity needs the marker; nothing else should gain a file its
    // source repository never had.
    it("does not add a root plugin.json for other agents", async () => {
      await serveDownload({ name: "my-plugin", version: "2.1.0" });
      const { installPlugin } = await import("./plugin.js");

      await installPlugin(pluginItem(), ["codex"], "project", "copy", true, PROJECT);

      expect(vol.existsSync(`${CODEX_CACHE_DIR}/${MARKETPLACE}/my-plugin/2.1.0/plugin.json`)).toBe(false);
    });

    it("prefers the agent's own manifest when the repository ships one", async () => {
      await serveDownloadWith(".codex-plugin/plugin.json", { name: "my-plugin", version: "9.9.9" });
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem(), ["codex"], "project", "copy", true, PROJECT);

      // .codex-plugin wins over .claude-plugin's 0.0.1-claude.
      expect(vol.existsSync(`${CODEX_CACHE_DIR}/${MARKETPLACE}/my-plugin/9.9.9`)).toBe(true);
      expect(results[0]?.success).toBe(true);
      const toml = vol.readFileSync(CODEX_CONFIG, "utf-8") as string;
      expect(toml).toContain('[plugins."my-plugin@marketplace"]');
    });

    it("falls back to the Claude manifest for a plugin that ships only that one", async () => {
      // Most plugins in the wild never wrote a per-agent manifest; refusing them
      // everywhere but Claude would defeat the point of multi-agent support.
      await serveDownload({ name: "my-plugin", version: "2.1.0" });
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem(), ["codex", "antigravity"], "project", "copy", true, PROJECT);

      expect(results.map((result) => result.success)).toEqual([true, true]);
    });

    it("round-trips install and uninstall for a non-Claude store", async () => {
      await serveDownload({ name: "my-plugin", version: "2.1.0" });
      const { installPlugin, uninstallPlugin, getInstalledPlugins } = await import("./plugin.js");

      await installPlugin(pluginItem(), ["copilot"], "project", "copy", true, PROJECT);
      expect(await getInstalledPlugins("copilot", "project", PROJECT)).toEqual(["my-plugin"]);

      expect(await uninstallPlugin("my-plugin", "copilot", "project", PROJECT)).toBe(true);
      expect(await getInstalledPlugins("copilot", "project", PROJECT)).toEqual([]);
      expect(vol.existsSync(`${COPILOT_PLUGINS_DIR}/${MARKETPLACE}/my-plugin`)).toBe(false);
    });

    // Install, list, remove — the round trip each non-Claude store owns. Only
    // Copilot's was covered, and removal is where a store can quietly delete
    // the wrong thing.
    it.each([
      ["codex", CODEX_CACHE_DIR] as const,
      ["antigravity", ANTIGRAVITY_PLUGINS_DIR] as const,
    ])("round-trips install, list and remove for %s", async (agent, cacheRoot) => {
      await serveDownload({ name: "my-plugin", version: "2.1.0" });
      const { installPlugin, getInstalledPlugins, uninstallPlugin } = await import("./plugin.js");

      const results = await installPlugin(pluginItem(), [agent], "project", "copy", true, PROJECT);
      expect(results[0]?.success).toBe(true);
      expect(await getInstalledPlugins(agent, "project", PROJECT)).toContain("my-plugin");

      expect(await uninstallPlugin("my-plugin", agent, "project", PROJECT)).toBe(true);
      expect(await getInstalledPlugins(agent, "project", PROJECT)).toEqual([]);
      expect(vol.existsSync(`${cacheRoot}/${MARKETPLACE}/my-plugin`)).toBe(false);
    });

    it("round-trips install, list and remove for opencode", async () => {
      const { fetchItemFile } = await import("../config/registry.js");
      vi.mocked(fetchItemFile).mockResolvedValue(JSON.stringify({ name: "my-plugin", version: "2.1.0" }));
      const { installPlugin, getInstalledPlugins, uninstallPlugin } = await import("./plugin.js");

      await installPlugin(pluginItem(), ["opencode"], "project", "copy", true, PROJECT);
      expect(await getInstalledPlugins("opencode", "project", PROJECT)).toEqual(["my-plugin"]);

      expect(await uninstallPlugin("my-plugin", "opencode", "project", PROJECT)).toBe(true);
      expect(readJsonFile(OPENCODE_PROJECT_CONFIG).plugin).toEqual([]);
    });

    it("reports a plugin that was never installed as not removed", async () => {
      const { uninstallPlugin } = await import("./plugin.js");
      for (const agent of ["codex", "opencode", "antigravity", "copilot"] as const) {
        expect(await uninstallPlugin("absent", agent, "project", PROJECT)).toBe(false);
      }
    });

    // OpenCode needs a repository to build a spec from. With neither a plugin
    // source nor a usable externalUrl there is nothing to resolve, so the bare
    // name is the only honest answer — npm may still know it.
    it("falls back to the bare module name when no repository can be resolved", async () => {
      const { toOpenCodePluginSpec } = await import("./pluginStores.js");
      expect(toOpenCodePluginSpec({ ...pluginItem(), externalUrl: undefined }, "solo", null)).toBe("solo");
    });

    it("refuses an agent that has no plugin store", async () => {
      const { pluginStoreFor } = await import("./pluginStores.js");
      expect(() => pluginStoreFor("nonsense" as never)).toThrow(/not supported/);
    });

    it("says out loud when a scope cannot be honoured because the store is user-global", async () => {
      const { fetchItemFile } = await import("../config/registry.js");
      vi.mocked(fetchItemFile).mockResolvedValue(JSON.stringify({ name: "my-plugin", version: "4.0.0" }));
      const { planPlugin } = await import("./plugin.js");

      const plan = await planPlugin(pluginItem(), ["codex"], "project", "copy", PROJECT);

      expect(plan.every((change) => change.path.startsWith(HOME))).toBe(true);
      expect(plan.some((change) => change.detail?.includes("user-global"))).toBe(true);
    });
  });

  // A first-party plugin is the registry's own content: no repository, no
  // commit, no marketplace anywhere. Its installed tree becomes its marketplace
  // — the `directory` source Claude and Copilot both record for `plugin
  // marketplace add <dir>` — and OpenCode is handed the directory itself.
  describe("first-party plugins", () => {
    const USER_SETTINGS = `${HOME}/.claude/settings.json`;
    const OPENCODE_PLUGINS_DIR = `${HOME}/.config/opencode/plugins`;

    async function serveRegistryCopy(files: Record<string, string>): Promise<void> {
      const { getItemSourcePath } = await import("../config/registry.js");
      vi.mocked(getItemSourcePath).mockReturnValue(LOCAL_SOURCE);
      for (const [relativePath, content] of Object.entries(files)) {
        const path = `${LOCAL_SOURCE}/${relativePath}`;
        vol.mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
        vol.writeFileSync(path, content);
      }
    }

    const firstPartyFiles = {
      ".claude-plugin/plugin.json": JSON.stringify({ name: "my-plugin", version: "2.0.0" }),
      "skills/one/SKILL.md": "---\nname: one\ndescription: one\n---\n",
    };

    function firstPartyItem(overrides: Partial<RegistryItem> = {}): RegistryItem {
      return pluginItem({
        sourceType: "seedr",
        externalUrl: "local://registry/plugins/my-plugin",
        marketplace: undefined,
        sourceRevision: undefined,
        ...overrides,
      });
    }

    // The published CLI derives a registry directory relative to its own package,
    // where no registry exists: the path is a candidate, not a promise.
    it("downloads the registry copy when the local registry path does not exist", async () => {
      const { getItemSourcePath, fetchItemToDestination } = await import("../config/registry.js");
      vi.mocked(getItemSourcePath).mockReturnValue("/npx/node_modules/registry/plugins/my-plugin");
      await serveDownload({ name: "my-plugin", version: "2.0.0" });
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(firstPartyItem(), ["claude"], "user", "copy", true, PROJECT);

      expect(results[0]?.error).toBeUndefined();
      expect(results[0]?.success).toBe(true);
      expect(fetchItemToDestination).toHaveBeenCalledTimes(1);
      expect(vol.existsSync(`${CACHE_DIR}/my-plugin/my-plugin/2.0.0/.claude-plugin/plugin.json`)).toBe(true);
    });

    it("leaves the registry's own item.json out of the installed tree", async () => {
      await serveRegistryCopy({ ...firstPartyFiles, "item.json": '{"slug":"my-plugin"}' });
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(firstPartyItem(), ["claude"], "user", "copy", true, PROJECT);

      const cachePath = `${CACHE_DIR}/my-plugin/my-plugin/2.0.0`;
      expect(results[0]?.success).toBe(true);
      expect(vol.existsSync(`${cachePath}/skills/one/SKILL.md`)).toBe(true);
      expect(vol.existsSync(`${cachePath}/item.json`)).toBe(false);
    });

    it("installs into Claude as its own directory marketplace, recording no commit", async () => {
      await serveRegistryCopy(firstPartyFiles);
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(firstPartyItem(), ["claude"], "user", "copy", true, PROJECT);

      const cachePath = `${CACHE_DIR}/my-plugin/my-plugin/2.0.0`;
      expect(results[0]).toEqual({ agent: "claude", success: true, path: cachePath, version: "2.0.0" });
      expect(execFileMock).not.toHaveBeenCalled();
      expect(readJsonFile(KNOWN_MARKETPLACES_PATH)["my-plugin"]).toEqual({
        source: { source: "directory", path: cachePath },
        installLocation: cachePath,
        lastUpdated: expect.any(String),
      });
      expect(readJsonFile(`${cachePath}/.claude-plugin/marketplace.json`)).toEqual({
        name: "my-plugin",
        owner: { name: "seedr" },
        description: "A plugin",
        plugins: [{ name: "my-plugin", source: "./", description: "A plugin" }],
      });
      const [installed] = readJsonFile(INSTALLED_PATH).plugins["my-plugin@my-plugin"];
      expect(installed).toMatchObject({ scope: "user", installPath: cachePath, version: "2.0.0" });
      expect("gitCommitSha" in installed).toBe(false);
      expect(readJsonFile(USER_SETTINGS).enabledPlugins["my-plugin@my-plugin"]).toBe(true);
      expect(vol.readFileSync(`${cachePath}/skills/one/SKILL.md`, "utf-8")).toContain("name: one");
    });

    it("keeps a marketplace file the tree ships, aligning only its name and its listing", async () => {
      await serveRegistryCopy({
        ...firstPartyFiles,
        ".claude-plugin/marketplace.json": JSON.stringify({
          name: "other",
          owner: { name: "Someone" },
          description: "shipped",
          plugins: [{ name: "unrelated", source: "./unrelated" }],
        }),
      });
      const { installPlugin } = await import("./plugin.js");

      await installPlugin(firstPartyItem(), ["claude"], "user", "copy", true, PROJECT);

      expect(readJsonFile(`${CACHE_DIR}/my-plugin/my-plugin/2.0.0/.claude-plugin/marketplace.json`)).toEqual({
        name: "my-plugin",
        owner: { name: "Someone" },
        description: "shipped",
        plugins: [
          { name: "unrelated", source: "./unrelated" },
          { name: "my-plugin", source: "./", description: "A plugin" },
        ],
      });
    });

    it("files the plugin under an explicit marketplace name when the item names one", async () => {
      await serveRegistryCopy(firstPartyFiles);
      const { installPlugin } = await import("./plugin.js");

      const results = await installPlugin(firstPartyItem({ marketplace: "vu3" }), ["claude"], "user", "copy", true, PROJECT);

      expect(results[0]?.path).toBe(`${CACHE_DIR}/vu3/my-plugin/2.0.0`);
      expect(readJsonFile(KNOWN_MARKETPLACES_PATH).vu3.source).toEqual({ source: "directory", path: results[0]?.path });
      expect(readJsonFile(`${results[0]?.path}/.claude-plugin/marketplace.json`).name).toBe("vu3");
      expect(readJsonFile(INSTALLED_PATH).plugins["my-plugin@vu3"]).toHaveLength(1);
    });

    it("drops the directory marketplace again when the last Claude install is removed", async () => {
      await serveRegistryCopy(firstPartyFiles);
      const { installPlugin, uninstallPlugin } = await import("./plugin.js");
      await installPlugin(firstPartyItem(), ["claude"], "user", "copy", true, PROJECT);

      expect(await uninstallPlugin("my-plugin", "claude", "user", PROJECT)).toBe(true);

      expect(vol.existsSync(`${CACHE_DIR}/my-plugin/my-plugin/2.0.0`)).toBe(false);
      expect(readJsonFile(KNOWN_MARKETPLACES_PATH)["my-plugin"]).toBeUndefined();
      // The marketplace the test fixture seeded is not ours to drop.
      expect(readJsonFile(KNOWN_MARKETPLACES_PATH)[MARKETPLACE]).toBeDefined();
      expect(readJsonFile(INSTALLED_PATH).plugins["my-plugin@my-plugin"]).toBeUndefined();
    });

    it("registers a directory marketplace in Copilot's settings and removes it with the tree", async () => {
      await serveRegistryCopy(firstPartyFiles);
      const { installPlugin, uninstallPlugin } = await import("./plugin.js");

      const results = await installPlugin(firstPartyItem(), ["copilot"], "user", "copy", true, PROJECT);

      const cachePath = `${COPILOT_PLUGINS_DIR}/my-plugin/my-plugin`;
      expect(results[0]).toEqual({ agent: "copilot", success: true, path: cachePath, version: "2.0.0" });
      const settings = readJsonFile(COPILOT_SETTINGS);
      expect(settings.extraKnownMarketplaces["my-plugin"]).toEqual({ source: { source: "directory", path: cachePath } });
      expect(settings.enabledPlugins["my-plugin@my-plugin"]).toBe(true);
      expect(readJsonFile(`${cachePath}/.claude-plugin/marketplace.json`).plugins[0]).toMatchObject({ name: "my-plugin", source: "./" });

      expect(await uninstallPlugin("my-plugin", "copilot", "user", PROJECT)).toBe(true);
      expect(vol.existsSync(cachePath)).toBe(false);
      expect(readJsonFile(COPILOT_SETTINGS).extraKnownMarketplaces["my-plugin"]).toBeUndefined();
    });

    it("copies the tree for OpenCode and names its directory in the plugin array", async () => {
      await serveRegistryCopy(firstPartyFiles);
      const { installPlugin, uninstallPlugin, getInstalledPlugins } = await import("./plugin.js");

      const results = await installPlugin(firstPartyItem(), ["opencode"], "project", "copy", true, PROJECT);

      const tree = `${OPENCODE_PLUGINS_DIR}/my-plugin`;
      expect(results[0]).toEqual({ agent: "opencode", success: true, path: tree, version: "2.0.0" });
      expect(vol.readFileSync(`${tree}/skills/one/SKILL.md`, "utf-8")).toContain("name: one");
      expect(readJsonFile(OPENCODE_PROJECT_CONFIG).plugin).toEqual([tree]);
      expect(await getInstalledPlugins("opencode", "project", PROJECT)).toEqual(["my-plugin"]);

      expect(await uninstallPlugin("my-plugin", "opencode", "project", PROJECT)).toBe(true);
      expect(readJsonFile(OPENCODE_PROJECT_CONFIG).plugin).toEqual([]);
      expect(vol.existsSync(tree)).toBe(false);
    });

    it("leaves a module OpenCode fetched itself alone when removing it", async () => {
      vol.mkdirSync(`${OPENCODE_PLUGINS_DIR}/my-plugin`, { recursive: true });
      vol.mkdirSync(PROJECT, { recursive: true });
      vol.writeFileSync(OPENCODE_PROJECT_CONFIG, JSON.stringify({ plugin: [`my-plugin@git+https://github.com/owner/my-plugin.git#${SHA}`] }));
      const { uninstallPlugin } = await import("./plugin.js");

      expect(await uninstallPlugin("my-plugin", "opencode", "project", PROJECT)).toBe(true);

      expect(vol.existsSync(`${OPENCODE_PLUGINS_DIR}/my-plugin`)).toBe(true);
    });

    it("refuses Codex, which only knows git marketplaces, before staging anything", async () => {
      await serveRegistryCopy(firstPartyFiles);
      const { installPlugin, planPlugin } = await import("./plugin.js");

      const results = await installPlugin(firstPartyItem(), ["codex"], "project", "copy", true, PROJECT);

      expect(results[0]?.success).toBe(false);
      expect(results[0]?.error).toMatch(/git marketplace/);
      expect(vol.existsSync(CODEX_CONFIG)).toBe(false);
      expect(vol.existsSync(CODEX_CACHE_DIR)).toBe(false);
      await expect(planPlugin(firstPartyItem(), ["codex"], "project", "copy", PROJECT)).rejects.toThrow(/git marketplace/);
    });

    it("plans the directory marketplace without downloading", async () => {
      await serveRegistryCopy(firstPartyFiles);
      const { planPlugin } = await import("./plugin.js");
      const { fetchItemToDestination } = await import("../config/registry.js");

      const plan = await planPlugin(firstPartyItem(), ["claude"], "user", "copy", PROJECT);

      expect(fetchItemToDestination).not.toHaveBeenCalled();
      expect(plan).toContainEqual(expect.objectContaining({ path: `${CACHE_DIR}/my-plugin/my-plugin/2.0.0`, detail: expect.stringContaining("copied from the registry") }));
      expect(plan).toContainEqual(expect.objectContaining({ path: KNOWN_MARKETPLACES_PATH, detail: expect.stringContaining("from directory") }));
    });
  });

});
