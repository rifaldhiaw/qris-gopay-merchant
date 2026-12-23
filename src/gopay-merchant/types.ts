import type { SettledPayment } from "../matching";

/** The GoPay Merchant account: the login credentials and the static QRIS. */
export type GopayMerchantConfig = {
  email?: string;
  password?: string;
  qris?: string;
};

/** Reads settled payments; a fake replaces it in tests. */
export type GopayMerchantGateway = {
  history(params: { from: Date; to: Date }): Promise<SettledPayment[]>;
};

/** The account, login cooldown and cached session presence, as a console shows them. */
export type GopayMerchantSettingView = {
  configured: boolean;
  email: string | null;
  hasPassword: boolean;
  qris: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  retryAt: string | null;
  retryMessage: string | null;
  hasAuth: boolean;
  merchantId: string | null;
};
