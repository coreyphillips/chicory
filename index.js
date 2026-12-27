/**
 * @format
 */

import { AppRegistry } from 'react-native';
import { markBoot, startBootPerf } from './src/services/perf';
import { name as appName } from './app.json';

// The boot report (src/services/perf.ts) times the launch from here. The app
// is required after it starts rather than imported: every import is
// evaluated before this file's own code runs, so an imported App, and the
// wallet code it brings with it, would load before the clock started.
startBootPerf();
// The secure store answers on its own thread, so it is asked before the app's
// code is loaded rather than once each screen that needs it has mounted.
require('./src/services/readAhead').readAhead();
const App = require('./App').default;
markBoot('app-loaded');

AppRegistry.registerComponent(appName, () => App);
// The payment sheet over another app (docs/PAYMENT-SHEET.md), which only
// Android opens. PaymentSheetActivity.kt asks for it by this name.
AppRegistry.registerComponent(
  'chicoryPaymentSheet',
  () => require('./src/sheet/PaymentSheet').default,
);
