/**
 * Fabric surface registration entry for macOS (`react-native-macos`), iOS,
 * and Android.
 *
 * In a React Native / `react-native-macos` host bundle, import
 * `@effect/ui-native/networking` once before calling `registerApp(...)` so
 * `globalThis.WebSocket` is installed for `ComfyClient.layerRemote`.
 *
 * @since 0.0.0
 */
import * as NativeApp from "@effect/ui-native/NativeApp"
import { Layer, type Redacted } from "effect"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import { ComfyClient } from "effect-comfy"
import { NativeMonitor } from "./NativeMonitor.ts"

/**
 * Connection options for mounting the native monitor against a `ComfyHost`.
 *
 * @since 0.0.0
 * @category models
 */
export interface NativeAppOptions {
  /** The `ComfyHost` RPC WebSocket URL, such as `ws://127.0.0.1:8189/rpc`. */
  readonly url: string
  /** Optional bearer token for the `ComfyHost` upgrade request. */
  readonly token?: Redacted.Redacted | undefined
}

/**
 * Builds the surface `Layer` mounting `NativeMonitor` against a remote
 * `ComfyHost`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerApp = (options: NativeAppOptions): Layer.Layer<never, never, NativeApp.Surface> =>
  NativeApp.mount(NativeMonitor, {}).pipe(
    Layer.provide(
      Layer.merge(
        Reactivity.layer,
        ComfyClient.layerRemote(options).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal))
      )
    )
  )

/**
 * Registers the app on Fabric so macOS, iOS, and Android host shells mount
 * `NativeMonitor` on every started surface.
 *
 * @since 0.0.0
 * @category entry
 */
export const registerApp = (options: NativeAppOptions): void => {
  NativeApp.register(layerApp(options))
}
