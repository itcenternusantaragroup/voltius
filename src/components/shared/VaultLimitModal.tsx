import { useTranslation } from "react-i18next";
import { DialogButton, HeroDialog } from "@/components/shared/AdaptiveDialog";
import { MAX_VAULTS, useVaultStore } from "@/stores/vaultStore";

/** Fork: no sign-in or plan needed; every account may hold up to MAX_VAULTS local vaults. */
export function useVaultLimitReached(): boolean {
  return useVaultStore((s) => s.vaults.length >= MAX_VAULTS);
}

export function VaultLimitModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <HeroDialog
      onClose={onClose}
      icon="lucide:vault"
      title={t("layout.vaultSidebar.vaultLimitTitle", { max: MAX_VAULTS })}
      body={t("layout.vaultSidebar.vaultLimitBody", { max: MAX_VAULTS })}
      solid
      className="flex flex-col gap-4 p-6"
      style={{ width: "min(25rem, 92vw)" }}
    >
      <DialogButton tone="ghost" onClick={onClose}>{t("common.action.close")}</DialogButton>
    </HeroDialog>
  );
}
