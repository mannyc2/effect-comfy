/**
 * The entry point for talking to a ComfyUI server.
 *
 * This is a placeholder that proves the toolchain end to end. The real client
 * (HTTP + WebSocket, queue, history, images) lands in follow-up work.
 *
 * @since 0.0.0
 */
import { Context, Layer } from "effect"

/**
 * @since 0.0.0
 * @category models
 */
export interface Options {
  readonly baseUrl: URL
}

/**
 * @since 0.0.0
 * @category services
 */
export class ComfyClient extends Context.Service<
  ComfyClient,
  {
    readonly baseUrl: URL
    readonly endpoint: (path: string) => URL
  }
>()("effect-comfy/ComfyClient") {}

/**
 * @since 0.0.0
 * @category constructors
 */
export const make = (options: Options): ComfyClient["Service"] =>
  ComfyClient.of({
    baseUrl: options.baseUrl,
    endpoint: (path) => new URL(path, options.baseUrl)
  })

/**
 * Configure the client by providing a layer.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = (options: Options): Layer.Layer<ComfyClient> => Layer.succeed(ComfyClient, make(options))
