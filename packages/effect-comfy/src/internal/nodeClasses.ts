/**
 * A server's node classes, asked for one at a time with
 * `GET /api/object_info/{class}`.
 *
 * ComfyUI answers 500 each time it is asked about a class whose definition
 * fails, and leaves that class out when it is asked about all of them. Such a
 * class counts as one the server does not have, as it does in ComfyUI's editor,
 * which knows the classes from that list. In a pool, another server then gets
 * the call, and the one with that class stays in use. An error that passes says
 * nothing about the class, so that one stays an error.
 */
import { Array, Cache, Context, Duration, Effect, Exit, Layer, Option, Record, Schema, SynchronizedRef } from "effect"
import { ComfyConnection } from "../ComfyConnection.ts"
import type { ComfyRequestError } from "../ComfyError.ts"
import type { NodeReplacements } from "../ComfySchema.ts"
import * as NodeSpec from "../workflow/NodeSpec.ts"
import { ComfyHttp, isNotFound, pathPart } from "./http.ts"
import * as Wire from "./wire.ts"

/** The server's node classes. One it does not have is left out, not an error. */
export class NodeClasses extends Context.Service<
  NodeClasses,
  {
    /** One class's definition under its name, asked for each time. */
    readonly definitionOf: (classType: string) => Effect.Effect<NodeSpec.ObjectInfo, ComfyRequestError>
    /**
     * The specs of several classes. Each is kept for a minute, and not past a
     * reconnect, since a restarted server may have other custom nodes.
     */
    readonly specsOf: (
      classTypes: ReadonlyArray<string>
    ) => Effect.Effect<Record<string, NodeSpec.NodeSpec>, ComfyRequestError>
    /** The classes the server puts in for those it lacks, asked for each time. */
    readonly replacements: Effect.Effect<NodeReplacements, ComfyRequestError>
    /** Has the next `specsOf` ask for these classes again. */
    readonly forget: (classTypes: ReadonlyArray<string>) => Effect.Effect<void>
  }
>()("effect-comfy/internal/NodeClasses") {}

// How many classes `specsOf` asks for at once.
const CONCURRENCY = 8

// More node classes than any server has, so the cache never evicts in use.
const SPEC_CAPACITY = 4096

// How long an answer is kept, so that a template loaded again soon after lists
// the same models and images without asking the server. Failures are not kept.
const timeToLive = (exit: Exit.Exit<unknown, unknown>): Duration.Duration =>
  Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero

// The list of all classes, read for its names alone: a class in it that cannot
// be read says nothing about the others.
const ClassNames = Schema.Record(Schema.String, Schema.Unknown)

/** Needs the connection, whose reconnects say that ComfyUI may have restarted. */
export const layer: Layer.Layer<NodeClasses, never, ComfyConnection | ComfyHttp> = Layer.effect(
  NodeClasses,
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const { getJson } = yield* ComfyHttp

    // The names of all classes whose definition works.
    const working = yield* Cache.makeWith(
      (_all: "all") => Effect.map(getJson("/api/object_info", ClassNames), (info) => Record.keys(info)),
      { capacity: 1, timeToLive: (exit) => timeToLive(exit) }
    )
    const askFor = (classType: string) =>
      Effect.catchIf(
        getJson(`/api/object_info/${pathPart(classType)}`, NodeSpec.ObjectInfo),
        ({ status }) => status === 500,
        (error) =>
          Effect.flatMap(Cache.get(working, "all"), (names) =>
            Array.contains(names, classType) ? Effect.fail(error) : Effect.succeed<NodeSpec.ObjectInfo>({})
          )
      )
    const specCache = yield* Cache.makeWith(
      (classType: string) =>
        Effect.map(askFor(classType), (info) =>
          Option.map(Record.get(info, classType), (definition) => NodeSpec.fromDefinition(classType, definition))
        ),
      { capacity: SPEC_CAPACITY, timeToLive: (exit) => timeToLive(exit) }
    )

    // The connection count the caches were filled under. Updated with the
    // invalidation, so no lookup reads them while they are being emptied.
    const cachedAt = yield* SynchronizedRef.make(0)
    const forgetAll = Effect.andThen(Cache.invalidateAll(working), Cache.invalidateAll(specCache))
    const forgetAfterReconnect = Effect.flatMap(connection.connects, (connects) =>
      SynchronizedRef.updateEffect(cachedAt, (filledAt) =>
        filledAt === connects ? Effect.succeed(filledAt) : Effect.as(forgetAll, connects)
      )
    )

    return NodeClasses.of({
      replacements: getJson("/api/node_replacements", Wire.RawNodeReplacements).pipe(
        Effect.map((raw) => Wire.toNodeReplacements(raw)),
        // A server older than node replacements has no such route, and
        // replaces no class in the prompts it is sent.
        Effect.catchIf(
          (error) => isNotFound(error),
          () => Effect.succeed<NodeReplacements>({})
        )
      ),
      definitionOf: (classType) => Effect.andThen(forgetAfterReconnect, askFor(classType)),
      specsOf: Effect.fn("NodeClasses.specsOf")(function* (classTypes: ReadonlyArray<string>) {
        yield* forgetAfterReconnect
        const specs = yield* Effect.all(
          Record.fromIterableWith(classTypes, (classType) => [classType, Cache.get(specCache, classType)]),
          { concurrency: CONCURRENCY }
        )
        return Record.getSomes(specs)
      }),
      forget: (classTypes) =>
        Effect.forEach(classTypes, (classType) => Cache.invalidate(specCache, classType), { discard: true })
    })
  })
)
