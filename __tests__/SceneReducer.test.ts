import type { Activity } from '@beignet/wallet-core';
import {
  canOpen,
  initialStage,
  scanTarget,
  stageReducer,
  tabOf,
} from '../src/stage/scene';
import type { Scene, StageAction, StageState } from '../src/stage/scene';

const ITEM: Activity = {
  id: 'payment:1',
  kind: 'sent',
  title: 'Sent',
  description: '',
  amountSats: 1200,
  feeSats: 3,
  status: 'completed',
  timestamp: 1_700_000_000_000,
  reference: 'lnbcrt1invoice',
};

const REQUEST = 'lnbcrt12u1invoice';

const openSend = (prefill = ''): StageAction => ({
  type: 'open',
  scene: { name: 'send', prefill },
});
const openActivity: StageAction = {
  type: 'open',
  scene: { name: 'activity' },
};
const openReceive: StageAction = { type: 'open', scene: { name: 'receive' } };
const openSettings: StageAction = {
  type: 'open',
  scene: { name: 'settings' },
};
const openDetail: StageAction = {
  type: 'open',
  scene: { name: 'detail', item: ITEM, from: null },
};
const scanFrom = (target: 'home' | 'send' | 'settings'): StageAction => ({
  type: 'overlay',
  overlay: { name: 'scan', target, origin: { x: 180, y: 640 } },
});
/** A scan a Settings field asks for: what it reads, and where it lands. */
const fieldScan: StageAction = {
  type: 'overlay',
  overlay: {
    name: 'scan',
    target: 'settings',
    origin: { x: 180, y: 520 },
    purpose: 'address',
    into: { x: 195, y: 300 },
  },
};
const create: StageAction = {
  type: 'overlay',
  overlay: { name: 'create', restoring: false },
};

const run = (...actions: StageAction[]) =>
  actions.reduce(stageReducer, initialStage());
const from = (state: StageState, ...actions: StageAction[]) =>
  actions.reduce(stageReducer, state);
const names = (state: StageState) => state.stack.map(scene => scene.name);

test('the stage starts at home with nothing to go back to', () => {
  expect(initialStage()).toEqual({
    scene: { name: 'home', key: 0 },
    stack: [],
    overlay: null,
    busy: false,
    closed: { send: false, receive: false },
    step: null,
    key: 0,
  });
});

describe('open', () => {
  test.each<[string, StageAction]>([
    ['activity', openActivity],
    ['detail', openDetail],
    ['send', openSend()],
    ['receive', openReceive],
    ['settings', openSettings],
  ])('home opens %s over itself', (name, action) => {
    const home = initialStage();
    const next = stageReducer(home, action);
    expect(next.scene.name).toBe(name);
    expect(next.stack).toEqual([home.scene]);
    expect(next.stack[0]).toBe(home.scene);
    expect(next.scene.key).toBe(1);
    expect(next.key).toBe(1);
  });

  test('activity opens a detail and back pops in order', () => {
    const detail = run(openActivity, openDetail);
    expect(detail.scene).toEqual({
      name: 'detail',
      item: ITEM,
      from: null,
      key: 2,
    });
    expect(names(detail)).toEqual(['home', 'activity']);
    const activity = stageReducer(detail, { type: 'back' });
    expect(activity.scene).toBe(detail.stack[1]);
    expect(names(activity)).toEqual(['home']);
    const home = stageReducer(activity, { type: 'back' });
    expect(home.scene).toBe(detail.stack[0]);
    expect(home.stack).toEqual([]);
    expect(stageReducer(home, { type: 'back' })).toBe(home);
  });

  test('activity opens Settings, and back returns to the list', () => {
    const settings = run(openActivity, openSettings);
    expect(settings.scene).toEqual({ name: 'settings', key: 2 });
    expect(names(settings)).toEqual(['home', 'activity']);
    const activity = stageReducer(settings, { type: 'back' });
    expect(activity.scene).toBe(settings.stack[1]);
    expect(names(activity)).toEqual(['home']);
    // Busy holds it shut, as it does every open.
    const busy = from(run(openActivity), { type: 'busy', busy: true });
    expect(stageReducer(busy, openSettings)).toBe(busy);
  });

  test.each<['send' | 'receive', StageAction]>([
    ['send', openSend(REQUEST)],
    ['receive', openReceive],
  ])('%s to activity rebases on home', (_name, action) => {
    const rebased = run(action, openActivity);
    expect(rebased.scene.name).toBe('activity');
    expect(names(rebased)).toEqual(['home']);
    expect(rebased.overlay).toBeNull();
    const back = stageReducer(rebased, { type: 'back' });
    expect(back.scene).toEqual({ name: 'home', key: 0 });
    expect(back.stack).toEqual([]);
  });

  test('opening home clears the stack', () => {
    const next = run(openActivity, openDetail, {
      type: 'open',
      scene: { name: 'home' },
    });
    expect(next.scene).toEqual({ name: 'home', key: 3 });
    expect(next.stack).toEqual([]);
  });

  test.each<[string, StageAction[], StageAction]>([
    ['home from home', [], { type: 'open', scene: { name: 'home' } }],
    ['send from activity', [openActivity], openSend()],
    ['receive from activity', [openActivity], openReceive],
    ['activity from activity', [openActivity], openActivity],
    ['activity from detail', [openDetail], openActivity],
    ['detail from send', [openSend()], openDetail],
    ['receive from send', [openSend()], openReceive],
    ['send from receive', [openReceive], openSend()],
    ['activity from settings', [openSettings], openActivity],
  ])('refuses %s', (_name, before, action) => {
    const state = run(...before);
    expect(stageReducer(state, action)).toBe(state);
  });

  test('canOpen follows the same table', () => {
    const home = initialStage();
    for (const name of [
      'activity',
      'detail',
      'send',
      'receive',
      'settings',
    ] as const)
      expect(canOpen(home, name)).toBe(true);
    expect(canOpen(home, 'home')).toBe(false);
    const activity = run(openActivity);
    expect(canOpen(activity, 'detail')).toBe(true);
    expect(canOpen(activity, 'home')).toBe(true);
    expect(canOpen(activity, 'send')).toBe(false);
    expect(canOpen(activity, 'settings')).toBe(true);
    const send = run(openSend());
    expect(canOpen(send, 'activity')).toBe(true);
    expect(canOpen(send, 'receive')).toBe(false);
    expect(canOpen(run(openSettings), 'activity')).toBe(false);
    expect(canOpen(run(openDetail), 'activity')).toBe(false);
  });

  test('opening a scene closes the overlay above it', () => {
    const next = run(openSend(), scanFrom('send'), openActivity);
    expect(next.scene.name).toBe('activity');
    expect(next.overlay).toBeNull();
  });
});

describe('keys', () => {
  test('a reopened send is a fresh instance', () => {
    const first = run(openSend(REQUEST));
    const reopened = from(first, { type: 'back' }, openSend());
    expect(reopened.scene.name).toBe('send');
    expect(reopened.scene.key).toBeGreaterThan(first.scene.key);
  });

  test('every open and overlay hands out a larger key than the last', () => {
    const keys: number[] = [];
    let state = initialStage();
    for (const action of [
      openActivity,
      openDetail,
      { type: 'back' },
      { type: 'back' },
      openSend(),
      scanFrom('send'),
      { type: 'back' },
      openActivity,
      { type: 'link', request: REQUEST },
    ] as StageAction[]) {
      const next = stageReducer(state, action);
      if (next.key !== state.key) keys.push(next.key);
      state = next;
    }
    expect(keys).toEqual([1, 2, 3, 4, 5, 6]);
    expect(state.scene.key).toBe(6);
  });

  test('home keeps its instance through every way back to it', () => {
    const start = initialStage();
    const root = start.scene;
    expect(from(start, openActivity, { type: 'back' }).scene).toBe(root);
    expect(from(start, openSend(), { type: 'home' }).scene).toBe(root);
    expect(from(start, openActivity, openDetail, { type: 'reset' }).scene).toBe(
      root,
    );
    expect(
      from(start, openSettings, { type: 'tab', tab: 'Wallet' }).scene,
    ).toBe(root);
    expect(
      from(start, openActivity, { type: 'link', request: REQUEST }).stack[0],
    ).toBe(root);
  });
});

describe('the send prefill', () => {
  test('lives on the scene', () => {
    expect(run(openSend(REQUEST)).scene).toEqual({
      name: 'send',
      prefill: REQUEST,
      key: 1,
    });
  });

  test.each<[string, StageAction[]]>([
    ['back', [{ type: 'back' }]],
    ['home', [{ type: 'home' }]],
    ['reset', [{ type: 'reset' }]],
    ['the activity handoff', [openActivity, { type: 'back' }]],
    ['a tab', [{ type: 'tab', tab: 'Settings' }, { type: 'back' }]],
  ])('is discarded when %s leaves send', (_name, leave) => {
    const left = run(openSend(REQUEST), ...leave);
    expect(left.scene.name).toBe('home');
    expect(left.stack).toEqual([]);
    const next = from(left, openSend());
    expect(next.scene).toMatchObject({ name: 'send', prefill: '' });
  });
});

describe('busy', () => {
  const busy = run(openSend(REQUEST), { type: 'busy', busy: true });

  test.each<[string, StageAction]>([
    ['back', { type: 'back' }],
    ['home', { type: 'home' }],
    ['open', openActivity],
    ['link', { type: 'link', request: 'lnbcrt1other' }],
    ['overlay', scanFrom('send')],
  ])('blocks %s', (_name, action) => {
    expect(stageReducer(busy, action)).toBe(busy);
  });

  test('closes every scene to canOpen', () => {
    expect(canOpen(busy, 'activity')).toBe(false);
    expect(canOpen(busy, 'home')).toBe(false);
  });

  test('does not block reset, which clears everything', () => {
    const stepped = from(busy, { type: 'step', step: 'review' });
    expect(stageReducer(stepped, { type: 'reset' })).toEqual({
      scene: { name: 'home', key: 0 },
      stack: [],
      overlay: null,
      busy: false,
      closed: { send: false, receive: false },
      step: null,
      key: 1,
    });
  });

  test('does not block a tab from the session', () => {
    const next = stageReducer(busy, { type: 'tab', tab: 'Activity' });
    expect(next.scene.name).toBe('activity');
    expect(names(next)).toEqual(['home']);
  });

  test('an unchanged flag returns the same state', () => {
    expect(stageReducer(busy, { type: 'busy', busy: true })).toBe(busy);
    const idle = stageReducer(busy, { type: 'busy', busy: false });
    expect(idle.busy).toBe(false);
    expect(stageReducer(idle, { type: 'back' }).scene.name).toBe('home');
  });
});

describe('tab', () => {
  test.each<['Wallet' | 'Activity' | 'Settings', string, string[]]>([
    ['Wallet', 'home', []],
    ['Activity', 'activity', ['home']],
    ['Settings', 'settings', ['home']],
  ])('%s lands on %s', (tab, scene, stack) => {
    for (const start of [
      run(),
      run(openSend(REQUEST)),
      run(openActivity, openDetail),
      run(openSettings),
    ]) {
      const next = stageReducer(start, { type: 'tab', tab });
      expect(next.scene.name).toBe(scene);
      expect(names(next)).toEqual(stack);
      expect(tabOf(next)).toBe(tab);
    }
  });

  test('tabOf reads Wallet for every scene that is not a tab of its own', () => {
    expect(tabOf(run())).toBe('Wallet');
    expect(tabOf(run(openSend()))).toBe('Wallet');
    expect(tabOf(run(openReceive))).toBe('Wallet');
    expect(tabOf(run(openDetail))).toBe('Wallet');
    expect(tabOf(run(openActivity))).toBe('Activity');
    expect(tabOf(run(openSettings))).toBe('Settings');
  });

  test('the scene already showing keeps its instance', () => {
    const settings = run(openSettings);
    const next = stageReducer(settings, { type: 'tab', tab: 'Settings' });
    expect(next.scene).toBe(settings.scene);
    expect(next.key).toBe(settings.key);
  });

  test('keeps a wallet being created open', () => {
    const creating = run(create, { type: 'busy', busy: true });
    const next = stageReducer(creating, { type: 'tab', tab: 'Wallet' });
    expect(next.overlay).toBe(creating.overlay);
    expect(next.busy).toBe(true);
  });

  test('closes a scan', () => {
    const scanning = run(scanFrom('home'));
    expect(
      stageReducer(scanning, { type: 'tab', tab: 'Wallet' }).overlay,
    ).toBeNull();
  });

  test('to Settings closes a Settings field’s scan over the same Settings', () => {
    const scanning = run(openSettings, fieldScan);
    const next = stageReducer(scanning, { type: 'tab', tab: 'Settings' });
    expect(next.overlay).toBeNull();
    expect(next.scene).toBe(scanning.scene);
  });
});

describe('back', () => {
  test('closes an overlay before popping the stack', () => {
    const scanning = run(openSend(), scanFrom('send'));
    const closed = stageReducer(scanning, { type: 'back' });
    expect(closed.overlay).toBeNull();
    expect(closed.scene).toBe(scanning.scene);
    const popped = stageReducer(closed, { type: 'back' });
    expect(popped.scene.name).toBe('home');
  });

  test('closes an overlay over home', () => {
    const next = run(create, { type: 'back' });
    expect(next.overlay).toBeNull();
    expect(stageReducer(next, { type: 'back' })).toBe(next);
  });

  test('returns the same state at the root, so Android can exit', () => {
    const root = initialStage();
    expect(stageReducer(root, { type: 'back' })).toBe(root);
  });
});

describe('home', () => {
  test('returns to home from anywhere, closing any overlay', () => {
    const next = run(openActivity, openDetail, { type: 'home' });
    expect(next.scene).toEqual({ name: 'home', key: 0 });
    expect(next.stack).toEqual([]);
    expect(run(scanFrom('home'), { type: 'home' }).overlay).toBeNull();
  });

  test('is a no-op at the root', () => {
    const root = initialStage();
    expect(stageReducer(root, { type: 'home' })).toBe(root);
  });
});

describe('link', () => {
  test('opens send with the request over home, never as a scan', () => {
    const next = run(openSettings, { type: 'link', request: REQUEST });
    expect(next.scene).toEqual({
      name: 'send',
      prefill: REQUEST,
      key: 2,
    });
    expect(names(next)).toEqual(['home']);
  });

  test('closes an overlay', () => {
    expect(
      run(scanFrom('home'), { type: 'link', request: REQUEST }).overlay,
    ).toBeNull();
  });

  test('replaces an idle send with a fresh one', () => {
    const first = run(openSend('lnbcrt1first'));
    const next = from(first, { type: 'link', request: REQUEST });
    expect(next.scene).toMatchObject({ name: 'send', prefill: REQUEST });
    expect(next.scene.key).toBeGreaterThan(first.scene.key);
    expect(names(next)).toEqual(['home']);
  });

  test('is dropped while busy', () => {
    const busy = run(openSend('lnbcrt1first'), { type: 'busy', busy: true });
    const next = stageReducer(busy, { type: 'link', request: REQUEST });
    expect(next).toBe(busy);
    expect(next.scene).toMatchObject({ prefill: 'lnbcrt1first' });
  });
});

describe('overlay', () => {
  test('opens with a key of its own', () => {
    expect(run(scanFrom('home')).overlay).toEqual({
      name: 'scan',
      target: 'home',
      origin: { x: 180, y: 640 },
      key: 1,
    });
    expect(
      run({
        type: 'overlay',
        overlay: { name: 'create', restoring: true },
      }).overlay,
    ).toEqual({ name: 'create', restoring: true, key: 1 });
  });

  test('a Settings field’s scan keeps what it reads and where it lands, with its key', () => {
    expect(run(openSettings, fieldScan).overlay).toEqual({
      name: 'scan',
      target: 'settings',
      origin: { x: 180, y: 520 },
      purpose: 'address',
      into: { x: 195, y: 300 },
      key: 2,
    });
  });

  test('is ignored while another is open', () => {
    const scanning = run(scanFrom('home'));
    expect(stageReducer(scanning, create)).toBe(scanning);
  });

  test('is ignored while busy', () => {
    const busy = run({ type: 'busy', busy: true });
    expect(stageReducer(busy, create)).toBe(busy);
  });
});

describe('scanned', () => {
  test.each(['camera', 'tap', 'clipboard', 'photo'] as const)(
    'a scan from home opens Send with the request and its %s source',
    source => {
      const next = run(scanFrom('home'), {
        type: 'scanned',
        value: REQUEST,
        source,
      });
      expect(next.overlay).toBeNull();
      expect(next.scene).toEqual({
        name: 'send',
        prefill: REQUEST,
        source,
        key: 2,
      });
      expect(names(next)).toEqual(['home']);
    },
  );

  test('a scan from send only closes the overlay', () => {
    const scanning = run(openSend(), scanFrom('send'));
    const next = stageReducer(scanning, {
      type: 'scanned',
      value: REQUEST,
      source: 'camera',
    });
    expect(next.overlay).toBeNull();
    expect(next.scene).toBe(scanning.scene);
    expect(next.scene).toMatchObject({ prefill: '' });
    expect(next.stack).toBe(scanning.stack);
  });

  test('a scan from Settings only closes the overlay, over the same Settings', () => {
    const scanning = run(openSettings, fieldScan);
    const next = stageReducer(scanning, {
      type: 'scanned',
      value: REQUEST,
      source: 'camera',
    });
    expect(next.overlay).toBeNull();
    expect(next.scene).toBe(scanning.scene);
    expect(next.stack).toBe(scanning.stack);
    expect(next.key).toBe(scanning.key);
  });

  test('a link read while a Settings field scans opens Send over home', () => {
    const scanning = run(openSettings, fieldScan);
    const next = stageReducer(scanning, { type: 'link', request: REQUEST });
    expect(next.overlay).toBeNull();
    expect(next.scene).toMatchObject({ name: 'send', prefill: REQUEST });
    expect(names(next)).toEqual(['home']);
  });

  test('without a scan open it changes nothing', () => {
    const creating = run(create);
    expect(
      stageReducer(creating, {
        type: 'scanned',
        value: REQUEST,
        source: 'camera',
      }),
    ).toBe(creating);
    const root = initialStage();
    expect(
      stageReducer(root, { type: 'scanned', value: REQUEST, source: 'camera' }),
    ).toBe(root);
  });
});

describe('step', () => {
  test('is set by the surface that owns it', () => {
    const review = run(openSend(REQUEST), { type: 'step', step: 'review' });
    expect(review.step).toBe('review');
    expect(stageReducer(review, { type: 'step', step: 'review' })).toBe(review);
    expect(stageReducer(review, { type: 'step', step: null }).step).toBeNull();
  });

  test('is dropped when its surface stops being the innermost one', () => {
    const review = run(openSend(REQUEST), { type: 'step', step: 'review' });
    expect(from(review, openActivity).step).toBeNull();
    expect(from(review, scanFrom('send')).step).toBeNull();
    const scanning = run(scanFrom('home'), { type: 'step', step: 'denied' });
    expect(from(scanning, { type: 'back' }).step).toBeNull();
  });

  test('survives a change beneath an overlay that keeps it', () => {
    const creating = run(create, { type: 'step', step: 'restore' });
    expect(from(creating, { type: 'tab', tab: 'Activity' }).step).toBe(
      'restore',
    );
  });
});

test('a scan goes where the scene it opens over sends it', () => {
  const scenes: [Scene['name'], ReturnType<typeof scanTarget>][] = [
    ['home', 'home'],
    ['activity', 'home'],
    ['detail', 'home'],
    ['receive', 'home'],
    ['send', 'send'],
    ['settings', 'settings'],
  ];
  for (const [scene, target] of scenes) expect(scanTarget(scene)).toBe(target);
});

test('every stack rests on home', () => {
  const actions: StageAction[] = [
    openActivity,
    openDetail,
    { type: 'back' },
    { type: 'tab', tab: 'Settings' },
    fieldScan,
    { type: 'scanned', value: REQUEST, source: 'camera' },
    fieldScan,
    { type: 'back' },
    fieldScan,
    { type: 'tab', tab: 'Settings' },
    { type: 'back' },
    openSend(REQUEST),
    scanFrom('send'),
    { type: 'scanned', value: REQUEST, source: 'camera' },
    openActivity,
    openDetail,
    { type: 'link', request: REQUEST },
    { type: 'tab', tab: 'Activity' },
    { type: 'home' },
    scanFrom('home'),
    { type: 'scanned', value: REQUEST, source: 'camera' },
    { type: 'reset' },
  ];
  let state = initialStage();
  for (const action of actions) {
    state = stageReducer(state, action);
    const root = state.stack.length ? state.stack[0] : state.scene;
    expect(root.name).toBe('home');
  }
});

test('a notification opens Activity from paired Settings and leaves an active payment or overlay alone', () => {
  const receipt: StageAction = { type: 'receipt' };
  const opened = run(openSettings, receipt);
  expect(opened.scene.name).toBe('activity');
  expect(from(opened, { type: 'back' }).scene.name).toBe('home');
  for (const protectedState of [
    run(openSend(), { type: 'busy', busy: true }),
    run(openSettings, fieldScan),
  ]) {
    expect(from(protectedState, receipt)).toBe(protectedState);
  }
});

const close = (send: boolean, receive = send): StageAction => ({
  type: 'close',
  closed: { send, receive },
});
const why = { name: 'settings', row: 'unit', refused: true };

/**
 * A wallet that switches between units, or whose asset nobody names, can neither
 * send nor receive. The stage refuses for every caller, since one that forgot to
 * ask would open bitcoin's Send on an asset's units.
 */
describe('while Send and Receive are closed', () => {
  const closed = run(close(true));

  test.each<[string, StageAction[], StageAction]>([
    ['Send', [], openSend()],
    ['Receive', [], openReceive],
    ['a scan from Home', [], scanFrom('home')],
    ['a link', [], { type: 'link', request: REQUEST }],
    [
      'a tap on a terminal',
      [],
      { type: 'link', request: REQUEST, source: 'tap' },
    ],
    ['a link over a payment', [openDetail], { type: 'link', request: REQUEST }],
    [
      'a link over Settings',
      [openSettings],
      { type: 'link', request: REQUEST },
    ],
  ])('%s leads to why, in Settings, over home', (_name, before, action) => {
    const state = from(closed, ...before);
    const next = stageReducer(state, action);
    expect(next.scene).toEqual({ ...why, key: state.key + 1 });
    expect(names(next)).toEqual(['home']);
    expect(next.overlay).toBeNull();
    // The request is not kept anywhere.
    expect(JSON.stringify(next)).not.toContain(REQUEST);
    expect(stageReducer(next, { type: 'back' }).scene).toBe(closed.scene);
  });

  test('everything else opens as ever', () => {
    for (const action of [openActivity, openDetail, openSettings, create]) {
      expect(stageReducer(closed, action)).toEqual({
        ...run(action),
        closed: closed.closed,
      });
    }
    // Opened by hand, Settings is where it always was.
    expect(stageReducer(closed, openSettings).scene).not.toHaveProperty('row');
    const field = from(closed, openSettings, fieldScan);
    expect(field.overlay).toMatchObject({ name: 'scan', target: 'settings' });
    expect(
      stageReducer(field, {
        type: 'scanned',
        value: 'bcrt1qexample',
        source: 'camera',
      }).scene.name,
    ).toBe('settings');
  });

  test('a payment out is not left for a link', () => {
    const busy = run(openSend(REQUEST), { type: 'busy', busy: true });
    const state = stageReducer(busy, close(true));
    expect(stageReducer(state, { type: 'link', request: 'lnbcrt1other' })).toBe(
      state,
    );
  });

  test.each<[string, StageAction[]]>([
    ['Send', [openSend(REQUEST)]],
    ['Receive', [openReceive]],
    ['a scan inside Send', [openSend(), scanFrom('send')]],
  ])('%s goes as they close', (_name, before) => {
    const open = run(...before);
    const next = stageReducer(open, close(true));
    expect(next.scene).toBe(open.stack[0]);
    expect(next.stack).toEqual([]);
    expect(next.overlay).toBeNull();
    expect(next.closed).toEqual(closed.closed);
  });

  test('so does a scan from Home, and what is open beside them stays', () => {
    const scanning = run(scanFrom('home'));
    expect(stageReducer(scanning, close(true)).overlay).toBeNull();
    for (const before of [
      [openActivity, openDetail],
      [openSettings, fieldScan],
      [create],
    ]) {
      const open = run(...before);
      expect(stageReducer(open, close(true))).toEqual({
        ...open,
        closed: closed.closed,
      });
    }
  });

  test('a code read as they close goes nowhere', () => {
    // The scanner reports what it read after the stage has closed over it.
    const read: StageAction = {
      type: 'scanned',
      value: REQUEST,
      source: 'camera',
    };
    const gone = from(run(scanFrom('home')), close(true));
    expect(stageReducer(gone, read)).toBe(gone);
    const late = { ...run(scanFrom('home')), closed: closed.closed };
    const next = stageReducer(late, read);
    expect(next.scene).toMatchObject(why);
    expect(JSON.stringify(next)).not.toContain(REQUEST);
  });

  test.each<['Send' | 'Receive', StageAction]>([
    ['Send', openSend(REQUEST)],
    ['Receive', openReceive],
  ])('%s with its answer out stays, and ends in Activity', (_name, open) => {
    const busy = run(open, { type: 'busy', busy: true });
    const waits = stageReducer(busy, close(true));
    expect(waits).toEqual({ ...busy, closed: closed.closed });
    const ended = stageReducer(waits, { type: 'busy', busy: false });
    expect(ended.scene.name).toBe('activity');
    expect(names(ended)).toEqual(['home']);
    expect(ended.busy).toBe(false);
  });

  test('what else was busy ends where it is', () => {
    const creating = from(
      run(create, { type: 'busy', busy: true }),
      close(true),
    );
    const done = stageReducer(creating, { type: 'busy', busy: false });
    expect(done).toEqual({ ...creating, busy: false });
  });

  test('they open again, and stay as they were through a move of the session', () => {
    expect(stageReducer(closed, close(true))).toBe(closed);
    const again = stageReducer(closed, close(false));
    expect(stageReducer(again, openSend()).scene.name).toBe('send');
    for (const action of [
      { type: 'reset' },
      { type: 'tab', tab: 'Settings' },
    ] as StageAction[]) {
      expect(stageReducer(closed, action).closed).toBe(closed.closed);
    }
    const start = initialStage();
    expect(stageReducer(start, close(false))).toBe(start);
  });
});

/** A wallet in an asset may be able to do the one and not the other. */
describe('while one of the two is closed', () => {
  const noSend = run(close(true, false));
  const noReceive = run(close(false, true));
  const link: StageAction = { type: 'link', request: REQUEST };

  test('each leads to why by itself, and the other opens', () => {
    for (const action of [openSend(REQUEST), scanFrom('home'), link]) {
      const next = stageReducer(noSend, action);
      expect(next.scene).toMatchObject(why);
      expect(next.overlay).toBeNull();
      expect(JSON.stringify(next)).not.toContain(REQUEST);
      expect(stageReducer(noReceive, action)).toEqual({
        ...run(action),
        closed: noReceive.closed,
      });
    }
    expect(stageReducer(noReceive, openReceive).scene).toMatchObject(why);
    expect(stageReducer(noSend, openReceive).scene.name).toBe('receive');
  });

  test('what is open for the other stays as one closes', () => {
    const receiving = run(openReceive);
    expect(stageReducer(receiving, close(true, false))).toEqual({
      ...receiving,
      closed: noSend.closed,
    });
    expect(stageReducer(receiving, close(false, true)).scene.name).toBe('home');
    for (const before of [
      [openSend(REQUEST)],
      [openSend(), scanFrom('send')],
      [scanFrom('home')],
    ]) {
      const open = run(...before);
      expect(stageReducer(open, close(false, true))).toEqual({
        ...open,
        closed: noReceive.closed,
      });
      const gone = stageReducer(open, close(true, false));
      expect(gone.scene.name).toBe('home');
      expect(gone.overlay).toBeNull();
    }
  });

  test('a link over an open Receive leads to why it is not paid', () => {
    const next = from(noSend, openReceive, link);
    expect(next.scene).toMatchObject(why);
    expect(names(next)).toEqual(['home']);
  });

  test('one that closes with its answer out ends in Activity, the other where it is', () => {
    const busy = (open: StageAction, over: StageAction) =>
      from(run(open, { type: 'busy', busy: true }), over, {
        type: 'busy',
        busy: false,
      }).scene.name;
    expect(busy(openReceive, close(true, false))).toBe('receive');
    expect(busy(openReceive, close(false, true))).toBe('activity');
    expect(busy(openSend(REQUEST), close(false, true))).toBe('send');
    expect(busy(openSend(REQUEST), close(true, false))).toBe('activity');
  });

  test('either opens again by itself, wherever the stage is', () => {
    const settings = stageReducer(noReceive, openReceive);
    const again = stageReducer(settings, close(false));
    expect(again.scene).toBe(settings.scene);
    expect(from(again, { type: 'back' }, openReceive).scene.name).toBe(
      'receive',
    );
    expect(stageReducer(noSend, close(true, false))).toBe(noSend);
    expect(stageReducer(noReceive, close(false, true))).toBe(noReceive);
  });
});
