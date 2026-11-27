import { SETTINGS_FILE } from "../data-layout.ts";
import { CLI_KEY_PROFILES } from "./cli-key-profiles.ts";
import { CliKeys } from "./cli-key.ts";
import { IpcCredentialStore } from "./cli-key-store.ts";
import type { OpenCodeModelRefresh } from "./opencode/models.ts";
import { createSetupActions } from "./setup-actions.ts";
import { discoverSkills, inventoryState, refreshInventories } from "./skill-inventory.ts";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { isSafeRequestId } from "../chat-store.ts";
import { CliInstaller } from "./cli-install.ts";
import { refreshCatalog } from "./cli-auth.ts";
import { CliLogin, type LoginSend } from "./cli-login.ts";
import { ACTION_TIMEOUT_MS, CLI_IDS, CLI_TIMEOUT_MS, MCP_NAME, PERMISSION_MODES, PLUGIN_NAME } from "./constants.ts";
import { applyBounded, LIVE_TIMEOUT, ModeBusyError, serializePermissionMode } from "./permissions.ts";
import { parseGitHubAuthStatus, parseMcpCommand } from "./parse.ts";
import { freshState, persist, readPersisted } from "./store.ts";
import { canonicalDirectory, checkVaultStatus, readVaultStatus } from "./vault.ts";
import { BROAD_VAULT_MESSAGE, isBroadVault } from "../vault.ts";
import type { ActionState, CliId, CliResult, PermissionMode, PersistedSettings, RunCli, SettingsServiceOptions, SettingsState } from "./types.ts";

const KEY_READ_WAIT_MS = 1500;

export class SettingsActionError extends Error {
  readonly requestId: string;

  constructor(message: string, requestId: string) {
    super(message);
    this.requestId = requestId;
    this.name = "SettingsActionError";
  }
}

export class SettingsService {
  readonly path: string;
  readonly state: SettingsState;
  private readonly saved: PersistedSettings;
  // Said to the owner once, at the first page that connects (takeRecoveryNotice).
  private recoveryNotice: string | null = null;
  private readonly env: NodeJS.ProcessEnv;
  private readonly run: RunCli;
  private onChange: () => void;
  private readonly permissionTimeoutMs: number;
  readonly models: OpenCodeModelRefresh;
  readonly installer: CliInstaller;
  readonly login: CliLogin;
  readonly cliKeys: CliKeys;
  private readonly permissionModeSequences = new Map<string, number>();
  private readonly permissionModeTails = new Map<string, Promise<void>>();

  constructor(options: SettingsServiceOptions) {
    this.path = join(resolve(options.dataRoot), SETTINGS_FILE);
    const read = readPersisted(this.path);
    this.saved = read.settings;
    if (read.recovered) this.recoveryNotice = read.notice ?? null;
    this.state = freshState(this.saved);
    this.cliKeys = new CliKeys(options.credentialStore ?? new IpcCredentialStore(), this.state, () => this.publish());
    this.env = options.env ?? process.env;
    this.onChange = options.onChange ?? (() => {});
    this.permissionTimeoutMs = options.permissionTimeoutMs ?? 15_000;
    const setup = createSetupActions(options, this.state, this.env, () => this.publish());
    this.models = setup.models; this.run = setup.run; this.installer = setup.installer; this.login = setup.login;
  }

  setOnChange(onChange: () => void): void { this.onChange = onChange; }
  snapshot(): SettingsState {
    const snapshot = JSON.parse(JSON.stringify(this.state)) as SettingsState;
    for (const inventory of Object.values(snapshot.skills)) for (const key of ["skillState", "mcpState", "pluginState"] as const)
      inventory[key] = inventoryState(inventory[key]);
    return snapshot;
  }
  permissionMode(tabId: string): PermissionMode { return this.state.permissionModes[tabId] ?? (this.saved.askUntilChosen ? "ask" : "accept"); }
  // Setup has no live session. Persist before publishing its new tab, without a Settings broadcast.
  saveSetupPermissionMode(tabId: string, permissionMode: PermissionMode): void {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tabId) || !PERMISSION_MODES.has(permissionMode)) throw new Error("invalid tab or permission mode");
    try { this.save({ ...this.saved, permissionModes: { ...this.saved.permissionModes, [tabId]: permissionMode } }); }
    catch { throw new Error("Could not save the starting permission mode. Setup is still pending; no project was created."); }
    this.state.permissionModes[tabId] = permissionMode;
  }
  takeRecoveryNotice(): string | null { const notice = this.recoveryNotice; this.recoveryNotice = null; return notice; }

  private home(): string { return this.env.USERPROFILE || this.env.HOME || homedir(); }
  private save(next: PersistedSettings = this.saved): void {
    const snapshot = { ...next, permissionModes: { ...next.permissionModes } };
    persist(this.path, snapshot);
    this.saved.notesVaultPath = snapshot.notesVaultPath;
    this.saved.defaultProjectFolder = snapshot.defaultProjectFolder;
    this.saved.permissionModes = snapshot.permissionModes;
  }

  removePermissionModes(tabIds: readonly string[]): void {
    const permissionModes = { ...this.saved.permissionModes };
    let changed = false;
    for (const tabId of tabIds) {
      if (!Object.hasOwn(permissionModes, tabId)) continue;
      delete permissionModes[tabId];
      changed = true;
    }
    if (changed) this.save({ ...this.saved, permissionModes });
    for (const tabId of tabIds) {
      delete this.state.permissionModes[tabId];
      delete this.state.permissionActions[tabId];
    }
  }
  private publish(): void { this.onChange(); }

  private async call(bin: string, args: string[], timeoutMs = CLI_TIMEOUT_MS, extra: { env?: Record<string, string>; verbatimArgs?: boolean } = {}): Promise<CliResult> {
    try { return await this.run(bin, args, { timeoutMs, ...extra }); }
    catch { return { code: -1, stdout: "", stderr: "command failed" }; }
  }

  refreshProjectInstructions(folder: string | null): void {
    const home = this.home();
    const definitions: Record<CliId, Array<[string, "global" | "project"]>> = {
      claude: [[join(home, ".claude", "CLAUDE.md"), "global"], ...(folder ? [[join(folder, "CLAUDE.md"), "project"] as [string, "project"]] : [])],
      codex: [[join(home, ".codex", "AGENTS.md"), "global"], ...(folder ? [[join(folder, "AGENTS.md"), "project"] as [string, "project"]] : [])],
      opencode: [...(folder ? [[join(folder, "AGENTS.md"), "project"] as [string, "project"]] : [])],
      gemini: [[join(home, ".gemini", "GEMINI.md"), "global"], ...(folder ? [[join(folder, "GEMINI.md"), "project"] as [string, "project"]] : [])],
    };
    for (const cli of CLI_IDS) {
      this.state.skills[cli].instructionFiles = definitions[cli].filter(([path]) => {
        try { return statSync(path).isFile(); } catch { return false; }
      }).map(([path, scope]) => ({ path, scope }));
    }
  }

  private refreshLocalSkills(): void {
    const home = this.home();
    for (const [cli, folder] of [["claude", join(home, ".claude", "skills")], ["codex", join(home, ".codex", "skills")],
      ["opencode", join(home, ".config", "opencode", "skills")]] as const) {
      const result = discoverSkills(folder);
      this.state.skills[cli].skills = result.skills;
      this.state.skills[cli].skillState = result.state;
    }
  }

  async refreshCliInventory(cli: CliId): Promise<void> {
    await refreshInventories(cli, this.state.skills[cli], (bin, args, options) => this.call(bin, args, options?.timeoutMs));
  }

  async refreshAll(folder: string | null): Promise<void> {
    await this.cliKeys.prepareAllBounded(Object.keys(CLI_KEY_PROFILES), KEY_READ_WAIT_MS);
    const vaultPath = this.state.vault.path;
    const vaultStatus = await readVaultStatus(vaultPath);
    if (this.state.vault.path === vaultPath) this.state.vault.status = vaultStatus;
    this.refreshProjectInstructions(folder);
    this.refreshLocalSkills();
    await Promise.all([this.models.refresh(), refreshCatalog(this.state, this.run, this.env), ...CLI_IDS.map((cli) => this.refreshCliInventory(cli))]);
    if (!this.login.busy) {
      const gh = await this.run("gh", ["auth", "status", "--active", "--hostname", "github.com"], { timeoutMs: CLI_TIMEOUT_MS, directExecutable: true })
        .catch(() => ({ code: -1, stdout: "", stderr: "" }));
      Object.assign(this.state.github, { ...parseGitHubAuthStatus(gh, "settings"), account: null });
    }
    this.publish();
  }

  private async action<T>(target: { action?: ActionState }, requestId: string, work: () => Promise<T>): Promise<T> {
    if (!isSafeRequestId(requestId)) throw new Error("invalid request id");
    const ownsAction = () => target.action?.requestId === requestId;
    target.action = { requestId, status: "running", message: "Working" };
    this.publish();
    try {
      const result = await work();
      if (ownsAction()) target.action = { requestId, status: "done", message: "Done" };
      this.publish();
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Action failed";
      if (ownsAction()) target.action = { requestId, status: "failed", message };
      this.publish();
      throw new SettingsActionError(message, requestId);
    }
  }

  async installCli(cliOrMessage: unknown, requestId?: string, confirm?: unknown): Promise<void> {
    return this.installer.install(typeof cliOrMessage === "string" ? { type: "installCli", cli: cliOrMessage, requestId, confirm } : cliOrMessage);
  }
  cancelCliInstall(message: unknown): Promise<void> { return this.installer.cancel(message); }
  removeCliInstall(message: unknown, inUse: () => boolean): Promise<void> { return this.installer.remove(message, inUse); }

  loginCli(cli: string, requestId: string, _folder: string | null): Promise<void> {
    return this.login.start({ type: "cliLogin", cli, requestId });
  }
  cliLogin(message: unknown, send: LoginSend): Promise<void> { return this.login.request(message, send); }

  cliKey(message: unknown, owner: object): Promise<void> { return this.cliKeys.request(message, owner); }

  loginGitHub(requestId: string, send: LoginSend = () => {}): Promise<void> {
    return this.login.start({ type: "cliLogin", cli: "github", requestId }, send);
  }

  async addMcp(cli: CliId, requestId: string, name: unknown, commandOrUrl: unknown): Promise<void> {
    if (!CLI_IDS.includes(cli)) throw new SettingsActionError("unknown CLI", requestId);
    if (cli === "opencode") throw new SettingsActionError("OpenCode MCP changes are not available yet. You can still use the tools already listed here.", requestId);
    const target = this.state.skills[cli];
    return this.action(target, requestId, async () => {
      if (cli === "gemini") throw new Error("Gemini MCP changes are unavailable");
      if (typeof name !== "string" || !MCP_NAME.test(name)) throw new Error("invalid MCP name");
      const parsed = parseMcpCommand(commandOrUrl);
      let args: string[];
      if (cli === "codex") args = ["mcp", "add", name, ...(parsed.type === "url" ? ["--url", parsed.url] : ["--", ...parsed.argv])];
      // -s user: the default "local" scope is keyed to the server's own working folder, so the server would be invisible to every tab and lost on restart.
      else args = ["mcp", "add", "-s", "user", ...(parsed.type === "url" ? ["--transport", "http", name, parsed.url] : [name, "--", ...parsed.argv])];
      const result = await this.call(cli, args, ACTION_TIMEOUT_MS);
      await this.refreshCliInventory(cli);
      if (result.code !== 0) throw new Error("MCP add failed");
    });
  }

  async removeMcp(cli: CliId, requestId: string, name: unknown, confirm: unknown): Promise<void> {
    if (cli === "opencode") throw new SettingsActionError("OpenCode MCP changes are not available yet. You can still use the tools already listed here.", requestId);
    if (cli !== "claude" && cli !== "codex") throw new SettingsActionError("MCP removal is unavailable for this CLI", requestId);
    const target = this.state.skills[cli];
    return this.action(target, requestId, async () => {
      if (typeof name !== "string" || !MCP_NAME.test(name)) throw new Error("invalid MCP name");
      if (confirm !== true) throw new Error("MCP removal confirmation is required");
      const result = await this.call(cli, ["mcp", "remove", ...(cli === "claude" ? ["-s", "user"] : []), name], ACTION_TIMEOUT_MS);
      await this.refreshCliInventory(cli);
      if (result.code !== 0) throw new Error("MCP removal failed");
    });
  }

  async installPlugin(requestId: string, name: unknown): Promise<void> {
    const target = this.state.skills.claude;
    return this.action(target, requestId, async () => {
      if (typeof name !== "string" || !PLUGIN_NAME.test(name)) throw new Error("invalid plugin name");
      const result = await this.call("claude", ["plugin", "install", name], ACTION_TIMEOUT_MS);
      await this.refreshCliInventory("claude");
      if (result.code !== 0) throw new Error("plugin install failed");
    });
  }

  async uninstallPlugin(requestId: string, name: unknown, confirm: unknown): Promise<void> {
    const target = this.state.skills.claude;
    return this.action(target, requestId, async () => {
      if (typeof name !== "string" || !PLUGIN_NAME.test(name)) throw new Error("invalid plugin name");
      if (confirm !== true) throw new Error("plugin removal confirmation is required");
      const result = await this.call("claude", ["plugin", "uninstall", name], ACTION_TIMEOUT_MS);
      await this.refreshCliInventory("claude");
      if (result.code !== 0) throw new Error("plugin uninstall failed");
    });
  }

  async setNotesVault(requestId: string, value: unknown): Promise<void> {
    const state = this.state;
    const target = { get action() { return state.preferenceAction; }, set action(value: ActionState | undefined) { state.preferenceAction = value; } };
    return this.action(target, requestId, async () => {
      if (typeof value === "string" && isAbsolute(value.trim()) && isBroadVault(resolve(value.trim()))) throw new Error(BROAD_VAULT_MESSAGE);
      const path = value === null || value === "" ? null : await canonicalDirectory(value, "Notes vault");
      if (path && isBroadVault(path)) throw new Error(BROAD_VAULT_MESSAGE);
      const status = checkVaultStatus(path);
      if (status === "readonly") throw new Error("Command Center can read this folder but cannot save notes here.");
      if (status === "missing") throw new Error("This folder is missing. Choose its new location.");
      if (status === "broad") throw new Error(BROAD_VAULT_MESSAGE);
      this.save({ ...this.saved, notesVaultPath: path });
      this.state.vault.path = path;
      this.state.vault.status = status;
    });
  }

  async setDefaultProjectFolder(requestId: string, value: unknown): Promise<void> {
    const state = this.state;
    const target = { get action() { return state.preferenceAction; }, set action(action: ActionState | undefined) { state.preferenceAction = action; } };
    return this.action(target, requestId, async () => {
      const path = await canonicalDirectory(value, "Default project folder");
      this.save({ ...this.saved, defaultProjectFolder: path });
      this.state.folders.defaultProjectFolder = path;
    });
  }

  async setPermissionMode(tabId: string, requestId: string, mode: unknown, confirm: unknown, applyLive: (mode: PermissionMode) => Promise<boolean>, stopLiveSession: (reason: string) => boolean, isTabCurrent: () => boolean = () => true): Promise<PermissionMode> {
    const state = this.state;
    const target = { get action() { return state.permissionActions[tabId]; }, set action(action: ActionState | undefined) { if (action) state.permissionActions[tabId] = action; else delete state.permissionActions[tabId]; } };
    if (typeof tabId !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tabId) || !isSafeRequestId(requestId)) throw new SettingsActionError("invalid tab or request id", requestId);
    return this.action(target, requestId, async () => {
      if (!PERMISSION_MODES.has(mode as PermissionMode)) throw new Error("invalid permission mode");
      const permissionMode = mode as PermissionMode;
      if (permissionMode === "bypass" && confirm !== true) throw new Error("bypass mode confirmation is required");
      return serializePermissionMode(this.permissionModeSequences, this.permissionModeTails, tabId, async () => {
        const fail = (reason: "timed out" | "failed" | "could not be saved" | "tab was removed"): never => {
          if (reason === "tab was removed") throw new Error("Permission mode change failed because its tab was removed.");
          const chatStopped = stopLiveSession(`Permission mode change ${reason}.`);
          const savedMode = this.permissionMode(tabId);
          const recovery = chatStopped
            ? `The chat was stopped. The next message starts a fresh session in saved mode ${savedMode}; conversation context is lost.`
            : `No chat was running; the saved mode remains ${savedMode}.`;
          throw new Error(`Permission mode change ${reason}. ${recovery}`);
        };
        if (!isTabCurrent()) fail("tab was removed");
        let applied: boolean;
        try { applied = await applyBounded(this.permissionTimeoutMs, applyLive, permissionMode); }
        catch (error) {
          if (error instanceof ModeBusyError) throw error;
          fail(error === LIVE_TIMEOUT ? "timed out" : "failed");
        }
        if (!isTabCurrent()) fail("tab was removed");
        if (!applied) fail("failed");
        try {
          this.save({ ...this.saved, permissionModes: { ...this.saved.permissionModes, [tabId]: permissionMode } });
        } catch { fail("could not be saved"); }
        this.state.permissionModes[tabId] = permissionMode;
        return permissionMode;
      });
    });
  }

  recordFailure(action: string, cli: unknown, tabId: unknown, requestId: string, message: string): void {
    if (!isSafeRequestId(requestId)) return;
    if (["installCli", "cancelCliInstall", "removeCliInstall", "cliLogin", "replaceCliLogin", "submitCliLoginKey", "getCliLoginState", "openCliLogin", "submitCliLoginCode", "cancelCliLogin", "ghLogin"].includes(action)) return; // Installer owns its canonical state, including a retained cleanup lock.
    const target: { action?: ActionState } | null = action === "installCli" || action === "cliLogin"
      ? CLI_IDS.includes(cli as CliId) ? this.state.tools[cli as CliId] : null
      : action === "mcpAdd" || action === "mcpRemove" || action === "pluginInstall" || action === "pluginUninstall"
        ? CLI_IDS.includes(cli as CliId) ? this.state.skills[cli as CliId] : null
        : action === "setNotesVault" || action === "setDefaultProjectFolder" ? this.preferenceTarget()
        : action === "setPermissionMode" && typeof tabId === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tabId) ? this.permissionTarget(tabId) : null;
    if (target && (!target.action || target.action.requestId === requestId)) { target.action = { requestId, status: "failed", message }; this.publish(); }
  }

  private preferenceTarget(): { action?: ActionState } {
    const state = this.state;
    return { get action() { return state.preferenceAction; }, set action(value: ActionState | undefined) { state.preferenceAction = value; } };
  }

  private permissionTarget(tabId: string): { action?: ActionState } {
    const state = this.state;
    return { get action() { return state.permissionActions[tabId]; }, set action(action: ActionState | undefined) { if (action) state.permissionActions[tabId] = action; else delete state.permissionActions[tabId]; } };
  }

  beginUpload(requestId: string): void {
    if (!isSafeRequestId(requestId)) throw new Error("invalid request id");
    this.state.uploads[requestId] = { requestId, status: "running", message: "Uploading" };
    this.trimUploads();
    this.publish();
  }
  finishUpload(requestId: string, ok: boolean, message: string): void {
    this.state.uploads[requestId] = { requestId, status: ok ? "done" : "failed", message };
    this.trimUploads();
    this.publish();
  }
  private trimUploads(): void {
    const entries = Object.keys(this.state.uploads);
    for (const old of entries.slice(0, Math.max(0, entries.length - 32))) delete this.state.uploads[old];
  }
}
