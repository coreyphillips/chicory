import React from 'react';
import {
  AppState,
  DeviceEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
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

it('consumes receipt taps in the selected phone wallet without changing the subscription', async () => {
  const os = Platform.OS;
  Platform.OS = 'android';
  try {
    let pending = true;
    bridge.read.mockImplementation(async () => {
      const result = { ...snapshot, tap: pending };
      pending = false;
      return result;
    });
    function Phone({ paired }: { paired: string | null }) {
      useDiscardControllerReceiptTaps(paired);
      return null;
    }
    await act(async () => {
      root = create(<Phone paired={null} />);
    });
    expect(bridge.read).not.toHaveBeenCalled();
    await act(async () => root.update(<Phone paired={scope} />));
    expect(pending).toBe(false);
    pending = true;
    await act(async () => DeviceEventEmitter.emit('ChicoryReceiptChanged'));
    expect(pending).toBe(false);
    expect(bridge.read.mock.calls).toEqual([[scope], [scope]]);
    expect(bridge.resume).not.toHaveBeenCalled();
    expect(bridge.disable).not.toHaveBeenCalled();
    await act(async () => root.update(<Probe selected={scope} />));
    expect(onOpenActivity).not.toHaveBeenCalled();
  } finally {
    Platform.OS = os;
    bridge.read.mockImplementation(async () => snapshot);
  }
});
