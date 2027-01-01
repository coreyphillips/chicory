import { fs, path, ROOT } from '../test-support/node';

/**
 * The native half of the payment sheet (docs/PAYMENT-SHEET.md), read as
 * source: Jest never loads it. It holds the two halves to one another, and
 * the manifest to what keeps the sheet over the app the link was tapped in.
 */

const read = (...parts: string[]) =>
  fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
const MAIN = 'android/app/src/main';
const kotlin = (file: string) =>
  read(MAIN, 'java/com/chicory', file)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

const MANIFEST = read(MAIN, 'AndroidManifest.xml').replace(
  /<!--[\s\S]*?-->/g,
  '',
);
const SHEET =
  /<activity\s[^>]*android:name="\.PaymentSheetActivity"[\s\S]*?<\/activity>/.exec(
    MANIFEST,
  )?.[0] ?? '';
const APP =
  /<activity\s[^>]*android:name="\.MainActivity"[\s\S]*?<\/activity>/.exec(
    MANIFEST,
  )?.[0] ?? '';
const ACTIVITY = kotlin('PaymentSheetActivity.kt');
const BRIDGE = read('src/sheet/native.ts');

test('the sheet takes payment links from a browser, and the app does not', () => {
  for (const scheme of ['bitcoin', 'lightning']) {
    expect(SHEET).toContain(`<data android:scheme="${scheme}" />`);
    expect(APP).not.toContain(`android:scheme="${scheme}"`);
  }
  expect(SHEET.match(/category\.BROWSABLE/g)).toHaveLength(2);
  expect(SHEET.match(/android:scheme=/g)).toHaveLength(2);
});

test('it is see-through, in a task of its own', () => {
  // In the app's task the wallet would show behind it, not the browser.
  expect(SHEET).toContain('android:taskAffinity="${applicationId}.sheet"');
  expect(SHEET).toContain('android:launchMode="singleTask"');
  expect(SHEET).toContain('android:excludeFromRecents="true"');
  // Android 8 stops an app whose see-through activity names an orientation.
  expect(SHEET).toContain('android:screenOrientation="behind"');
  const theme = /<style name="PaymentSheetTheme"[\s\S]*?<\/style>/.exec(
    read(MAIN, 'res/values/styles.xml'),
  )?.[0];
  expect(theme).toContain('android:windowIsTranslucent">true<');
  expect(theme).toContain('@android:color/transparent');
});

test('JavaScript asks only for what the module answers', () => {
  const methods = [...ACTIVITY.matchAll(/@ReactMethod fun (\w+)\(/g)].map(
    ([, name]) => name,
  );
  const asked =
    /interface NativeSheet \{([\s\S]*?)\n\}/.exec(BRIDGE)?.[1] ?? '';
  expect(methods.sort()).toEqual(
    [...asked.matchAll(/^ {2}(\w+)\(/gm)].map(([, name]) => name).sort(),
  );
  expect(ACTIVITY).toContain('override fun getName() = "ChicoryPaymentSheet"');
  expect(BRIDGE).toContain('NativeModules.ChicoryPaymentSheet');
  expect(kotlin('MainApplication.kt')).toContain('add(PaymentSheetPackage())');
});

test('the events and the component have one name on both sides', () => {
  const sent = [
    ...ACTIVITY.matchAll(/const val \w+ = "(ChicoryPaymentSheet\w+)"/g),
  ].map(([, name]) => name);
  const heard = [
    ...BRIDGE.matchAll(/addListener\('(ChicoryPaymentSheet\w+)'/g),
  ].map(([, name]) => name);
  expect(sent).toHaveLength(3);
  expect(sent.sort()).toEqual(heard.sort());
  const component = /getMainComponentName\(\): String = "(\w+)"/.exec(
    ACTIVITY,
  )?.[1];
  expect(read('index.js')).toContain(`'${component}'`);
});

test('the wallet behind is told of neither the link nor Back', () => {
  // React Native reads the launch link off the activity in front, and offers
  // a new intent and Back to every listener in the app.
  expect(
    ACTIVITY.match(/setIntent\(Intent\(intent\)\.setData\(null\)\)/g),
  ).toHaveLength(2);
  expect(ACTIVITY).toMatch(
    /fun onNewIntent\(intent: Intent\?\): Boolean = true/,
  );
  expect(ACTIVITY).toMatch(/fun onBackPressed\(\): Boolean \{[^}]*return true/);
});

test('a sheet that Android builds again opens without its request', () => {
  // By the wallet's own rule (LaunchRequest.kt, and NativeTap.test.ts).
  expect(ACTIVITY.match(/request = paymentLink\(intent\)/g)).toHaveLength(1);
  expect(ACTIVITY).toContain(
    'if (!LaunchRequest.isOld(this, intent, taskId, savedInstanceState)) request = paymentLink(intent)',
  );
});

test('both activities pass on only a pause of their own', () => {
  // React Native stops the app when an activity it does not hold pauses.
  for (const file of ['MainActivity.kt', 'PaymentSheetActivity.kt'])
    expect(kotlin(file)).toContain(
      'WalletActivityDelegate(this, mainComponentName)',
    );
  expect(kotlin('WalletActivityDelegate.kt')).toContain(
    'if (held == null || held === host) super.onPause()',
  );
});
