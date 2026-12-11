import type { PluginAPI } from "@/plugins/api";
import {
  createGist,
  getManifest,
  getDeviceBlobs,
  patchFiles,
  deleteDeviceFile,
  deleteGistById,
  GistApiError,
  type GistManifest,
  type GistDevice,
} from "./gist-api";
import { generateSaltHex } from "./crypto";
import type { GistSyncState, SyncStatus } from "./types";

// ─── Types ────────────────────────────────────────────────────────────────────

/** vaultId → gistId. One gist per vault and one vault per gist: the gist's
 *  manifest names its vault, and every sync checks that before touching it. */
export type VaultGists = Record<string, string>;

/** Per-vault outcome of the last sync round. */
export interface VaultSyncInfo {
  lastSync: string | null;
  error: string | null;
}

export type { GistSyncState };

// ─── Public sync state ────────────────────────────────────────────────────────

let _gistStatus: SyncStatus = "idle";
let _gistLastSync: Date | null = null;
let _gistError: string | null = null;
let _gistBlobSizeBytes: number | null = null;
let _gistConfigured = false;
const _gistListeners = new Set<() => void>();

export function getGistSyncState(): GistSyncState {
  return {
    status: _gistStatus,
    lastSync: _gistLastSync,
    error: _gistError,
    blobSizeBytes: _gistBlobSizeBytes,
    configured: _gistConfigured,
  };
}

export function onGistSyncStateChange(fn: () => void): () => void {
  _gistListeners.add(fn);
  return () => { _gistListeners.delete(fn); };
}

function notify() {
  _api.ui.publishState("sync-state", getGistSyncState());
  _gistListeners.forEach((fn) => fn());
}

function setGistState(status: SyncStatus, error?: string) {
  _gistStatus = status;
  _gistError = error ?? null;
  if (status === "success") _gistLastSync = new Date();
  notify();
}

// ─── Internal state ───────────────────────────────────────────────────────────

let _api: PluginAPI;
let _pollInterval: ReturnType<typeof setInterval> | null = null;
/** Auto sync runs every minute; not user-configurable. */
export const POLL_SECONDS = 60;
// `${gistId}/${deviceId}` → last known pushedAt (change detection for pull)
let _lastSeenPushedAt: Record<string, string> = {};
const seenKey = (gistId: string, deviceId: string) => `${gistId}/${deviceId}`;
const _vaultErrors: Record<string, string> = {};

export function init(api: PluginAPI) {
  _api = api;
  notify();
  refreshConfigured().catch(() => {});
}

async function refreshConfigured(): Promise<void> {
  const now = await isConfigured();
  if (now === _gistConfigured) return;
  _gistConfigured = now;
  notify();
}

// ─── Per-vault credentials ────────────────────────────────────────────────────

// Each vault has its own GitHub account/token and passphrase. Plugin secrets
// stay on this device: vault-scoped exports never carry them.
export const patKey = (vaultId: string) => `pat:${vaultId}`;
export const passphraseKey = (vaultId: string) => `passphrase:${vaultId}`;

export async function getVaultCredentials(vaultId: string): Promise<{ pat: string | null; passphrase: string | null }> {
  const [pat, passphrase] = await Promise.all([_api.vault.get(patKey(vaultId)), _api.vault.get(passphraseKey(vaultId))]);
  return { pat, passphrase };
}

export async function setVaultCredentials(vaultId: string, pat: string, passphrase: string): Promise<void> {
  await (pat.trim() ? _api.vault.set(patKey(vaultId), pat.trim()) : _api.vault.delete(patKey(vaultId)));
  await (passphrase.trim()
    ? _api.vault.set(passphraseKey(vaultId), passphrase.trim())
    : _api.vault.delete(passphraseKey(vaultId)));
  await refreshConfigured();
}

async function requirePat(vaultId: string): Promise<string> {
  const pat = await _api.vault.get(patKey(vaultId));
  if (!pat) throw new Error(_api.i18n.t("errPatFirst"));
  return pat;
}

async function getEncKey(vaultId: string, salt: string): Promise<string> {
  const { pat, passphrase } = await getVaultCredentials(vaultId);
  return _api.crypto.deriveKey(passphrase ?? pat!, salt);
}

// ─── Bindings ─────────────────────────────────────────────────────────────────

export async function getVaultGists(): Promise<VaultGists> {
  return (await _api.storage.get<VaultGists>("vaultGists")) ?? {};
}

async function saveVaultGists(bindings: VaultGists): Promise<void> {
  await _api.storage.set("vaultGists", bindings);
  await refreshConfigured();
}

/** Bindings whose vault still exists here and has a token; a deleted vault's gist is left alone. */
async function liveBindings(): Promise<Array<[vaultId: string, gistId: string, pat: string]>> {
  const vaults = new Set(_api.vaults.list().map((v) => v.id));
  const out: Array<[string, string, string]> = [];
  for (const [vaultId, gistId] of Object.entries(await getVaultGists())) {
    if (!vaults.has(vaultId)) continue;
    const pat = await _api.vault.get(patKey(vaultId));
    if (pat) out.push([vaultId, gistId, pat]);
  }
  return out;
}

export async function isConfigured(): Promise<boolean> {
  return (await liveBindings()).length > 0;
}

export async function getVaultSyncInfo(vaultId: string): Promise<VaultSyncInfo> {
  return {
    lastSync: await _api.storage.get<string>(`lastSync:${vaultId}`),
    error: _vaultErrors[vaultId] ?? null,
  };
}

export async function getDeviceId(): Promise<string> {
  let id = await _api.storage.get<string>("deviceId");
  if (!id) {
    id = crypto.randomUUID();
    await _api.storage.set("deviceId", id);
  }
  return id;
}

async function getDeviceLabel(): Promise<string> {
  const stored = await _api.storage.get<string>("deviceLabel");
  if (stored) return stored;
  const ua = navigator.userAgent;
  const match = ua.match(/\(([^)]+)\)/);
  return match ? match[1].split(";")[0].trim() : "Unknown device";
}

/** The gist's manifest, refusing a gist that belongs to another vault (or to none:
 *  a whole-state gist from before per-vault sync). This is the hard wall between vaults. */
async function boundManifest(pat: string, gistId: string, vaultId: string): Promise<GistManifest> {
  const manifest = await getManifest(_api.http, pat, gistId);
  if (manifest.vaultId !== vaultId) throw new Error(_api.i18n.t("errGistOtherVault"));
  return manifest;
}

/** The manifest of the gist bound to `vaultId` (for the devices list), or null when unbound. */
export async function getVaultManifest(vaultId: string): Promise<GistManifest | null> {
  const gistId = (await getVaultGists())[vaultId];
  if (!gistId) return null;
  return boundManifest(await requirePat(vaultId), gistId, vaultId);
}

// ─── Setup ────────────────────────────────────────────────────────────────────

export async function createVaultGist(vaultId: string): Promise<{ id: string; url: string }> {
  const vault = _api.vaults.list().find((v) => v.id === vaultId);
  if (!vault) throw new Error(`Vault "${vaultId}" not found`);
  const pat = await requirePat(vaultId);
  const bindings = await getVaultGists();
  if (bindings[vaultId]) throw new Error(_api.i18n.t("errVaultAlreadyLinked"));

  const salt = generateSaltHex();
  const deviceId = await getDeviceId();
  const manifest: GistManifest = {
    schema: 1,
    salt,
    vaultId,
    vaultName: vault.name,
    devices: [{ id: deviceId, label: await getDeviceLabel(), pushedAt: new Date().toISOString() }],
  };

  const { id, url } = await createGist(_api.http, pat, manifest);

  const blob = await _api.sync.exportState(await getEncKey(vaultId, salt), deviceId, { vaultId });
  await patchFiles(_api.http, pat, id, {
    [`device-${deviceId}.b64`]: { filename: `device-${deviceId}.b64`, content: blob },
  });

  await saveVaultGists({ ...bindings, [vaultId]: id });
  return { id, url };
}

/**
 * Bind an existing gist (made on another device) to the vault its manifest names,
 * creating that vault here with the same id when needed, and store the token and
 * passphrase under it. Returns the vault id.
 */
export async function linkExistingGist(pat: string, passphrase: string, gistId: string): Promise<string> {
  const manifest = await getManifest(_api.http, pat, gistId);
  const { vaultId, vaultName } = manifest;
  if (!vaultId) throw new Error(_api.i18n.t("errGistNotVaultScoped"));

  const bindings = await getVaultGists();
  if (bindings[vaultId] && bindings[vaultId] !== gistId) throw new Error(_api.i18n.t("errVaultAlreadyLinked"));

  if (!_api.vaults.list().some((v) => v.id === vaultId)) {
    _api.vaults.create(vaultName || "Synced vault", { id: vaultId });
  }
  await setVaultCredentials(vaultId, pat, passphrase);
  await saveVaultGists({ ...bindings, [vaultId]: gistId });
  return vaultId;
}

export async function unlinkVault(vaultId: string): Promise<void> {
  const { [vaultId]: _, ...rest } = await getVaultGists();
  delete _vaultErrors[vaultId];
  await saveVaultGists(rest);
}

export async function deleteVaultGist(vaultId: string): Promise<void> {
  const gistId = (await getVaultGists())[vaultId];
  if (gistId) await deleteGistById(_api.http, await requirePat(vaultId), gistId);
  await unlinkVault(vaultId);
}

export async function removeDevice(vaultId: string, deviceId: string): Promise<void> {
  const gistId = (await getVaultGists())[vaultId];
  if (!gistId) return;
  const pat = await requirePat(vaultId);
  await deleteDeviceFile(_api.http, pat, gistId, deviceId);
  const manifest = await boundManifest(pat, gistId, vaultId);
  const updated: GistManifest = { ...manifest, devices: manifest.devices.filter((d) => d.id !== deviceId) };
  await patchFiles(_api.http, pat, gistId, {
    "manifest.json": { filename: "manifest.json", content: JSON.stringify(updated, null, 2) },
  });
}

// ─── One vault ↔ its gist ─────────────────────────────────────────────────────

async function pullVault(vaultId: string, gistId: string, pat: string, deviceId: string): Promise<void> {
  const manifest = await boundManifest(pat, gistId, vaultId);
  const changed = manifest.devices.filter(
    (d) => d.id !== deviceId && d.pushedAt !== _lastSeenPushedAt[seenKey(gistId, d.id)],
  );
  if (changed.length === 0) return;

  const blobs = await getDeviceBlobs(_api.http, pat, gistId, changed.map((d) => d.id));
  if (blobs.length === 0) return;

  // An app older than the unreadable report resolves with undefined.
  const { unreadable = [] } =
    (await _api.sync.importStates(await getEncKey(vaultId, manifest.salt), blobs.map((b) => b.blob), { vaultId })) ?? {};
  const retry = new Set(unreadable.map((i) => blobs[i]?.deviceId));
  for (const d of changed) if (!retry.has(d.id)) _lastSeenPushedAt[seenKey(gistId, d.id)] = d.pushedAt;
}

async function pushVault(vaultId: string, gistId: string, pat: string, deviceId: string): Promise<number> {
  const manifest = await boundManifest(pat, gistId, vaultId);
  const blob = await _api.sync.exportState(await getEncKey(vaultId, manifest.salt), deviceId, { vaultId });
  const now = new Date().toISOString();
  const name = _api.vaults.list().find((v) => v.id === vaultId)?.name ?? manifest.vaultName;
  const devices: GistDevice[] = manifest.devices.some((d) => d.id === deviceId)
    ? manifest.devices.map((d) => (d.id === deviceId ? { ...d, pushedAt: now } : d))
    : [...manifest.devices, { id: deviceId, label: await getDeviceLabel(), pushedAt: now }];

  await patchFiles(_api.http, pat, gistId, {
    [`device-${deviceId}.b64`]: { filename: `device-${deviceId}.b64`, content: blob },
    "manifest.json": {
      filename: "manifest.json",
      content: JSON.stringify({ ...manifest, vaultName: name, devices }, null, 2),
    },
  });
  _lastSeenPushedAt[seenKey(gistId, deviceId)] = now;
  return Math.round(blob.length * 3 / 4);
}

/** Run `step` for every bound vault; one vault failing never stops the others. */
async function eachVault(step: (vaultId: string, gistId: string, pat: string, deviceId: string) => Promise<unknown>): Promise<string[]> {
  const deviceId = await getDeviceId();
  const failures: string[] = [];
  for (const [vaultId, gistId, pat] of await liveBindings()) {
    try {
      await step(vaultId, gistId, pat, deviceId);
      delete _vaultErrors[vaultId];
    } catch (err) {
      const name = _api.vaults.list().find((v) => v.id === vaultId)?.name ?? vaultId;
      _vaultErrors[vaultId] = errorMessage(err);
      failures.push(`${name}: ${_vaultErrors[vaultId]}`);
    }
  }
  return failures;
}

/** Push every vault to its gist (used on quit). */
export async function push(): Promise<void> {
  let total = 0;
  await eachVault(async (...args) => { total += await pushVault(...args); });
  _gistBlobSizeBytes = total;
}

/** Pull every vault from its gist. */
export async function pull(): Promise<void> {
  await eachVault(pullVault);
}

// ─── Sync cycle ───────────────────────────────────────────────────────────────

export async function syncNow(): Promise<void> {
  if (!(await isConfigured())) return;
  if (_pollInterval === null) startPoll();
  if (_gistStatus === "syncing") return;

  setGistState("syncing");
  let total = 0;
  const failures = await eachVault(async (vaultId, gistId, pat, deviceId) => {
    await pullVault(vaultId, gistId, pat, deviceId);
    total += await pushVault(vaultId, gistId, pat, deviceId);
    await _api.storage.set(`lastSync:${vaultId}`, new Date().toISOString());
  });
  _gistBlobSizeBytes = total;
  await _api.storage.set("lastSync", new Date().toISOString());

  if (failures.length === 0) setGistState("success");
  else if (!navigator.onLine) setGistState("offline");
  else setGistState("error", failures.join("; "));
}

// Values are catalog keys.
const FATAL_STATUS_MESSAGES: Record<number, string> = {
  401: "fatalPatInvalid",
  404: "fatalGistNotFound",
};

function errorMessage(err: unknown): string {
  const fatal = err instanceof GistApiError ? FATAL_STATUS_MESSAGES[err.status] : undefined;
  if (fatal) return _api.i18n.t(fatal);
  return err instanceof Error ? err.message : String(err);
}

// ─── Poll loop ────────────────────────────────────────────────────────────────

export function startPoll() {
  stopPoll();
  if (!_api.isActive()) return;
  _pollInterval = setInterval(() => syncNow().catch(() => {}), POLL_SECONDS * 1000);
}

export function stopPoll() {
  if (_pollInterval !== null) { clearInterval(_pollInterval); _pollInterval = null; }
}
