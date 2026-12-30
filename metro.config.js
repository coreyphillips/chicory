const fs = require('fs');
const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

// The same platform-neutral client powers the native and browser apps. In the
// development workspace the engine and wallet core sit beside this app and are
// watched so an edit there reloads here. A standalone clone installs both from
// GitHub instead, and has no such siblings to watch.
const siblings = [
  path.resolve(__dirname, '../../shared'),
  path.resolve(__dirname, '../../beignet-engine'),
  ...(process.env.BEIGNET_QUALIFICATION_FOLDERS || '')
    .split(path.delimiter)
    .filter(Boolean),
].filter(dir => fs.existsSync(dir));

const prebuiltEngine = path.resolve(
  __dirname,
  'node_modules/@beignet/portable-engine/dist/portable.cjs',
);

const config = {
  watchFolders: siblings,
  transformerPath: require.resolve('./scripts/metro-transformer.cjs'),
  resolver: {
    nodeModulesPaths: [path.resolve(__dirname, 'node_modules')],
    resolveRequest: (context, moduleName, platform) => {
      // Load the pre-built CommonJS bundle directly when installed from
      // node_modules so scripts/metro-transformer.cjs can wrap it without
      // running Babel AST transforms over 10.8 MB of esbuild output.
      if (moduleName === '@beignet/portable-engine' && fs.existsSync(prebuiltEngine)) {
        return { filePath: prebuiltEngine, type: 'sourceFile' };
      }
      return context.resolveRequest(context, moduleName, platform);
    },
  },
};
module.exports = mergeConfig(getDefaultConfig(__dirname), config);
