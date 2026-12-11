// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import { VaultLimitModal, useVaultLimitReached } from "./VaultLimitModal";
import { MAX_VAULTS, useVaultStore } from "@/stores/vaultStore";

const initial = useVaultStore.getState();
afterEach(() => {
  cleanup();
  useVaultStore.setState(initial, true);
});

test("vault_limit_reached_only_at_max_vaults_and_store_refuses_more", () => {
  const { result, rerender } = renderHook(() => useVaultLimitReached());
  expect(result.current).toBe(false);
  for (let i = useVaultStore.getState().vaults.length; i < MAX_VAULTS; i++) useVaultStore.getState().addVault(`v${i}`);
  rerender();
  expect(result.current).toBe(true);
  expect(() => useVaultStore.getState().addVault("one too many")).toThrow();
});

test("vault_limit_modal_only_closes", () => {
  const onClose = vi.fn();
  render(<VaultLimitModal onClose={onClose} />);
  fireEvent.click(screen.getByText("common.action.close"));
  expect(onClose).toHaveBeenCalled();
});
