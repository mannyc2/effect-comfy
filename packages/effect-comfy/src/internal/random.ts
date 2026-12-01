/**
 * The `SecureRandom` the client uses for prompt and client ids: the provided
 * one, so tests and platforms can choose, or the runtime's Web Crypto.
 */
import { Effect, Option } from "effect"
import { SecureRandom } from "effect/crypto"

const fallback = SecureRandom.make((size) => SecureRandom.randomBytesUnsafe(size))

/** The provided `SecureRandom`, or one backed by `crypto.getRandomValues`. */
export const secureRandom: Effect.Effect<SecureRandom.SecureRandom["Service"]> = Effect.map(
  Effect.serviceOption(SecureRandom.SecureRandom),
  (provided) => Option.getOrElse(provided, () => fallback)
)
