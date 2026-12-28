'use strict';

/**
 * Delegates every module to Metro's default transformer except the pre-built
 * CommonJS portable engine bundle (`@beignet/portable-engine/dist/portable.cjs`).
 *
 * That bundle is already compiled by esbuild to self-contained ES2020 CommonJS
 * (zero React Native runtime dependencies and zero worklets). Passing its ~10.8 MB
 * / ~290k-line source through Babel AST parsing and codegen eats >4 GB of RAM in
 * Metro and OOMs 8 GB Linux reproducible builders (Docker Desktop and F-Droid).
 * Wrapping it directly with Metro's own JsFileWrapping.wrapModuleString keeps
 * Metro under ~500 MB and preserves identical runtime behavior under Hermes.
 */
const metroTransformWorker = require('metro-transform-worker');
const JsFileWrapping = require('metro/private/ModuleGraph/worker/JsFileWrapping');
const { vlqMapFromTuples } = require('metro-source-map');
const { getCacheKey: getFilesCacheKey } = require('metro-cache-key');

const PREBUILT_ENGINE_RE =
  /(?:^|[\\/])node_modules[\\/]@beignet[\\/]portable-engine[\\/]dist[\\/]portable\.cjs$/;

function countLines(code) {
  let lineCount = 1;
  let lastLineStart = 0;
  const newline = /\r\n?|\n|\u2028|\u2029/g;
  for (const match of code.matchAll(newline)) {
    lineCount++;
    lastLineStart = match.index + match[0].length;
  }
  return { lineCount, lastLineColumn: code.length - lastLineStart };
}

async function transform(config, projectRoot, filename, data, options) {
  if (options.type === 'module' && PREBUILT_ENGINE_RE.test(filename)) {
    const sourceCode = data.toString('utf8');
    const code =
      config.unstable_disableModuleWrapping === true
        ? sourceCode
        : JsFileWrapping.wrapModuleString(sourceCode, config.globalPrefix, {
            unstable_useStaticHermesModuleFactory: Boolean(
              options.customTransformOptions
                ?.unstable_staticHermesOptimizedRequire,
            ),
          });
    const { lineCount, lastLineColumn } = countLines(code);
    const map = vlqMapFromTuples([[lineCount, lastLineColumn]]);
    return {
      dependencies: [],
      output: [
        {
          data: {
            code,
            functionMap: null,
            lineCount,
            map,
          },
          type: 'js/module',
        },
      ],
    };
  }
  return metroTransformWorker.transform(
    config,
    projectRoot,
    filename,
    data,
    options,
  );
}

function getCacheKey(config, opts) {
  return [
    getFilesCacheKey([__filename]),
    metroTransformWorker.getCacheKey(config, opts),
  ].join('$');
}

module.exports = {
  transform,
  getCacheKey,
};
