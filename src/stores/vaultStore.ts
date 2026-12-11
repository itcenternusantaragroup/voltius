import { create, createStore } from "zustand";
import { scopedStore } from "./workspaceWindowScope";
import { persist } from "zustand/middleware";
import { pushSettingsChange, settingsStamp } from "./remoteApplyGuard";
import { assertNotPreviewing } from "@/services/previewGuard";
import { vaultRowToVault, type VaultsSection } from "@/services/vaultSection";
import { isAliveRow, pruneTombstones } from "@/services/syncedRows";
import { PERSONAL_VAULT, withPersonalFirst } from "@/services/vaultLookup";

/** Fork limit: every account may hold up to this many vaults, no sign-in needed. */
export const MAX_VAULTS = 10;

export interface Vault {
  id: string;
  name: string;
  /** Cloud team ID backing this vault, set when user first enables sharing. */
  teamId?: string;
  /** Clock for the `vaults` sync section. Absent on pre-sync entries, which date at the epoch. */
  updatedAt?: string;
}

interface VaultStore {
  vaults: Vault[];
  /** Tombstones, kept so a deletion reaches other devices. */
  deletedVaults: VaultsSection;
  selectedVaultIds: string[];
  toggleVault: (id: string) => void;
  selectVaultOnly: (id: string) => void;
  isSelected: (id: string) => boolean;
  /** Throws once MAX_VAULTS exist. `id` re-creates a known vault (e.g. one bound to a sync gist). */
  addVault: (name: string, id?: string) => Vault;
  renameVault: (id: string, name: string) => void;
  removeVault: (id: string) => void;
  setVaultTeamId: (vaultId: string, teamId: string | null) => void;
  applySyncedVaults: (section: VaultsSection) => void;
  /** Server names of the caller's teams, held in memory only. */
  teamNames: Record<string, string>;
  applyTeamNames: (names: Record<string, string>) => void;
}

const withTeamNames = (vaults: Vault[], names: Record<string, string>): Vault[] =>
  vaults.map((v) => (v.teamId && names[v.teamId] !== undefined ? { ...v, name: names[v.teamId] } : v));

const mainVaultStore = create<VaultStore>()(
  persist(
    (set, get) => ({
      vaults: [PERSONAL_VAULT],
      deletedVaults: {},
      selectedVaultIds: ["personal"],
      teamNames: {},
      applyTeamNames: (names) => set((s) => ({ teamNames: names, vaults: withTeamNames(s.vaults, names) })),
      toggleVault: (id) =>
        set((s) => ({
          selectedVaultIds: s.selectedVaultIds.includes(id)
            ? s.selectedVaultIds.filter((v) => v !== id)
            : [...s.selectedVaultIds, id],
        })),
      selectVaultOnly: (id) => set({ selectedVaultIds: [id] }),
      isSelected: (id) => get().selectedVaultIds.includes(id),
      addVault: (name, id = crypto.randomUUID()) => {
        if (get().vaults.length >= MAX_VAULTS) throw new Error(`You can have at most ${MAX_VAULTS} vaults`);
        if (get().vaults.some((v) => v.id === id)) throw new Error(`Vault "${id}" already exists`);
        const vault: Vault = { id, name, updatedAt: settingsStamp() };
        set((s) => {
          const { [id]: _, ...deletedVaults } = s.deletedVaults;
          return { vaults: [...s.vaults, vault], deletedVaults };
        });
        pushSettingsChange();
        return vault;
      },
      renameVault: (id, name) => {
        assertNotPreviewing();
        set((s) => ({
          vaults: s.vaults.map((v) => v.id === id ? { ...v, name, updatedAt: settingsStamp() } : v),
        }));
        pushSettingsChange();
      },
      removeVault: (id) => {
        if (id === "personal") return;
        set((s) => {
          const gone = s.vaults.find((v) => v.id === id);
          const deletedAt = settingsStamp();
          return {
            vaults: s.vaults.filter((v) => v.id !== id),
            selectedVaultIds: s.selectedVaultIds.filter((v) => v !== id),
            deletedVaults: gone
              ? { ...s.deletedVaults, [id]: { name: gone.name, updatedAt: gone.updatedAt ?? deletedAt, deletedAt } }
              : s.deletedVaults,
          };
        });
        pushSettingsChange();
      },
      setVaultTeamId: (vaultId, teamId) => {
        set((s) => ({
          vaults: s.vaults.map((v) => {
            if (v.id !== vaultId) return v;
            const updatedAt = settingsStamp();
            if (teamId === null) { const { teamId: _, ...rest } = v; return { ...rest, updatedAt }; }
            return { ...v, teamId, updatedAt };
          }),
        }));
        pushSettingsChange();
      },
      // Rows carry their own clocks, so nothing is stamped here. A vault arriving
      // for the first time is also selected: `selectedVaultIds` is device-local and
      // holds only "personal" on a device that has never seen the vault, so syncing
      // it unselected would leave its hosts just as invisible.
      applySyncedVaults: (section) => {
        set((s) => {
          const rows = Object.entries(pruneTombstones(section));
          const alive = rows.filter(([id, row]) => isAliveRow(row) || id === PERSONAL_VAULT.id);
          const dead = rows.filter(([id, row]) => !isAliveRow(row) && id !== PERSONAL_VAULT.id);
          const deadIds = new Set(dead.map(([id]) => id));
          const known = new Set(s.vaults.map((v) => v.id));

          const selectedVaultIds = s.selectedVaultIds.filter((id) => !deadIds.has(id));
          for (const [id] of alive) {
            if (!known.has(id) && !selectedVaultIds.includes(id)) selectedVaultIds.push(id);
          }

          return {
            vaults: withTeamNames(withPersonalFirst(alive.map(([id, row]) => vaultRowToVault(id, row))), s.teamNames),
            deletedVaults: Object.fromEntries(dead),
            selectedVaultIds,
          };
        });
        pushSettingsChange();
      },
    }),
    {
      name: "voltius-vaults",
      partialize: (state) => ({
        vaults: state.vaults.map((v) => (v.teamId ? { ...v, name: "" } : v)),
        deletedVaults: state.deletedVaults,
        selectedVaultIds: state.selectedVaultIds,
      }),
      merge: (persisted, current) => {
        // Nothing is stored yet on a fresh install, and zustand then passes undefined.
        const p = (persisted ?? {}) as { vaults?: Vault[]; deletedVaults?: VaultsSection; selectedVaultIds?: string[] };
        return {
          ...current,
          vaults: withPersonalFirst(p.vaults ?? []),
          deletedVaults: p.deletedVaults ?? {},
          selectedVaultIds: p.selectedVaultIds ?? current.selectedVaultIds,
        };
      },
    }
  )
);

export const useVaultStore = scopedStore<VaultStore, typeof mainVaultStore>(mainVaultStore, (scope) => {
  const local = createStore<VaultStore>((set, get) => ({
    ...mainVaultStore.getState(),
    selectVaultOnly: (id) => set({ selectedVaultIds: [id] }),
    toggleVault: (id) => set(({ selectedVaultIds: ids }) => ({ selectedVaultIds: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] })),
    isSelected: (id) => get().selectedVaultIds.includes(id),
  }));
  scope.cleanup.add(mainVaultStore.subscribe(({ vaults, deletedVaults, teamNames }, prev) => {
    if (vaults === prev.vaults && deletedVaults === prev.deletedVaults && teamNames === prev.teamNames) return;
    // Invited teams can be selected without a local vault row.
    const ids = local.getState().selectedVaultIds.filter((id) => !deletedVaults[id]);
    local.setState({ vaults, deletedVaults, teamNames, selectedVaultIds: ids });
  }));
  return local;
});
