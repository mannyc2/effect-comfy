/** A request that a test can read afterwards. */
import { Effect, Ref, Schema } from "effect"
import { requestJson } from "./answers.ts"
import { FakeState } from "./state.ts"

/** Notes a POSTed JSON body in `posts`, then decodes it. */
export const recordPost = <A>(path: string, schema: Schema.Decoder<A>) =>
  requestJson.pipe(
    Effect.tap((body) =>
      Effect.flatMap(FakeState, (state) => Ref.update(state.posts, (all) => [...all, { path, body }]))
    ),
    Effect.flatMap((body) => Schema.decodeUnknownEffect(schema)(body)),
    Effect.orDie
  )
