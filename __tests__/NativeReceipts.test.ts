import { fs, path, ROOT } from '../test-support/node';

/**
 * Native code delivers notices to one paired wallet at a time, so turning them
 * on in a second is refused until they are off in the first. Both platforms
 * say that, and not that a setup is under way, which is another refusal. These
 * read the native sources as text, since no Jest run has a phone.
 */
const ELSEWHERE =
  'Turn off payment notifications in your other paired wallet first.';
const UNDER_WAY = 'Finish the current notification setup first.';

test.each([
  {
    platform: 'Android',
    source: 'android/app/src/main/java/com/chicory/ReceiptPushModule.kt',
    enable: /fun enable\([\s\S]*?ReceiptAlerts\.createChannel/,
    refusals:
      /if \(([^{]*)\) \{\s*promise\.reject\("SESSION", "([^"]*)"\)\s*return@run\s*\}/g,
    when: [
      'active != null && active != scope',
      'activity == null || selection != null',
    ],
  },
  {
    platform: 'iOS',
    source: 'ios/chicory/ReceiptAlerts.swift',
    enable: /func enable\([\s\S]*?requesting = selected/,
    refusals:
      /guard ([^{]*) else \{\s*reject\("SESSION", "([^"]*)", nil\)\s*return\s*\}/g,
    when: ['scope == nil || scope == selected', 'requesting == nil'],
  },
])(
  '$platform says which of the two keeps notices from being turned on',
  ({ source, enable, refusals, when }) => {
    const code = fs.readFileSync(path.join(ROOT, source), 'utf8');
    const [body] = enable.exec(code)!;
    expect(
      [...body.matchAll(refusals)].map(([, condition, words]) => [
        condition,
        words,
      ]),
    ).toEqual([
      [when[0], ELSEWHERE],
      [when[1], UNDER_WAY],
    ]);
  },
);
