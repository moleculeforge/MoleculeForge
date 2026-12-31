/**
 * zod, set never to generate code. The app's Content-Security-Policy forbids eval (script-src 'self'), so zod's first
 * check would probe with new Function, be refused (a CSP violation in the console of the desktop app, the web trial
 * and its engine's worker) and fall back to checking data without generated code anyway. jitless skips the probe and
 * makes the unit tests, which run with no CSP, check data the way the app does. Import zod from here, never directly,
 * so that this runs before any schema is used.
 */
import { config, z } from "zod";

config({ jitless: true });

export { z };
