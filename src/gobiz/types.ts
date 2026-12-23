/** The GoBiz merchant account: the login credentials and the static QRIS. */
export type GobizConfig = {
  email?: string;
  password?: string;
  qris?: string;
};

/** One settled QRIS payment read from GoBiz's merchant history. */
export type GobizTransaction = {
  transactionId: string;
  amount: number;
  at: Date;
};

/** Reads settled payments; a fake replaces it in tests. */
export type GobizGateway = {
  history(params: { from: Date; to: Date }): Promise<GobizTransaction[]>;
};

/** The account, login cooldown and cached session, as a console shows them. */
export type GobizSettingView = {
  configured: boolean;
  email: string | null;
  hasPassword: boolean;
  qris: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  retryAt: string | null;
  retryMessage: string | null;
  authToken: string | null;
  merchantId: string | null;
};
