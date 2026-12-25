/**
 * TypeScript's side of a content mapper, in memory: it sends requests framed as
 * TypeScript frames them, and reads the answers. It frames and reads them by
 * hand, so a test does not check the mapper's framing against itself.
 */
import { assert } from "@effect/vitest"
import { type Cause, Effect, Fiber, Layer, Queue, Schema, Sink, Stdio, Stream, String } from "effect"

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const Answer = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Finite,
    result: Schema.optional(Schema.Unknown),
    error: Schema.optional(Schema.Struct({ message: Schema.String }))
  })
)

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

/** A request as the bytes TypeScript sends. */
export const framed = (id: number, method: string, params: unknown) =>
  Effect.map(encodeJson({ jsonrpc: "2.0", id, method, params }), (body) =>
    encoder.encode(`Content-Length: ${encoder.encode(body).length}\r\n\r\n${body}`)
  )

/** Starts a mapper, for as long as the scope is open. */
export const start = Effect.fnUntraced(function* <E, R>(mapper: Layer.Layer<never, E, R>) {
  const input = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const output = yield* Queue.unbounded<string>()
  const stdio = Stdio.make({
    args: Effect.succeed([]),
    stdin: Stream.fromQueue(input),
    stdout: () =>
      Sink.forEach((chunk: string | Uint8Array) =>
        Queue.offer(output, chunk instanceof Uint8Array ? decoder.decode(chunk) : chunk)
      ),
    stderr: () => Sink.drain
  })
  const program = yield* Layer.launch(mapper).pipe(Effect.provideService(Stdio.Stdio, stdio), Effect.forkScoped)

  /** The next answer. The mapper writes each in one piece. */
  const answer = Effect.gen(function* () {
    const [header, body = ""] = String.split(yield* Queue.take(output), "\r\n\r\n")
    assert.strictEqual(header, `Content-Length: ${encoder.encode(body).length}`)
    return yield* Schema.decodeEffect(Answer)(body)
  })
  return {
    answer,
    send: (chunks: ReadonlyArray<Uint8Array>) => Queue.offerAll(input, chunks),
    /** Closes stdin, and waits for the mapper to end. */
    end: Effect.andThen(Queue.end(input), Fiber.await(program)),
    /** Sends a request and gives its result, `undefined` when the answer is an error. */
    request: (method: string, params: unknown) =>
      framed(1, method, params).pipe(
        Effect.flatMap((message) => Queue.offer(input, message)),
        Effect.andThen(answer),
        Effect.map(({ result }) => result)
      )
  }
})
