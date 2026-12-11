# Fork patches

This branch (`custom`) is the official Voltius code plus the patches below.
`Update Fork.cmd` re-applies them on every official release. When it stops on a
conflict, resolve it with this file and `fork-conflicts.txt` only: keep the
official change and re-apply the patch's intent.

## 1. Up to 10 local vaults, no sign-in
- Intent: anyone can create up to 10 vaults; no Pro plan, no sign-in.
- `src/stores/vaultStore.ts` (`MAX_VAULTS`, `addVault(name, id?)` throws at the cap),
  `src/components/shared/VaultLimitModal.tsx` (plain "limit reached" dialog),
  `layout.vaultSidebar.vaultLimitTitle/Body` in every `src/i18n/locales/*/layout.json`.

## 2. Per-vault GitHub Gist sync
- Intent: each vault has its own GitHub token, passphrase and gists. A vault can hold
  several gists with Import/Export roles (pull from the import gist, push to every
  export gist). A gist's manifest names its vault (`vaultId`); sync refuses any gist
  bound to another vault. Only that vault's objects and their secrets are exported or
  accepted. Poll interval editable, default 60 s.
- Plugin: `src/plugins/gist-sync/*` (version 9.0.0 so the official plugin never replaces it).
- Plumbing: `exportState/importStates(..., { vaultId })` in `src/plugins/runtime.ts` and
  `src/plugins/api.ts`; `foreignToVault` / `restrictToVault` in `src/services/syncExclusion.ts`;
  `entity_files_only` in `backup_export` (`src-tauri/src/commands/sync.rs`);
  `vaults.create(name, { id })` in `src/plugins/domains/vaults.ts` and `src/services/vaultObjectStores.ts`.

## 3. Gist sync is the only sync, always on
- Intent: Voltius cloud sync (Pro) is off for good; Cloudflare, S3 and every other
  sync plugin never load; the gist plugin cannot be disabled or uninstalled.
- `PERSONAL_CLOUD_SYNC = false` in `src/services/sync.ts`;
  `ONLY_SYNC_PROVIDER_ID` in `src/services/syncProviders.ts` and the load refusal in
  `loadPlugin` (`src/plugins/runtime.ts`); `src/plugins/alwaysOn.ts` used by
  `pluginLock` / `installLocked` (`src/stores/pluginRegistryStore.ts`) and `src/plugins/seeded.ts`.

## 4. Settings stay local
- Intent: themes, interface, shortcuts, app settings, recent people, SFTP pairs,
  port forwarding and plugins never sync, and the UI offers no switch for them.
- `isDomainSynced` / `isTypeSynced` in `src/stores/syncPrefsStore.ts`,
  `LOCAL_ONLY_SYNC_TYPES` in `src/stores/syncDomains.ts`, `VAULT_SYNC_FILES` in runtime.ts;
  UI removed from `src/components/settings/sections/SyncSection.tsx`, `shared.tsx`,
  `AppearanceSection.tsx` and `src/components/settings/registry/entries.ts`.
- Upstream tests for the removed features are skipped with a `// fork:` comment.

## 5. Updates come from this fork
- `src-tauri/tauri.conf.json`: updater endpoint is this repo's releases,
  `createUpdaterArtifacts: false`.
