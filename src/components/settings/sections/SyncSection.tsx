import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Toggle } from "@/components/shared/Toggle";
import type { SyncStatus } from "@/services/sync";
import { useSyncProviders } from "@/hooks/useSyncProviders";
import { useSyncNow } from "@/hooks/useSyncProviderPanel";
import { runSyncProviderAction } from "@/services/syncProviderAction";
import type { SyncProviderView } from "@/services/syncProviders";
import { useSyncPrefsStore, SYNC_OBJECT_TYPES, LOCAL_ONLY_SYNC_TYPES } from "@/stores/syncPrefsStore";
import { ManagedNote, ManagedWhen } from "@/components/shared/ManagedNote";
import { usePolicyLock, usePolicyRefresh } from "@/stores/policyStore";
import { SETTINGS_ROW_BUTTON, SettingsGroup } from "./shared";
import { setLocalSyncPaused, useLocalNetworkStatus } from "@/hooks/useLocalNetworkStatus";
import { openPairDeviceDialog } from "@/stores/pairDeviceDialogStore";
import { formatTime } from "@/utils/localeFormat";
import { SettingMark } from "@/components/settings/Setting";

function syncStateLine(t: TFunction, s: { status: SyncStatus; lastSync: Date | null; error: string | null }): string {
  switch (s.status) {
    case "syncing": return t("settings.sync.active.syncing");
    case "error": return t("settings.sync.active.error", { error: s.error ?? "unknown" });
    case "success": return s.lastSync ? t("settings.sync.active.lastSync", { time: formatTime(s.lastSync) }) : "";
    case "partial": return [syncStateLine(t, { ...s, status: "success" }), s.error ?? t("layout.sync.status.partial")].filter(Boolean).join(" · ");
    case "offline": return s.error ? t("settings.sync.active.offlineDetail", { error: s.error }) : t("settings.sync.active.offline");
    default: return t("settings.sync.active.idle");
  }
}

function SyncNowButton({ provider }: { provider: SyncProviderView }) {
  const { t } = useTranslation();
  const { available, busy: syncing, run } = useSyncNow(provider);
  if (!available) return null;

  return (
    <button
      onClick={run}
      disabled={syncing}
      className="flex items-center gap-1.5 px-2 py-1 rounded-lg transition-colors shrink-0 bg-(--t-bg-input)"
      style={{
        color: provider.state.status === "error" ? "var(--t-status-error)" : "var(--t-text-muted)",
        opacity: syncing ? 0.5 : 1,
      }}
    >
      <Icon icon="lucide:refresh-cw" width={18} />
      {t("settings.sync.active.syncNow")}
    </button>
  );
}

function PluginProviderRow({ provider }: { provider: SyncProviderView }) {
  const { t } = useTranslation();
  const { availability, state, action } = provider;
  const sub = availability === "disabled" ? t("layout.sync.pluginDisabled")
    : availability === "not_configured" ? t("layout.sync.notConfigured")
    : syncStateLine(t, state);

  return (
    <div data-sync-provider={provider.id} className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="flex items-center gap-2.5 min-w-0">
        <Icon icon={provider.icon} width={16} className="shrink-0 text-(--t-text-muted)" />
        <div className="min-w-0">
          <p className="text-sm font-medium text-(--t-text-primary)">{provider.label}</p>
          <p className="text-xs mt-0.5 text-(--t-text-dim)">{sub}</p>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {action && (
          <button
            onClick={() => runSyncProviderAction(action)}
            className={SETTINGS_ROW_BUTTON}
          >
            {t(availability === "disabled" ? "layout.sync.enableArrow" : "layout.sync.configureArrow")}
          </button>
        )}
        <SyncNowButton provider={provider} />
      </div>
    </div>
  );
}

function SyncToggleRow({ domain, policyKey, settingId, label, sub, ariaLabel, checked, onChange }: {
  /** Stable hook for tests and UI automation; also the handler key for settings rows. */
  domain: string;
  policyKey?: string;
  /** Registry entry whose changed dot and reset sit next to the label. */
  settingId?: string;
  label: string;
  sub: string;
  /** Defaults to "Sync <label>", which is wrong for a row that does not switch a kind of data. */
  ariaLabel?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  const toggle = <Toggle checked={checked} onChange={onChange} aria-label={ariaLabel ?? t("settings.sync.quickToggleLabel", { label })} />;
  const lock = usePolicyLock(policyKey ?? "");
  return (
    <div data-sync-domain={domain} data-setting-row data-ripple className="relative flex items-center justify-between gap-3 px-4 py-3">
      <div>
        <p className="text-sm font-medium text-(--t-text-primary)">{settingId ? <SettingMark id={settingId}>{label}</SettingMark> : label}</p>
        <p className="text-xs mt-0.5 text-(--t-text-dim)">{sub}</p>
        {lock.locked && <ManagedNote className="mt-1" teams={lock.teams} />}
      </div>
      <ManagedWhen locked={lock.locked} note={false}>{toggle}</ManagedWhen>
    </div>
  );
}

function LocalNetworkGroup() {
  const { t } = useTranslation();
  const { hidden, canPair, isPaused, line, fix } = useLocalNetworkStatus();
  if (hidden) return null;

  return (
    <div>
      <SettingsGroup title={t("layout.sync.local.title")} divided>
        <div data-lan-status className="flex items-center justify-between gap-3 px-4 py-3">
          <div>
            <p className="text-sm font-medium text-(--t-text-primary)">{t("settings.sync.local.title")}</p>
            <p className="text-xs mt-0.5" style={{ color: line.color }}>{line.label}</p>
          </div>
          {fix && (
            <button
              onClick={fix.onTap}
              className={SETTINGS_ROW_BUTTON}
            >
              {fix.label}
            </button>
          )}
        </div>
        <SyncToggleRow
          domain="lanPause"
          label={t("layout.sync.local.pause")}
          sub={t("settings.sync.local.pauseSub")}
          ariaLabel={t("layout.sync.local.pause")}
          checked={isPaused}
          onChange={setLocalSyncPaused}
        />
        {canPair && (
          <div data-setting-row className="flex items-center justify-between gap-3 px-4 py-3">
            <div>
              <p className="text-sm font-medium text-(--t-text-primary)">{t("layout.sync.local.pair.title")}</p>
              <p className="text-xs mt-0.5 text-(--t-text-dim)">{t("settings.sync.local.pairSub")}</p>
            </div>
            <button
              data-sync-pair
              onClick={openPairDeviceDialog}
              className="min-h-11 text-xs px-2.5 py-1 rounded-md font-medium shrink-0 bg-(--t-accent) text-(--t-on-accent) hover:opacity-85 transition-opacity"
            >
              {t("layout.sync.local.pair.title")}
            </button>
          </div>
        )}
      </SettingsGroup>
      <p className="text-xs mt-2 px-1 text-(--t-text-muted)">{t("settings.sync.local.footer")}</p>
    </div>
  );
}

export default function SyncSection() {
  const { t } = useTranslation();
  const { setSyncType, isTypeSynced } = useSyncPrefsStore();
  usePolicyRefresh();

  // Fork: the per-vault GitHub Gist plugin is the only provider. Voltius cloud and
  // catalog providers (Cloudflare, S3, …) are gone, and every settings domain plus
  // port forwards and plugins are local-only, so they have no toggle here.
  const pluginProviders = useSyncProviders().providers;

  return (
    <div className="p-6 space-y-6">
      <LocalNetworkGroup />

      {pluginProviders.length > 0 && (
        <SettingsGroup title={t("settings.sync.providersTitle")} divided>
          {pluginProviders.map((provider) => <PluginProviderRow key={provider.id} provider={provider} />)}
        </SettingsGroup>
      )}

      <div>
        <SettingsGroup title={t("settings.sync.prefsTitle")} divided>
          {SYNC_OBJECT_TYPES.filter(({ id }) => !LOCAL_ONLY_SYNC_TYPES.has(id)).map(({ id }) => (
            <SyncToggleRow
              key={id}
              domain={id}
              policyKey={`sync.types.${id}`}
              settingId={`sync.type.${id}`}
              label={t(`settings.sync.objectType.${id}.label`)}
              sub={t(`settings.sync.objectType.${id}.sub`)}
              checked={isTypeSynced(id)}
              onChange={(v) => setSyncType(id, v)}
            />
          ))}
        </SettingsGroup>
        <p className="text-xs mt-2 px-1 text-(--t-text-muted)">
          {t("settings.sync.prefsFooter")}
        </p>
      </div>
    </div>
  );
}
