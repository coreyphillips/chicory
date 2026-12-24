import { fs, path, ROOT } from '../test-support/node';

/** Android's native modules, read as source: Jest never loads them. */

const SOURCES = path.join(ROOT, 'android/app/src/main/java/com/chicory');
const METHOD =
  /@ReactMethod(\([^)]*\))?\s+(?:override\s+)?fun\s+(\w+)\(([^)]*)\)\s*([=:{])/g;

/** The methods of a Kotlin file that return something React Native refuses. */
const answering = (code: string) =>
  [...code.matchAll(METHOD)]
    .filter(
      ([, options, , parameters, body]) =>
        body !== '{' &&
        !parameters.includes('Promise') &&
        !options?.includes('isBlockingSynchronousMethod'),
    )
    .map(([, , name]) => name);

// React Native refuses a whole module, at the first call to it, when one of
// its methods returns anything: written `fun cancel() = runOnUiThread { }`,
// one returns a Boolean, and the app crashed as it came back to the front.
test('a native method takes a promise, is synchronous, or returns nothing', () => {
  const code = fs
    .readdirSync(SOURCES, { withFileTypes: true })
    .filter(entry => entry.name.endsWith('.kt'))
    .map(entry => fs.readFileSync(path.join(SOURCES, entry.name), 'utf8'));
  expect(
    code.flatMap(text => [...text.matchAll(METHOD)]).length,
  ).toBeGreaterThan(20);
  expect(code.flatMap(answering)).toEqual([]);
  expect(
    answering('@ReactMethod fun cancel() = runOnUiThread { forget() }'),
  ).toEqual(['cancel']);
});
