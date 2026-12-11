// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import type { PluginAPI } from "@/plugins/api";
import { createI18nAPI } from "@/plugins/domains/i18n";
import { messages } from "./i18n";

const getManifest = vi.fn();

vi.mock("./gist-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./gist-api")>()),
  getManifest: (...args: unknown[]) => getManifest(...args),
  patchFiles: vi.fn(async () => {}),
  getDeviceBlobs: vi.fn(async () => []),
}));

const { GistApiError } = await import("./gist-api");
const engine = await import("./sync-engine");

function makeApi(active = true) {
  const store = new Map<string, unknown>([
    ["vaultGists", { personal: "g1" }],
    ["deviceId", "dev-1"],
  ]);
  const vaults = [{ id: "personal", name: "Personal", team: false }];
  const secrets = new Map<string, string>([["pat:personal", "pat-token"], ["pat:work", "work-token"]]);
  const api = {
    vault: {
      get: vi.fn(async (k: string) => secrets.get(k) ?? null),
      set: vi.fn(async (k: string, v: string) => void secrets.set(k, v)),
      delete: vi.fn(async (k: string) => void secrets.delete(k)),
    },
    storage: {
      get: vi.fn(async (k: string) => store.get(k) ?? null),
      set: vi.fn(async (k: string, v: unknown) => void store.set(k, v)),
      delete: vi.fn(async () => {}),
    },
    ui: { publishState: vi.fn() },
    vaults: {
      list: vi.fn(() => vaults),
      create: vi.fn((name: string, opts?: { id?: string }) => {
        const v = { id: opts?.id ?? "new", name, team: false };
        vaults.push(v);
        return v;
      }),
    },
    crypto: { deriveKey: vi.fn(async () => "a".repeat(64)) },
    sync: { exportState: vi.fn(async () => "blob"), importStates: vi.fn(async () => {}) },
    http: {},
    notifications: { toast: vi.fn(), banner: vi.fn(), progress: vi.fn() },
    i18n: createI18nAPI(messages),
    isActive: () => active,
  } as unknown as PluginAPI;
  return { api, store };
}

const manifest = { schema: 1, salt: "00", vaultId: "personal", devices: [] };

afterEach(() => engine.stopPoll());

describe("gist-sync engine notifications", () => {
  let api: PluginAPI;

  beforeEach(async () => {
    vi.clearAllMocks();
    ({ api } = makeApi());
    engine.init(api);
    getManifest.mockResolvedValue(manifest);
    await engine.syncNow();
  });

  afterEach(() => vi.restoreAllMocks());

  const setOnline = (online: boolean) =>
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);

  test("repeated transient failures publish error state without any notification", async () => {
    setOnline(true);
    getManifest.mockRejectedValue(new Error("boom"));
    for (let i = 0; i < 4; i++) await engine.syncNow();

    expect(engine.getGistSyncState()).toMatchObject({ status: "error", error: "Personal: boom" });
    expect(api.notifications.toast).not.toHaveBeenCalled();
    expect(api.notifications.banner).not.toHaveBeenCalled();
  });

  test("an offline failure publishes offline state without any notification", async () => {
    setOnline(false);
    getManifest.mockRejectedValue(new Error("network"));
    await engine.syncNow();

    expect(engine.getGistSyncState().status).toBe("offline");
    expect(api.notifications.toast).not.toHaveBeenCalled();
    expect(api.notifications.banner).not.toHaveBeenCalled();
  });

  test("a successful sync shows no notification", async () => {
    await engine.syncNow();

    expect(engine.getGistSyncState().status).toBe("success");
    expect(api.notifications.toast).not.toHaveBeenCalled();
    expect(api.notifications.progress).not.toHaveBeenCalled();
  });

  test("an invalid PAT publishes the error and stops, without any notification", async () => {
    getManifest.mockRejectedValue(new GistApiError(401, "Bad credentials"));
    await engine.syncNow();

    expect(engine.getGistSyncState()).toMatchObject({ status: "error", error: "Personal: GitHub PAT is invalid or expired" });
    expect(api.notifications.banner).not.toHaveBeenCalled();
    expect(api.notifications.toast).not.toHaveBeenCalled();
  });
});

describe("gist-sync polling", () => {
  afterEach(() => vi.useRealTimers());

  async function firstSync(active: boolean) {
    vi.useFakeTimers();
    engine.init(makeApi(active).api);
    engine.stopPoll();
    getManifest.mockResolvedValue(manifest);
    await engine.syncNow();
    getManifest.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
  }

  test("a sync with no poll running starts one at the default 60s interval", async () => {
    await firstSync(true);
    await vi.waitFor(() => expect(getManifest).toHaveBeenCalled());
  });

  test("nothing polls while the plugin is disabled", async () => {
    await firstSync(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(getManifest).not.toHaveBeenCalled();
  });
});

describe("gist-sync pull", () => {
  test("a device whose blob could not be read is fetched again on the next pull", async () => {
    const { api } = makeApi();
    engine.init(api);
    getManifest.mockResolvedValue({
      schema: 1,
      salt: "00",
      vaultId: "personal",
      devices: [
        { id: "bad", pushedAt: "2030-01-01T00:00:00Z" },
        { id: "good", pushedAt: "2030-01-01T00:00:00Z" },
      ],
    });
    const { getDeviceBlobs } = await import("./gist-api");
    vi.mocked(getDeviceBlobs).mockResolvedValue([
      { deviceId: "bad", blob: "b" },
      { deviceId: "good", blob: "g" },
    ]);
    vi.mocked(api.sync.importStates).mockResolvedValue({ unreadable: [0] });

    await engine.pull();
    await engine.pull();

    expect(vi.mocked(getDeviceBlobs).mock.calls[1][3]).toEqual(["bad"]);
  });
});

describe("gist-sync vault isolation", () => {
  beforeEach(() => vi.clearAllMocks());

  test("each vault syncs with its own token, and only its own vault's data", async () => {
    const { api, store } = makeApi();
    store.set("vaultGists", { personal: "g1", work: "g2" });
    vi.mocked(api.vaults.list).mockReturnValue([
      { id: "personal", name: "Personal", team: false },
      { id: "work", name: "Work", team: false },
    ]);
    engine.init(api);
    getManifest.mockImplementation(async (_h: unknown, _p: unknown, gistId: string) => ({
      schema: 1, salt: "00", vaultId: gistId === "g1" ? "personal" : "work",
      devices: [{ id: "other", pushedAt: `t-${gistId}` }],
    }));
    const { getDeviceBlobs } = await import("./gist-api");
    vi.mocked(getDeviceBlobs).mockImplementation(async (_h, _p, gistId) => [{ deviceId: "other", blob: `blob-${gistId}` }]);
    vi.mocked(api.sync.importStates).mockResolvedValue({ unreadable: [] });

    await engine.syncNow();

    expect(getManifest.mock.calls.map((c) => [c[1], c[2]])).toContainEqual(["pat-token", "g1"]);
    expect(getManifest.mock.calls.map((c) => [c[1], c[2]])).toContainEqual(["work-token", "g2"]);
    expect(getManifest.mock.calls.some((c) => c[1] === "pat-token" && c[2] === "g2")).toBe(false);
    expect(vi.mocked(api.sync.exportState).mock.calls.map((c) => c[2]?.vaultId)).toEqual(["personal", "work"]);
    expect(vi.mocked(api.sync.importStates).mock.calls.map((c) => [c[1][0], c[2]?.vaultId])).toEqual([
      ["blob-g1", "personal"],
      ["blob-g2", "work"],
    ]);
  });

  test("a gist whose manifest names another vault is refused, never written or read", async () => {
    const { api } = makeApi();
    engine.init(api);
    getManifest.mockResolvedValue({ schema: 1, salt: "00", vaultId: "work", devices: [] });

    await engine.syncNow();

    expect(engine.getGistSyncState().error).toMatch(/different vault/);
    expect(api.sync.exportState).not.toHaveBeenCalled();
    expect(api.sync.importStates).not.toHaveBeenCalled();
  });

  test("linking a gist from another device creates its vault (same id) with that vault's own token", async () => {
    const { api, store } = makeApi();
    store.set("vaultGists", {});
    engine.init(api);
    getManifest.mockResolvedValue({ schema: 1, salt: "00", vaultId: "vault-b", vaultName: "B", devices: [] });

    await expect(engine.linkExistingGist("token-b", "", "gB")).resolves.toBe("vault-b");
    expect(api.vaults.create).toHaveBeenCalledWith("B", { id: "vault-b" });
    expect(store.get("vaultGists")).toEqual({ "vault-b": { gists: ["gB"], importId: "gB", exportIds: ["gB"] } });
    expect(await engine.getVaultCredentials("vault-b")).toEqual({ pat: "token-b", passphrase: null });
  });

  test("a vault accepts more gists of its own but refuses another vault's gist and whole-state gists", async () => {
    const { api, store } = makeApi();
    engine.init(api);
    getManifest.mockResolvedValue({ schema: 1, salt: "00", vaultId: "personal", devices: [] });
    await engine.linkGistToVault("personal", "g-backup");
    expect(store.get("vaultGists")).toEqual({ personal: { gists: ["g1", "g-backup"], importId: "g1", exportIds: ["g1", "g-backup"] } });

    getManifest.mockResolvedValue({ schema: 1, salt: "00", vaultId: "work", devices: [] });
    await expect(engine.linkGistToVault("personal", "g-work")).rejects.toThrow(/different vault/);

    getManifest.mockResolvedValue({ schema: 1, salt: "00", devices: [] });
    await expect(engine.linkExistingGist("pat", "", "g-legacy")).rejects.toThrow(/older version/);
  });

  test("a vault pulls only from its import gist and pushes to every export gist", async () => {
    const { api, store } = makeApi();
    store.set("vaultGists", { personal: { gists: ["g1", "g2", "g3"], importId: "g2", exportIds: ["g1", "g3"] } });
    engine.init(api);
    getManifest.mockResolvedValue({ schema: 1, salt: "00", vaultId: "personal", devices: [{ id: "other", pushedAt: "t" }] });
    const { getDeviceBlobs, patchFiles } = await import("./gist-api");
    vi.mocked(getDeviceBlobs).mockResolvedValue([{ deviceId: "other", blob: "b" }]);
    vi.mocked(api.sync.importStates).mockResolvedValue({ unreadable: [] });

    await engine.syncNow();

    expect(vi.mocked(getDeviceBlobs).mock.calls.map((c) => c[2])).toEqual(["g2"]);
    expect(vi.mocked(patchFiles).mock.calls.map((c) => c[2])).toEqual(["g1", "g3"]);
  });

  test("roles stay valid: unlinking the import gist moves import, and the last export cannot be switched off", async () => {
    const { api, store } = makeApi();
    store.set("vaultGists", { personal: { gists: ["g1", "g2"], importId: "g1", exportIds: ["g1"] } });
    engine.init(api);

    await engine.setExport("personal", "g1", false);
    expect((store.get("vaultGists") as Record<string, { exportIds: string[] }>).personal.exportIds).toEqual(["g1"]);

    await engine.unlinkGist("personal", "g1");
    expect(store.get("vaultGists")).toEqual({ personal: { gists: ["g2"], importId: "g2", exportIds: ["g2"] } });
  });
});
