// A compiler launcher for the native builds (see reproducible-native.cmake):
// runs the compiler it is given with the source file named relative to the
// build folder, where CMake names it by absolute path.
//
// The path a source is compiled from is the one path -ffile-prefix-map does
// not rewrite: ThinLTO hashes it into the names of the symbols it promotes
// (react-native-reanimated builds with -flto=thin), and those names feed the
// library's build id. Relative, it is the same from any checkout (#162).
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const [compiler, ...args] = process.argv.slice(2);
const source = args.lastIndexOf('-c') + 1;
if (source > 0 && source < args.length && path.isAbsolute(args[source])) {
  args[source] = path.relative(process.cwd(), args[source]);
}
const run = spawnSync(compiler, args, { stdio: 'inherit' });
if (run.error) {
  console.error(`compile-relative.js: ${run.error.message}`);
}
process.exit(run.status ?? 1);
