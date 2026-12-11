import { useTranslation } from "react-i18next";
import { DialogButton, HeroDialog } from "@/components/shared/AdaptiveDialog";
import { useSubscriptionStore } from "@/stores/subscriptionStore";
import { useUIStore } from "@/stores/uiStore";
import { startTrialOrCheckout } from "@/services/promos";
import { usePlanDisplay } from "@/services/planDisplay";
import { AvailableWithPlan } from "@/components/shared/AvailableWithPlan";

/** Fork: multiple vaults are unlocked for everyone, no sign-in needed. Vaults persist locally (vaultStore). */
export function useVaultLimitReached(): boolean {
  return false;
}

export function VaultLimitModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const isCloudAccount = useSubscriptionStore((s) => s.accountMode === "server");
  const openCloudAuth = useUIStore((s) => s.openCloudAuth);
  const { showUpgrade } = usePlanDisplay();

  const upgrade = async () => {
    if (await startTrialOrCheckout("pro", "vault_limit", "vaults")) onClose();
  };
  const signIn = () => {
    onClose();
    openCloudAuth("signin");
  };

  return (
    <HeroDialog
      onClose={onClose}
      icon="lucide:vault"
      title={t("layout.vaultSidebar.multipleVaultsTitle")}
      body={t("layout.vaultSidebar.multipleVaultsBody")}
      solid
      className="flex flex-col gap-4 p-6"
      style={{ width: "min(25rem, 92vw)" }}
    >
      <div className="flex flex-col gap-2">
        {isCloudAccount && !showUpgrade ? <AvailableWithPlan plan="Pro" className="py-2" /> : (
          <DialogButton tone="primary" onClick={isCloudAccount ? () => void upgrade() : signIn}>
            {isCloudAccount ? t("layout.vaultSidebar.upgradeToPro") : t("layout.vaultSidebar.signInOrCreate")}
          </DialogButton>
        )}
        <DialogButton tone="ghost" onClick={onClose}>{t("layout.vaultSidebar.maybeLater")}</DialogButton>
      </div>
    </HeroDialog>
  );
}
