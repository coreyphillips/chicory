import type { SendResult, WalletSnapshot } from '@beignet/wallet-core';
import type { WalletAdapter } from './wallet';
import type { ControllerProfile } from './controllerSelection';
import type { createControllerTransport } from './controllerTransport';

export type ControllerTransport = ReturnType<typeof createControllerTransport>;
export interface ControllerStatus {
  state: 'pending' | 'approved';
  code?: string;
  walletId: string;
  network: string;
  name: string;
  permissions?: { spend: boolean };
  notifications?: {
    apns: boolean;
    unifiedpush: boolean;
    vapidPublicKey?: string;
    receiptDetails?: boolean;
  };
}

export async function controllerStatus(
  profile: ControllerProfile,
  transport: ControllerTransport,
  signal?: AbortSignal,
) {
  const status = await transport.request<ControllerStatus>(
    {
      op: 'status',
      walletId: profile.walletId,
      network: profile.network,
    },
    signal,
  );
  if (
    !status ||
    status.walletId !== profile.walletId ||
    status.network !== profile.network ||
    typeof status.name !== 'string' ||
    (status.state !== 'approved' && status.state !== 'pending') ||
    (status.state === 'approved' &&
      typeof status.permissions?.spend !== 'boolean')
  ) {
    throw Object.assign(
      new Error('Umbrel did not confirm this wallet and its permissions.'),
      { code: 'SCOPE_MISMATCH' },
    );
  }
  return status;
}

export const controllerScope = (p: ControllerProfile) =>
  [p.host, p.network, p.walletId].join(':');

const hostOnly = async (): Promise<never> => {
  throw new Error('Open Chicory on Umbrel to manage this setting.');
};

export function controllerWallet(
  profile: ControllerProfile,
  transport: ControllerTransport,
  canSpend: () => boolean,
): WalletAdapter & { snapshot(signal?: AbortSignal): Promise<WalletSnapshot> } {
  function action<T>(name: string, args: unknown[], signal?: AbortSignal) {
    return transport.request<T>(
      {
        op: 'wallet',
        walletId: profile.walletId,
        network: profile.network,
        action: name,
        args,
      },
      signal,
    );
  }
  function spend() {
    if (!canSpend())
      throw new Error('This phone needs spending permission on Umbrel.');
  }
  return {
    demo: false,
    controllerScope: controllerScope(profile),
    // This descriptive address is never fetched. The authenticated transport owns all I/O.
    connection: {
      url: 'iroh://' + profile.host,
      token: '',
      walletId: profile.walletId,
    },
    selectWallet() {
      throw new Error('Pair the wallet you want to open on Umbrel.');
    },
    async snapshot(signal?: AbortSignal) {
      const snapshot = await action<WalletSnapshot>('snapshot', [], signal);
      if (
        snapshot?.wallet?.id !== profile.walletId ||
        snapshot.wallet.network !== profile.network
      ) {
        throw Object.assign(
          new Error(
            'Umbrel returned a different wallet. Reconnect to continue.',
          ),
          { code: 'SCOPE_MISMATCH' },
        );
      }
      if (
        !Number.isFinite(snapshot.balance?.availableSats) ||
        !Number.isFinite(snapshot.balance?.totalSats) ||
        !Array.isArray(snapshot.activity) ||
        !Number.isFinite(snapshot.updatedAt)
      ) {
        throw new Error('Umbrel returned an incomplete balance or history.');
      }
      return snapshot;
    },
    async quoteMax(input) {
      spend();
      return action('quoteMax', [input]);
    },
    async prepareSend(input) {
      spend();
      return action('prepareSend', [input]);
    },
    async send(review) {
      spend();
      try {
        return await action<SendResult>('send', [review]);
      } catch (error) {
        if ((error as { code?: string })?.code !== 'RESULT_UNCERTAIN')
          throw error;
        return {
          id: review.id,
          status: 'uncertain',
          amountSats: review.amountSats,
          feeSats: review.feeSats,
          feeEstimated: true,
          message:
            'Umbrel may have sent this payment. Check Activity before trying again.',
        };
      }
    },
    quoteReceive(input) {
      return action('quoteReceive', [input ?? {}]);
    },
    receive(quote) {
      return action('receive', [quote]);
    },
    getReceiveStatus(request) {
      return action('getReceiveStatus', [request]);
    },
    importReceiveRequest(uri, hash) {
      return action('importReceiveRequest', hash ? [uri, hash] : [uri]);
    },
    getConfig: hostOnly,
    getRecoveryPhrase: hostOnly,
    getRecoveryStatus: hostOnly,
    listWallets: hostOnly,
    createWallet: hostOnly,
    prepareDrain: hostOnly,
    getDrain: hostOnly,
    cancelDrain: hostOnly,
    updatePrimary: hostOnly,
    listPrimaries: hostOnly,
    addPrimary: hostOnly,
    removePrimary: hostOnly,
    reorderPrimaries: hostOnly,
    setPrimariesThreshold: hostOnly,
    startWallet: hostOnly,
    refreshWallet: hostOnly,
    retrySetup: hostOnly,
    diagnostics: hostOnly,
  };
}
