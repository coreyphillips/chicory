import React from 'react';
import {
  AppState,
  DeviceEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import { ControllerPreferences } from '../src/scenes/settings/ControllerPreferences';
import { ToggleRow } from '../src/scenes/settings/hub';
import {
  forgetControllerAlerts,
  useControllerReceiptAlerts,
  useDiscardControllerReceiptTaps,
  type ReceiptSubscription,
} from '../src/services/controllerReceiptAlerts';

const scope = 'host:regtest:wallet';
const initial = { enabled: false, removePending: false };
let snapshot: {
  enabled: boolean;
  removePending: boolean;
  showDetails?: boolean;
  subscription?: ReceiptSubscription;
  tap?: boolean;
};
const bridge = {
  read: jest.fn(async () => snapshot),
  resume: jest.fn(async () => {}),
  enable: jest.fn(async () => {
    snapshot = {
      enabled: true,
      removePending: false,
      subscription: token('first'),
    };
  }),
  disable: jest.fn(async (_scope: string, pending: boolean) => {
    snapshot = { enabled: false, removePending: pending };
  }),
  setShowDetails: jest.fn(async (_scope: string, show: boolean) => {
    const subscription = snapshot.subscription;
    if (subscription?.provider !== 'unifiedpush')
      throw new Error('No Android enrollment');
    const { endpoint, keys } = subscription;
    snapshot = {
      ...snapshot,
      showDetails: show,
      subscription: {
        provider: 'unifiedpush',
        endpoint,
        keys,
        ...(show ? { showDetails: true } : {}),
      },
    };
  }),
  acknowledge: jest.fn(async () => {
    snapshot = initial;
  }),
};
const token = (value: string): ReceiptSubscription => ({
  provider: 'apns',
  token: value,
  environment: 'development',
  binding: 'test-binding',
});
const send = jest.fn(async (_subscription: ReceiptSubscription | null) => {});
const onOpenActivity = jest.fn();
let control: ReturnType<typeof useControllerReceiptAlerts>;
let root: ReactTestRenderer;
function Probe({ selected }: { selected: string | null }) {
  control = useControllerReceiptAlerts({
    scope: selected,
    send,
    onOpenActivity,
  });
  return null;
}
async function mount(selected: string | null = scope) {
  await act(async () => {
    root = create(<Probe selected={selected} />);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  snapshot = initial;
  NativeModules.ChicoryReceiptAlerts = bridge;
  AppState.currentState = 'active';
});
afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  jest.useRealTimers();
  delete NativeModules.ChicoryReceiptAlerts;
});

it('requires an opted-in pairing and re-registers a rotated token only once', async () => {
  await mount(null);
  expect(bridge.read).not.toHaveBeenCalled();
  await act(async () => root.update(<Probe selected={scope} />));
  expect(send).not.toHaveBeenCalled();
  await act(async () => control.toggle());
  expect(send).toHaveBeenCalledWith(token('first'));
  snapshot = { ...snapshot, subscription: token('rotated') };
  await act(async () => {
    await jest.advanceTimersByTimeAsync(20_000);
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(20_000);
  });
  expect(send.mock.calls).toEqual([[token('first')], [token('rotated')]]);
});

it('opts an existing Android subscription in and removes its details after a lost acknowledgement', async () => {
  const subscription: ReceiptSubscription = {
    provider: 'unifiedpush',
    endpoint: 'https://distributor.example/receipt',
    keys: { p256dh: 'key', auth: 'secret' },
  };
  snapshot = { enabled: true, removePending: false, subscription };
  await mount();
  expect(control.showDetails).toBe(false);
  expect(send).toHaveBeenLastCalledWith(subscription);
  send.mockRejectedValueOnce(new Error('Reply lost'));
  await act(async () => control.setShowDetails(true));
  expect(bridge.setShowDetails).toHaveBeenCalledWith(scope, true);
  expect(send).toHaveBeenLastCalledWith({ ...subscription, showDetails: true });
  expect(control.showDetails).toBe(true);
  expect(control.error).toBe('Reply lost');
  await act(async () => control.setShowDetails(false));
  expect(send.mock.calls).toEqual([
    [subscription],
    [{ ...subscription, showDetails: true }],
    [subscription],
  ]);
  expect(control.showDetails).toBe(false);
  expect(control.ready).toBe(true);
  expect(bridge.enable).not.toHaveBeenCalled();
  expect(bridge.disable).not.toHaveBeenCalled();
});

it('waits for host capabilities before showing Android provider setup', async () => {
  const os = Platform.OS;
  Platform.OS = 'android';
  function Preferences({ available }: { available?: boolean }) {
    const alerts = useControllerReceiptAlerts({ scope, send, onOpenActivity });
    return (
      <ControllerPreferences
        name="Kitchen wallet"
        network="regtest"
        available={available}
        supportsDetails={false}
        alerts={alerts}
      />
    );
  }
  try {
    await act(async () => {
      root = create(<Preferences />);
    });
    expect(JSON.stringify(root.toJSON())).toContain(
      'Checking notification support on Umbrel',
    );
    expect(JSON.stringify(root.toJSON())).not.toContain(
      'to set up Android payment notifications',
    );
    await act(async () => root.update(<Preferences available={false} />));
    expect(JSON.stringify(root.toJSON())).toContain(
      'Paired phones to set up Android payment notifications',
    );
    await act(async () => root.update(<Preferences available />));
    const row = root.root
      .findAllByType(ToggleRow)
      .find(
        item =>
          item.props.accessibilityLabel === 'Incoming payment notifications',
      );
    expect(row?.props.value).toBe(false);
  } finally {
    Platform.OS = os;
  }
});

it('exposes the preview switch only to an enrolled Android phone with support, and always allows turning it off', async () => {
  const os = Platform.OS;
  Platform.OS = 'android';
  const subscription: ReceiptSubscription = {
    provider: 'unifiedpush',
    endpoint: 'https://distributor.example/receipt',
    keys: { p256dh: 'key', auth: 'secret' },
  };
  snapshot = { enabled: true, removePending: false, subscription };
  function Preferences({ supported }: { supported: boolean }) {
    const alerts = useControllerReceiptAlerts({ scope, send, onOpenActivity });
    return (
      <ControllerPreferences
        name="Wallet"
        network="regtest"
        canSpend={false}
        available
        supportsDetails={supported}
        alerts={alerts}
      />
    );
  }
  const preview = () =>
    root.root
      .findAllByType(ToggleRow)
      .find(row => row.props.label === 'Show payment details in notifications');
  try {
    await act(async () => {
      root = create(<Preferences supported={false} />);
    });
    expect(preview()).toBeUndefined();
    await act(async () => root.update(<Preferences supported />));
    expect(preview()?.props.value).toBe(false);
    await act(async () => preview()!.props.onValueChange(true));
    expect(preview()?.props.value).toBe(true);
    await act(async () => root.update(<Preferences supported={false} />));
    await act(async () => preview()!.props.onValueChange(false));
    expect(preview()).toBeUndefined();
    Platform.OS = 'ios';
    await act(async () => root.update(<Preferences supported />));
    expect(preview()).toBeUndefined();
  } finally {
    Platform.OS = os;
  }
});

it('retries an offline removal without re-enabling local notifications', async () => {
  snapshot = {
    enabled: true,
    removePending: false,
    subscription: token('first'),
  };
  await mount();
  send.mockRejectedValueOnce(new Error('Umbrel offline'));
  await act(async () => control.toggle());
  expect(snapshot.removePending).toBe(true);
  expect(control.enabled).toBe(false);
  expect(control.error).toContain('offline');
  expect(bridge.acknowledge).not.toHaveBeenCalled();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(15_000);
  });
  expect(send.mock.calls).toEqual([[token('first')], [null], [null]]);
  expect(bridge.acknowledge).toHaveBeenCalledWith(scope);
});

it('ignores a stale native response after the selected wallet changes', async () => {
  let done!: (state: typeof snapshot) => void;
  bridge.read.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        done = resolve;
      }),
  );
  await mount();
  await act(async () => root.update(<Probe selected={null} />));
  await act(async () => {
    done({
      enabled: true,
      removePending: false,
      subscription: token('old'),
      tap: true,
    });
  });
  expect(send).not.toHaveBeenCalled();
  expect(onOpenActivity).not.toHaveBeenCalled();
  await forgetControllerAlerts(scope);
  expect(bridge.disable).toHaveBeenCalledWith(scope, false);
});

it('keeps setup pending until host confirmation and allows cancellation during that request', async () => {
  let confirmed!: () => void;
  send.mockImplementationOnce(
    () =>
      new Promise<void>(resolve => {
        confirmed = resolve;
      }),
  );
  await mount();
  await act(async () => control.toggle());
  expect(control.enabled).toBe(true);
  expect(control.ready).toBe(false);
  expect(control.busy).toBe(false);
  await act(async () => control.toggle());
  expect(control.enabled).toBe(false);
  expect(snapshot.removePending).toBe(true);
  expect(send.mock.calls).toEqual([[token('first')]]);
  await act(async () => {
    confirmed();
  });
  expect(send.mock.calls).toEqual([[token('first')], [null]]);
  expect(control.ready).toBe(false);
});

it('waits for a rotated credential to be acknowledged before showing ready', async () => {
  await mount();
  await act(async () => control.toggle());
  expect(control.ready).toBe(true);
  snapshot = { ...snapshot, subscription: token('rotated') };
  let confirmed!: () => void;
  send.mockImplementationOnce(
    () =>
      new Promise<void>(resolve => {
        confirmed = resolve;
      }),
  );
  await act(async () => {
    await jest.advanceTimersByTimeAsync(20_000);
  });
  expect(control.ready).toBe(false);
  await act(async () => {
    confirmed();
  });
  expect(control.ready).toBe(true);
});

it('hands a stored receipt tap to Activity once the paired session is available', async () => {
  snapshot = {
    enabled: true,
    removePending: false,
    tap: true,
    subscription: token('paired'),
  };
  await mount(null);
  expect(onOpenActivity).not.toHaveBeenCalled();
  await act(async () => root.update(<Probe selected={scope} />));
  expect(onOpenActivity).toHaveBeenCalledTimes(1);
});

it('consumes the receipt taps of every wallet that is not open without changing the subscription', async () => {
  const os = Platform.OS;
  Platform.OS = 'android';
  const other = 'host:regtest:other';
  try {
    // Native code holds one tap, and gives it only to the wallet it is of.
    let pending: string | undefined = other;
    bridge.read.mockImplementation((async (of: string) => {
      const tap = of === pending;
      if (tap) pending = undefined;
      return { ...snapshot, tap };
    }) as never);
    function Closed({ scopes }: { scopes: string[] }) {
      useDiscardControllerReceiptTaps(scopes);
      return null;
    }
    await act(async () => {
      root = create(<Closed scopes={[]} />);
    });
    expect(bridge.read).not.toHaveBeenCalled();
    await act(async () => root.update(<Closed scopes={[scope, other]} />));
    expect(pending).toBeUndefined();
    pending = scope;
    await act(async () => DeviceEventEmitter.emit('ChicoryReceiptChanged'));
    expect(pending).toBeUndefined();
    expect(bridge.read.mock.calls).toEqual([
      [scope],
      [other],
      [scope],
      [other],
    ]);
    // The same wallets are not asked again, and one that opens is left alone.
    await act(async () => root.update(<Closed scopes={[scope, other]} />));
    expect(bridge.read).toHaveBeenCalledTimes(4);
    pending = scope;
    await act(async () => root.update(<Closed scopes={[other]} />));
    await act(async () => DeviceEventEmitter.emit('ChicoryReceiptChanged'));
    expect(pending).toBe(scope);
    pending = undefined;
    expect(bridge.resume).not.toHaveBeenCalled();
    expect(bridge.disable).not.toHaveBeenCalled();
    await act(async () => root.update(<Probe selected={scope} />));
    expect(onOpenActivity).not.toHaveBeenCalled();
  } finally {
    Platform.OS = os;
    bridge.read.mockImplementation(async () => snapshot);
  }
});
