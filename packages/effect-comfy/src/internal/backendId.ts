/**
 * The name of a backend, apart from the pool's other schemas (`PoolSchema`): the
 * pool's errors hold it, and a page that only calls a host reads those.
 */
import { Schema } from "effect"

/**
 * An opaque, URL- and header-safe name for one ComfyUI backend in a pool
 * (such as `gpu-0`, `a100-flux`, or `4090-sdxl`): 1–64 lowercase ASCII
 * letters, digits, `.`, `_` or `-`, starting with a letter or digit.
 *
 * Never carries a URL, slash, whitespace, or control character.
 *
 * **Example** (Validating a backend id)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { PoolSchema } from "effect-comfy/pool"
 *
 * Schema.is(PoolSchema.BackendId)("gpu-0") // => true
 * Schema.is(PoolSchema.BackendId)("http://10.0.0.1:8188") // => false
 * ```
 *
 * @since 0.0.3
 * @category identifiers
 */
export const BackendId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/, {
    message: "a backend id must be 1-64 lowercase letters, digits, '.', '_' or '-', starting with a letter or digit"
  })
).pipe(Schema.brand("BackendId"))

/**
 * @since 0.0.3
 * @category identifiers
 */
export type BackendId = typeof BackendId.Type
