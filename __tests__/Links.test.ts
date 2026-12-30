import React from 'react';
import { Linking, Platform } from 'react-native';
import { act, create } from 'react-test-renderer';
import {
  normalizePaymentLink,
  PaymentLaunchContext,
  usePaymentLinks,
} from '../src/services/links';

describe('payment links', () => {
  test('a bitcoin: link is passed through for review, unchanged', () => {
    const uri = 'bitcoin:bcrt1qexample?amount=0.0001&lightning=lnbcrt1invoice';
    expect(normalizePaymentLink(uri)).toBe(uri);
  });

  test('a lightning: link loses only its scheme, because the parser reads the invoice', () => {
    expect(normalizePaymentLink('lightning:lnbc1invoice')).toBe('lnbc1invoice');
    expect(normalizePaymentLink('LIGHTNING:lnbc1invoice')).toBe('lnbc1invoice');
  });

  test('surrounding whitespace from a shared link is trimmed', () => {
    expect(normalizePaymentLink('  bitcoin:addr  ')).toBe('bitcoin:addr');
  });

  test('any other scheme is refused, so an arbitrary link cannot reach Send', () => {
    for (const value of [
      'https://example.com/pay',
      'file:///etc/passwd',
      // eslint-disable-next-line no-script-url
      'javascript:alert(1)',
      'beignet://send?to=me',
      'bitcoincash:qexample',
      '',
      null,
      undefined,
    ])
      expect(normalizePaymentLink(value as string)).toBe('');
  });
});

describe('the launch link', () => {
  test('is read once per process, not again when the wallet is reopened', async () => {
    const initial = jest
      .spyOn(Linking, 'getInitialURL')
      .mockResolvedValue('lightning:lnbc-launch');
    const listen = jest
      .spyOn(Linking, 'addEventListener')
      .mockReturnValue({ remove: jest.fn() } as never);
    const onRequest = jest.fn();
    const Probe = ({ ready }: { ready: boolean }) => {
      usePaymentLinks(ready, onRequest);
      return null;
    };
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(React.createElement(Probe, { ready: true }));
    });
    expect(onRequest).toHaveBeenCalledWith('lnbc-launch');
    // A network switch or wallet change flips readiness off and on again.
    await act(async () => {
      tree.update(React.createElement(Probe, { ready: false }));
    });
    await act(async () => {
      tree.update(React.createElement(Probe, { ready: true }));
    });
    expect(initial).toHaveBeenCalledTimes(1);
    expect(onRequest).toHaveBeenCalledTimes(1);
    // Links that arrive while the app is open still reach Send.
    expect(listen).toHaveBeenCalledTimes(2);
    await act(async () => tree.unmount());
    initial.mockRestore();
    listen.mockRestore();
  });
});

describe('the launch link of an app that outlives its activity', () => {
  // On Android 7 to 11, Back at Home closes the activity and leaves the app
  // running. The tap or link that comes next makes a new activity, and the
  // running app is told of nothing: the request is that activity's launch
  // URL. React Native mounts the app again for it (docs/TAP-TO-PAY.md).
  const Probe = ({ ready, to }: { ready: boolean; to: jest.Mock }) => {
    usePaymentLinks(ready, to);
    return null;
  };
  const mount = async (to: jest.Mock) => {
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(React.createElement(Probe, { ready: true, to }));
    });
    return tree;
  };
  const listenForLinks = () => {
    let receive: (event: { url: string }) => void;
    jest.spyOn(Linking, 'addEventListener').mockImplementation(((
      _type: string,
      handler: typeof receive,
    ) => {
      receive = handler;
      return { remove: jest.fn() };
    }) as never);
    return (url: string) => act(() => receive({ url }));
  };

  // React Native's Jest setup makes Linking's methods mocks already, which
  // keep their calls from one test to the next.
  beforeEach(() => jest.mocked(Linking.getInitialURL).mockClear());
  afterEach(() => jest.restoreAllMocks());

  test('switching wallets and unlocking in one Android activity never replay its NFC launch', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const live = listenForLinks();
    const initial = jest
      .spyOn(Linking, 'getInitialURL')
      .mockResolvedValue('chicory-nfc:lightning:LNBC-FIRST');
    const launch = { current: false };
    const local = jest.fn();
    const remote = jest.fn();
    const view = (wallet: string, to: jest.Mock) =>
      React.createElement(
        PaymentLaunchContext.Provider,
        { value: launch },
        wallet
          ? React.createElement(Probe, { key: wallet, ready: true, to })
          : null,
      );
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(view('phone', local));
    });
    expect(local).toHaveBeenCalledWith('LNBC-FIRST', 'tap');
    await act(async () => tree.update(view('umbrel', remote)));
    await act(async () => tree.update(view('', remote)));
    await act(async () => tree.update(view('umbrel', remote)));
    await act(async () => tree.update(view('phone', local)));
    expect(initial).toHaveBeenCalledTimes(1);
    expect(local).toHaveBeenCalledTimes(1);
    expect(remote).not.toHaveBeenCalled();
    live('chicory-nfc:lightning:LNBC-NEW');
    expect(local).toHaveBeenLastCalledWith('LNBC-NEW', 'tap');
    expect(local).toHaveBeenCalledTimes(2);
    await act(async () => tree.unmount());
  });

  test('is read by each mount on Android, and once while the app stays mounted', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    jest
      .spyOn(Linking, 'addEventListener')
      .mockReturnValue({ remove: jest.fn() } as never);
    const initial = jest
      .spyOn(Linking, 'getInitialURL')
      .mockResolvedValue('lightning:LNBC-FIRST');
    const onRequest = jest.fn();
    const first = await mount(onRequest);
    expect(onRequest).toHaveBeenCalledTimes(1);
    expect(onRequest).toHaveBeenLastCalledWith('LNBC-FIRST');
    // A network switch or a wallet change does not read it again.
    await act(async () => {
      first.update(React.createElement(Probe, { ready: false, to: onRequest }));
    });
    await act(async () => {
      first.update(React.createElement(Probe, { ready: true, to: onRequest }));
    });
    expect(initial).toHaveBeenCalledTimes(1);
    expect(onRequest).toHaveBeenCalledTimes(1);

    // Back closes the activity, and the app with it. A tap makes another.
    await act(async () => first.unmount());
    initial.mockResolvedValue('bitcoin:?LIGHTNING=LNBC-SECOND');
    const second = await mount(onRequest);
    expect(initial).toHaveBeenCalledTimes(2);
    expect(onRequest).toHaveBeenCalledTimes(2);
    expect(onRequest).toHaveBeenLastCalledWith(
      'bitcoin:?LIGHTNING=LNBC-SECOND',
    );

    // An activity opened from the launcher holds no request.
    await act(async () => second.unmount());
    initial.mockResolvedValue(null);
    const third = await mount(onRequest);
    expect(initial).toHaveBeenCalledTimes(3);
    expect(onRequest).toHaveBeenCalledTimes(2);
    await act(async () => third.unmount());
  });

  test('is read once for the process on an iPhone, which keeps the URL it was launched with', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    jest
      .spyOn(Linking, 'addEventListener')
      .mockReturnValue({ remove: jest.fn() } as never);
    const initial = jest
      .spyOn(Linking, 'getInitialURL')
      .mockResolvedValue('lightning:lnbc-launch');
    const onRequest = jest.fn();
    // The suite above has read it for this process already.
    const first = await mount(onRequest);
    await act(async () => first.unmount());
    const second = await mount(onRequest);
    expect(initial).not.toHaveBeenCalled();
    expect(onRequest).not.toHaveBeenCalled();
    await act(async () => second.unmount());
  });

  test('preserves an Android terminal tap on launch and while the wallet is open', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    jest
      .spyOn(Linking, 'getInitialURL')
      .mockResolvedValue('chicory-nfc:lightning:LNBC-FIRST');
    const deliver = listenForLinks();
    const onRequest = jest.fn();
    const tree = await mount(onRequest);
    expect(onRequest).toHaveBeenLastCalledWith('LNBC-FIRST', 'tap');
    deliver('chicory-nfc:bitcoin:?LIGHTNING=LNBC-SECOND');
    deliver('chicory-nfc:https://example.test');
    deliver('chicory-nfc:chicory-nfc:lightning:LNBC-THIRD');
    deliver('lightning:LNBC-LINK');
    expect(onRequest.mock.calls).toEqual([
      ['LNBC-FIRST', 'tap'],
      ['bitcoin:?LIGHTNING=LNBC-SECOND', 'tap'],
      ['LNBC-LINK'],
    ]);
    jest.replaceProperty(Platform, 'OS', 'ios');
    deliver('chicory-nfc:lightning:LNBC-FOURTH');
    expect(onRequest).toHaveBeenCalledTimes(3);
    await act(async () => tree.unmount());
  });

  test.each(['a newer intent', 'the wallet locking'])(
    'drops a pending Android launch tap after %s',
    async interruption => {
      jest.replaceProperty(Platform, 'OS', 'android');
      let finishLaunch!: (url: string) => void;
      const initial = jest.spyOn(Linking, 'getInitialURL').mockImplementation(
        () =>
          new Promise(resolve => {
            finishLaunch = resolve;
          }),
      );
      const deliver = listenForLinks();
      const onRequest = jest.fn();
      const tree = await mount(onRequest);
      if (interruption === 'a newer intent') {
        deliver('chicory-nfc:lightning:LNBC-NEW');
      } else {
        await act(async () =>
          tree.update(
            React.createElement(Probe, { ready: false, to: onRequest }),
          ),
        );
      }
      await act(async () => finishLaunch('chicory-nfc:lightning:LNBC-OLD'));
      await act(async () =>
        tree.update(React.createElement(Probe, { ready: true, to: onRequest })),
      );
      expect(initial).toHaveBeenCalledTimes(1);
      expect(onRequest.mock.calls).toEqual(
        interruption === 'a newer intent' ? [['LNBC-NEW', 'tap']] : [],
      );
      await act(async () => tree.unmount());
    },
  );
});

describe('a link that finds a paired wallet not ready', () => {
  // A link brings the app to the front, where a paired wallet is read again
  // before it takes one. Each of them was lost there.
  let heard: Set<(event: { url: string }) => void>;
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android');
    heard = new Set();
    jest.spyOn(Linking, 'addEventListener').mockImplementation(((
      _type: string,
      listener: (event: { url: string }) => void,
    ) => {
      heard.add(listener);
      return { remove: () => heard.delete(listener) };
    }) as never);
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
  });
  afterEach(() => jest.restoreAllMocks());

  const arrive = (url: string) =>
    act(async () => {
      for (const listener of [...heard]) listener({ url });
    });
  const Paired = (props: { ready: boolean; to: jest.Mock; keep: boolean }) => {
    usePaymentLinks(props.ready, props.to, props.keep);
    return null;
  };
  /** A wallet that is not ready, and what makes it ready or not. */
  const wallet = async (to: jest.Mock, keep = true) => {
    const view = (ready: boolean) =>
      React.createElement(Paired, { ready, to, keep });
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(view(false));
    });
    return {
      turn: (ready: boolean) => act(async () => tree.update(view(ready))),
      close: () => act(async () => tree.unmount()),
    };
  };

  test('waits for it, the newest alone, and is handed over once', async () => {
    jest.mocked(Linking.getInitialURL).mockResolvedValue('lightning:LNBC-OLD');
    const to = jest.fn();
    const { turn, close } = await wallet(to);
    await arrive('lightning:LNBC-FIRST');
    await arrive('lightning:LNBC-SECOND');
    await arrive('https://example.test');
    expect(to).not.toHaveBeenCalled();
    await turn(true);
    expect(to.mock.calls).toEqual([['LNBC-SECOND']]);
    await turn(false);
    await turn(true);
    expect(to).toHaveBeenCalledTimes(1);
    await arrive('lightning:LNBC-THIRD');
    expect(to).toHaveBeenLastCalledWith('LNBC-THIRD');
    await close();
  });

  test('is no tap any more, which could pay it without a hold', async () => {
    const to = jest.fn();
    const { turn, close } = await wallet(to);
    await arrive('chicory-nfc:lightning:LNBC-TERMINAL');
    await turn(true);
    expect(to.mock.calls).toEqual([['LNBC-TERMINAL']]);
    await arrive('chicory-nfc:lightning:LNBC-NOW');
    expect(to).toHaveBeenLastCalledWith('LNBC-NOW', 'tap');
    await close();
  });

  test('goes with the wallet it came to', async () => {
    const to = jest.fn();
    const first = await wallet(to);
    await arrive('lightning:LNBC-FIRST');
    await first.close();
    const second = await wallet(to);
    await second.turn(true);
    expect(to).not.toHaveBeenCalled();
    await second.close();
  });

  test('is dropped by the wallet of the phone, which may be locked', async () => {
    const to = jest.fn();
    const { turn, close } = await wallet(to, false);
    await arrive('lightning:LNBC-LOCKED');
    await turn(true);
    expect(to).not.toHaveBeenCalled();
    await close();
  });
});

describe('a request read from an NFC tag', () => {
  // Android hands a tapped tag's URI record to Linking as it hands a link
  // (docs/TAP-TO-PAY.md), with the scheme in lower case whatever the tag
  // wrote and the rest as written.
  test.each([
    [
      'a till presenting lightning: and its invoice in capitals',
      'lightning:LNBC1INVOICE',
      'LNBC1INVOICE',
    ],
    [
      'the BIP 321 form',
      'bitcoin:?lightning=LNBC1INVOICE',
      'bitcoin:?lightning=LNBC1INVOICE',
    ],
    [
      'the BIP 321 form with its field name in capitals',
      'bitcoin:?LIGHTNING=LNBC1INVOICE',
      'bitcoin:?LIGHTNING=LNBC1INVOICE',
    ],
  ])('reaches Send as a link does: %s', async (_, url, request) => {
    const initial = jest
      .spyOn(Linking, 'getInitialURL')
      .mockResolvedValue(null);
    let deliver: (event: { url: string }) => void = () => {};
    const listen = jest.spyOn(Linking, 'addEventListener').mockImplementation(((
      _type: string,
      handler: typeof deliver,
    ) => {
      deliver = handler;
      return { remove: jest.fn() };
    }) as never);
    const onRequest = jest.fn();
    const Probe = () => {
      usePaymentLinks(true, onRequest);
      return null;
    };
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(React.createElement(Probe));
    });
    act(() => deliver({ url }));
    expect(onRequest).toHaveBeenCalledTimes(1);
    expect(onRequest).toHaveBeenCalledWith(request);
    await act(async () => tree.unmount());
    initial.mockRestore();
    listen.mockRestore();
  });
});
