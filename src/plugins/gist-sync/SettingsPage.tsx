import { writeClipboard } from "./clipboard";
import { openExternal } from "./openExternal";
import React, { useEffect, useState } from "react";
import { useAutosave, useCopiedFlash, useT, Icon, InfoTooltip, StatusDot } from "@voltius/ui";
import type { PluginAPI } from "@/plugins/api";
import {
  createVaultGist,
  linkExistingGist,
  unlinkVault,
  deleteVaultGist,
  removeDevice,
  syncNow,
  getVaultGists,
  getVaultCredentials,
  setVaultCredentials,
  getVaultSyncInfo,
  getVaultManifest,
  getDeviceId,
  type VaultGists,
  type VaultSyncInfo,
} from "./sync-engine";
import { listVoltiusGists, type GistDevice } from "./gist-api";
import type { PluginVault } from "@/plugins/api";

// Mirrors MAX_VAULTS in src/stores/vaultStore.ts (plugins can't import app stores).
const MAX_VAULTS = 10;

// @voltius/ui exports exactly Icon/InfoTooltip/useAutosave (no SaveState) — derive it.
type SaveState = ReturnType<typeof useAutosave>["saveState"];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function Btn({
  children,
  onClick,
  disabled,
  variant = "primary",
  small,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  variant?: "primary" | "secondary" | "danger";
  small?: boolean;
}) {
  const base =
    "rounded-lg font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default";
  const size = small ? "px-3 py-1 text-xs" : "px-4 py-2 text-sm";
  const colors =
    variant === "primary"
      ? "bg-(--t-accent) text-(--t-on-accent) hover:bg-(--t-accent-hover)"
      : variant === "danger"
        ? "bg-transparent border border-(--t-status-error) text-(--t-status-error) hover:bg-[color-mix(in_srgb,var(--t-status-error)_10%,transparent)]"
        : "bg-(--t-bg-elevated) border border-(--t-border) text-(--t-text-muted) hover:border-(--t-border-hover)";
  return (
    <button className={`${base} ${size} ${colors}`} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

function SaveIndicator({ saveState }: { saveState: SaveState }) {
  if (saveState === "dirty" || saveState === "saving")
    return <Icon icon="lucide:loader-circle" width={13} className="animate-spin text-(--t-text-dim)" />;
  if (saveState === "saved")
    return <Icon icon="lucide:check" width={13} className="text-(--t-status-connected)" />;
  return null;
}

function SecretInput({
  label,
  labelSuffix,
  value,
  onChange,
  placeholder,
  hint,
  saveState,
}: {
  label: string;
  labelSuffix?: React.ReactNode;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  hint?: React.ReactNode;
  saveState?: SaveState;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-1.5 text-xs font-medium text-(--t-text-muted)">
        {label}{labelSuffix}
      </label>
      <div className="relative flex items-center">
        <input
          type={show ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="form-input w-full px-3 py-2 pr-16 rounded-lg text-sm outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary)"
          onFocus={(e) => (e.currentTarget.style.borderColor = "var(--t-accent)")}
          onBlur={(e) => (e.currentTarget.style.borderColor = "var(--t-border)")}
        />
        <div className="absolute right-2 flex items-center gap-1.5">
          {saveState && <SaveIndicator saveState={saveState} />}
          <button
            type="button"
            className="text-(--t-text-dim) hover:text-(--t-text-muted)"
            onClick={() => setShow((s) => !s)}
            tabIndex={-1}
          >
            <Icon icon={show ? "lucide:eye-off" : "lucide:eye"} width={14} />
          </button>
        </div>
      </div>
      {hint && <p className="text-xs text-(--t-text-dim)">{hint}</p>}
    </div>
  );
}

/** A catalog string whose {{name}} placeholders are styled elements, not text. */
function Rich({ text, nodes }: { text: string; nodes: Record<string, React.ReactNode> }) {
  return (
    <>
      {text.split(/\{\{(\w+)\}\}/).map((part, i) =>
        i % 2 ? <React.Fragment key={i}>{nodes[part]}</React.Fragment> : part,
      )}
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <span className="text-sm text-(--t-text-muted) shrink-0">{label}</span>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}

// ─── GistActions ──────────────────────────────────────────────────────────────

function GistActions({
  gistId,
  isConfirmingDelete,
  isDeleting,
  onUnlink,
  onDeleteRequest,
  onDeleteConfirm,
  onDeleteCancel,
  t,
}: {
  gistId: string;
  isConfirmingDelete: boolean;
  isDeleting: boolean;
  onUnlink: () => void;
  onDeleteRequest: () => void;
  onDeleteConfirm: () => void;
  onDeleteCancel: () => void;
  t: PluginAPI["i18n"]["t"];
}) {
  const url = `https://gist.github.com/${gistId}`;
  const shortId = `${gistId.slice(0, 8)}…`;
  const { copied, flash } = useCopiedFlash(1500);
  const iconBtn = "p-1 rounded-sm text-(--t-text-dim) hover:text-(--t-text-muted) hover:bg-(--t-bg-card-hover) transition-colors cursor-pointer";

  if (isConfirmingDelete) {
    return (
      <div className="flex items-center gap-2">
        <span className="text-xs text-(--t-status-error)">
          <Rich text={t("confirmDelete")} nodes={{ id: <span className="font-mono">{shortId}</span> }} />
        </span>
        <Btn variant="secondary" small onClick={onDeleteCancel} disabled={isDeleting}>{t("cancel")}</Btn>
        <Btn variant="danger" small onClick={onDeleteConfirm} disabled={isDeleting}>
          {isDeleting ? t("deleting") : t("delete")}
        </Btn>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <Icon icon="custom:github" width={13} className="text-(--t-text-dim)" />
      <span className="text-sm font-mono text-(--t-text-primary)">{shortId}</span>
      <button type="button" onClick={() => openExternal(url)} className={iconBtn} title={t("openOnGitHub")}>
        <Icon icon="lucide:external-link" width={12} />
      </button>
      <button type="button" onClick={() => writeClipboard(url).then(() => flash())} className={iconBtn} title={t("copyGistUrl")}>
        <Icon icon={copied ? "lucide:check" : "lucide:copy"} width={12} className={copied ? "text-(--t-status-connected)" : ""} />
      </button>
      <button type="button" onClick={onUnlink} className={iconBtn} title={t("unlink")}>
        <Icon icon="lucide:unlink" width={12} />
      </button>
      <button type="button" onClick={onDeleteRequest} className={`${iconBtn} hover:text-(--t-status-error)`} title={t("deleteFromGitHub")}>
        <Icon icon="lucide:trash-2" width={12} />
      </button>
    </div>
  );
}

// ─── Shared bits ──────────────────────────────────────────────────────────────

const CARD = "flex flex-col gap-3 p-4 rounded-xl bg-(--t-bg-elevated) border border-(--t-border)";
const CARD_TITLE = "text-xs font-semibold text-(--t-text-muted) uppercase tracking-wide";
const LINK_NEW = "__link__";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className={CARD}>
      <p className={CARD_TITLE}>{title}</p>
      {children}
    </div>
  );
}

function ErrorBox({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="px-3 py-2 rounded-lg text-sm text-(--t-status-error) border border-(--t-status-error) bg-[color-mix(in_srgb,var(--t-status-error)_8%,transparent)]">
      {text}
    </div>
  );
}

function TokenHint({ t }: { t: PluginAPI["i18n"]["t"] }) {
  return (
    <>
      <Rich text={t("patScope")} nodes={{ scope: <code className="text-(--t-accent)">gist</code> }} />{" "}
      <button
        type="button"
        onClick={() => openExternal("https://github.com/settings/tokens")}
        className="text-(--t-accent) hover:underline"
      >
        github.com/settings/tokens
      </button>
    </>
  );
}

function CredentialFields({ api, pat, setPat, passphrase, setPassphrase }: {
  api: PluginAPI;
  pat: string;
  setPat: (v: string) => void;
  passphrase: string;
  setPassphrase: (v: string) => void;
}) {
  const t = useT(api);
  return (
    <>
      <SecretInput label={t("patLabel")} value={pat} onChange={setPat} placeholder="github_pat_…" hint={<TokenHint t={t} />} />
      <SecretInput
        label={t("passphraseLabel")}
        labelSuffix={
          <>
            <span className="font-normal text-(--t-text-dim)">{t("optional")}</span>
            <InfoTooltip text={t("passphraseTooltip")} />
          </>
        }
        value={passphrase}
        onChange={setPassphrase}
        placeholder={t("passphrasePlaceholder")}
        hint={t("passphraseHint")}
      />
    </>
  );
}

// ─── One vault: credentials, gist, sync, devices ──────────────────────────────

function VaultPanel({ api, vaultId, gistId, onChanged }: {
  api: PluginAPI;
  vaultId: string;
  gistId: string | undefined;
  onChanged: () => Promise<void>;
}) {
  const t = useT(api);
  const [pat, setPat] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [savedPat, setSavedPat] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [info, setInfo] = useState<VaultSyncInfo>({ lastSync: null, error: null });
  const [devices, setDevices] = useState<GistDevice[]>([]);
  const [myDeviceId, setMyDeviceId] = useState("");

  const loadStatus = async () => {
    setInfo(await getVaultSyncInfo(vaultId));
    if (!gistId) return setDevices([]);
    try {
      setDevices((await getVaultManifest(vaultId))?.devices ?? []);
    } catch (e) {
      setError(message(e));
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      const [creds, deviceId] = await Promise.all([getVaultCredentials(vaultId), getDeviceId()]);
      if (!active) return;
      setPat(creds.pat ?? "");
      setPassphrase(creds.passphrase ?? "");
      setSavedPat(!!creds.pat);
      setMyDeviceId(deviceId);
      await loadStatus();
    })();
    return () => { active = false; };
  }, [vaultId, gistId]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };

  const saveCredentials = () => run(async () => {
    await setVaultCredentials(vaultId, pat, passphrase);
    setSavedPat(!!pat.trim());
    api.notifications.toast(t("credentialsSaved"), { severity: "success" });
  });

  const create = () => run(async () => {
    await createVaultGist(vaultId);
    await onChanged();
    api.notifications.toast(t("gistCreated"), { severity: "success" });
    syncNow().catch(() => {});
  });

  const unlink = () => run(async () => { await unlinkVault(vaultId); await onChanged(); });

  const remove = () => run(async () => {
    await deleteVaultGist(vaultId);
    setConfirmDelete(false);
    await onChanged();
    api.notifications.toast(t("gistDeleted"), { severity: "success" });
  });

  const syncVaults = () => run(async () => { await syncNow(); await loadStatus(); });

  const dropDevice = (device: GistDevice) => run(async () => {
    await removeDevice(vaultId, device.id);
    setDevices((d) => d.filter((x) => x.id !== device.id));
    api.notifications.toast(t("deviceRemoved", { name: device.label }), { severity: "info" });
  });

  return (
    <>
      <ErrorBox text={error} />

      <Card title={t("credentials")}>
        <CredentialFields api={api} pat={pat} setPat={setPat} passphrase={passphrase} setPassphrase={setPassphrase} />
        <div className="flex justify-end">
          <Btn onClick={saveCredentials} disabled={busy}>{t("save")}</Btn>
        </div>
      </Card>

      <Card title={t("gist")}>
        {gistId ? (
          <GistActions
            gistId={gistId}
            isConfirmingDelete={confirmDelete}
            isDeleting={busy}
            onUnlink={unlink}
            onDeleteRequest={() => setConfirmDelete(true)}
            onDeleteConfirm={remove}
            onDeleteCancel={() => setConfirmDelete(false)}
            t={t}
          />
        ) : (
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm text-(--t-text-dim)">{t("notSynced")}</span>
            <Btn onClick={create} disabled={busy || !savedPat}>{busy ? t("creating") : t("createVaultGist")}</Btn>
          </div>
        )}
      </Card>

      {gistId && (
        <Card title={t("sync")}>
          <Row label={t("status")}>
            <StatusDot tone={info.error ? "error" : "connected"} />
            <span className="text-sm text-(--t-text-primary)">
              {info.error ?? (info.lastSync
                ? t("syncedAgo", { time: api.i18n.formatRelativeTime(new Date(info.lastSync)) })
                : t("notYetSynced"))}
            </span>
          </Row>
          <Row label={t("pollInterval")}>
            <span className="text-sm text-(--t-text-primary)">{t("autoSync")}</span>
          </Row>
          <div className="flex justify-end">
            <Btn onClick={syncVaults} disabled={busy}>{busy ? t("syncing") : t("syncNow")}</Btn>
          </div>
        </Card>
      )}

      {gistId && devices.length > 0 && (
        <Card title={t("vaultDevices", { count: devices.length })}>
          <div className="flex flex-col gap-1">
            {devices.map((device) => {
              const isMe = device.id === myDeviceId;
              return (
                <div key={device.id} className="flex items-center justify-between gap-2 py-1.5 px-2 rounded-lg">
                  <div className="flex items-center gap-2 min-w-0">
                    <Icon icon={isMe ? "lucide:monitor-check" : "lucide:monitor"} width={14} className="shrink-0 text-(--t-text-dim)" />
                    <div className="min-w-0">
                      <p className="text-sm text-(--t-text-primary) truncate">
                        {device.label}
                        {isMe && <span className="ml-1.5 text-xs text-(--t-accent)">{t("thisDevice")}</span>}
                      </p>
                      <p className="text-xs text-(--t-text-dim)">
                        {t("lastPush", { time: api.i18n.formatRelativeTime(new Date(device.pushedAt)) })}
                      </p>
                    </div>
                  </div>
                  {!isMe && <Btn variant="danger" small onClick={() => dropDevice(device)} disabled={busy}>{t("remove")}</Btn>}
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </>
  );
}

// ─── Link a gist made on another device ───────────────────────────────────────

function LinkPanel({ api, bound, onLinked }: {
  api: PluginAPI;
  bound: Set<string>;
  onLinked: (vaultId: string) => Promise<void>;
}) {
  const t = useT(api);
  const [pat, setPat] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [gistInput, setGistInput] = useState("");
  const [detected, setDetected] = useState<{ id: string; url: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    if (!pat.trim()) return setError(t("errPatFirst"));
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };

  const link = (gistId: string) => run(async () => {
    const vaultId = await linkExistingGist(pat.trim(), passphrase, gistId);
    const name = api.vaults.list().find((v) => v.id === vaultId)?.name ?? vaultId;
    api.notifications.toast(t("gistLinkedTo", { vault: name }), { severity: "success" });
    syncNow().catch(() => {});
    await onLinked(vaultId);
  });

  const detect = () => run(async () => {
    const found = await listVoltiusGists(api.http, pat.trim());
    setDetected(found);
    if (found.length === 0) setError(t("errNoGistsFound"));
  });

  return (
    <>
      <ErrorBox text={error} />
      <Card title={t("linkTitle")}>
        <p className="text-xs text-(--t-text-dim) -mt-1">{t("linkHint")}</p>
        <CredentialFields api={api} pat={pat} setPat={setPat} passphrase={passphrase} setPassphrase={setPassphrase} />
        <div className="flex gap-2 items-center">
          <input
            type="text"
            value={gistInput}
            onChange={(e) => setGistInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && gistInput.trim() && link(gistIdOf(gistInput))}
            placeholder={t("linkPlaceholder")}
            className="form-input flex-1 px-3 py-2 rounded-lg text-sm outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary)"
          />
          <Btn onClick={() => link(gistIdOf(gistInput))} disabled={!gistInput.trim() || busy}>{t("link")}</Btn>
          <Btn variant="secondary" onClick={detect} disabled={busy}>{busy ? t("detecting") : t("autoDetect")}</Btn>
        </div>
        {detected !== null && detected.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <p className="text-xs text-(--t-text-dim)">{t("foundGists", { count: detected.length })}</p>
            {detected.map((g) => (
              <div key={g.id} className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-(--t-border) bg-(--t-bg-base)">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Icon icon="custom:github" width={13} className="shrink-0 text-(--t-text-dim)" />
                  <span className="text-sm font-mono text-(--t-text-primary)">{g.id.slice(0, 8)}…</span>
                  <button type="button" onClick={() => openExternal(g.url)} className="text-(--t-text-dim) hover:text-(--t-accent)" title={t("openOnGitHub")}>
                    <Icon icon="lucide:external-link" width={11} />
                  </button>
                </div>
                {bound.has(g.id)
                  ? <span className="text-xs text-(--t-text-dim) opacity-60">{t("linked")}</span>
                  : <Btn small onClick={() => link(g.id)} disabled={busy}>{t("link")}</Btn>}
              </div>
            ))}
          </div>
        )}
      </Card>
    </>
  );
}

// ─── Factory ──────────────────────────────────────────────────────────────────

export function createSettingsPage(api: PluginAPI): React.FC {
  return function GistSyncSettings() {
    const t = useT(api);
    const [vaults, setVaults] = useState<PluginVault[]>([]);
    const [bindings, setBindings] = useState<VaultGists>({});
    const [selected, setSelected] = useState<string>("personal");

    const refresh = async () => {
      setVaults(api.vaults.list().filter((v) => !v.team));
      setBindings(await getVaultGists());
    };
    useEffect(() => { refresh(); }, []);

    const current = vaults.find((v) => v.id === selected);

    return (
      <div className="flex flex-col gap-6 max-w-lg">
        <div className="flex items-center gap-2">
          <Icon icon="custom:github" width={20} className="text-(--t-text-primary)" />
          <h2 className="text-base font-semibold text-(--t-text-primary)">{t("settingsLabel")}</h2>
        </div>
        <p className="text-sm text-(--t-text-dim) -mt-4">{t("intro")}</p>

        {/* Vault picker: every section below belongs to the chosen vault only */}
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-(--t-text-muted)">
            {t("vaultsTitle", { count: vaults.length, max: MAX_VAULTS })}
          </label>
          <select
            value={current || selected === LINK_NEW ? selected : ""}
            onChange={(e) => setSelected(e.target.value)}
            className="form-input px-3 py-2 rounded-lg text-sm outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary)"
          >
            {vaults.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}{bindings[v.id] ? "" : ` — ${t("notSynced")}`}
              </option>
            ))}
            <option value={LINK_NEW}>{t("linkFromOtherDevice")}</option>
          </select>
          <p className="text-xs text-(--t-text-dim)">{t("vaultsHint")}</p>
        </div>

        {selected === LINK_NEW ? (
          <LinkPanel
            api={api}
            bound={new Set(Object.values(bindings))}
            onLinked={async (vaultId) => { await refresh(); setSelected(vaultId); }}
          />
        ) : current ? (
          <VaultPanel key={current.id} api={api} vaultId={current.id} gistId={bindings[current.id]} onChanged={refresh} />
        ) : null}
      </div>
    );
  };
}

/** A gist id from a bare id or a gist.github.com URL. */
function gistIdOf(input: string): string {
  return input.trim().replace(/\/+$/, "").split("/").pop() ?? "";
}
