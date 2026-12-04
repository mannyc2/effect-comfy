/**
 * Effect UI native (macOS / iOS / Android via Fabric) monitor spike sharing
 * `ConsoleMonitorLogic`.
 *
 * `main.ts` is the Fabric surface registration entry point and is kept separate
 * from component exports so tests run in plain Node without a React Native
 * runtime.
 *
 * @since 0.0.0
 */

export * from "./NativeMonitor.ts"
