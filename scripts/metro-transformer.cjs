'use strict';

/**
 * Delegates every module to Metro's default transformer except the pre-built
 * CommonJS portable engine bundle (`@beignet/portable-engine/dist/portable.cjs`).
 *
 * That bundle is compiled by esbuild to ES2020 CommonJS with zero external
 * runtime dependencies and zero worklets, but Hermes still needs React Native's
 * syntax downleveling (for example block scoping for `for (let ... of ...)`
 * closures and async-to-generator). Running Metro's full pipeline (worklets
 * plugin + AST retention + source maps + Terser re-parse) on ~10.8 MB of
 * esbuild output peaks above 4.4 GB RSS and OOMs 8 GB Linux reproducible
 * builders. Transforming portable.cjs with `@react-native/babel-preset`
 * directly (no worklets, no source maps, no Terser pass since hermesc compiles
 * it to bytecode) and wrapping with `JsFileWrapping.wrapModuleString` keeps
 * peak RSS under ~2 GB while preserving full Hermes runtime semantics.
 */
const babel = require('@babel/core');
const metroTransformWorker = require('metro-transform-worker');
const JsFileWrapping = require('metro/private/ModuleGraph/worker/JsFileWrapping');
const { vlqMapFromTuples } = require('metro-source-map');
const { getCacheKey: getFilesCacheKey } = require('metro-cache-key');
const rnBabelPreset = require.resolve('@react-native/babel-preset');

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
    const rawCode = data.toString('utf8');
    const transformed = babel.transformSync(rawCode, {
      filename,
      configFile: false,
      babelrc: false,
      compact: true,
      comments: false,
      sourceMaps: false,
      ast: false,
      presets: [
        [
          rnBabelPreset,
          {
            unstable_transformProfile:
              options.unstable_transformProfile || 'hermes-stable',
            dev: false,
            disableImportExportTransform: true,
            enableBabelRuntime: false,
          },
        ],
      ],
    });
    const sourceCode = transformed?.code ?? rawCode;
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
