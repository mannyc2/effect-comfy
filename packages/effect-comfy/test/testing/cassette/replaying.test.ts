/** Which recorded call a replayed one plays, what comes of one that has none, and the cassettes a replay refuses. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Equal, Exit, Formatter, Layer, Result, Schema } from "effect"
import { Cassette } from "../../../src/testing/index.ts"
import { answered, call, ended, failed, listModels, type Program, replayed, stopped } from "./calls.ts"

const workflow = { "1": { class_type: "SaveImage", inputs: {} } }

const models = (folder: string) => call((comfy) => comfy("ListModels", { folder }))
const queued = { promptId: "0b9f4a5e-6c1d-4e2f-8a3b-5c6d7e8f9a0b", queueNumber: 1, nodeErrors: {} }
const queue = (payload: Cassette.Call["payload"]): Cassette.Call => ({
  procedure: "QueuePrompt",
  ...(payload === undefined ? {} : { payload }),
  end: answered(queued)
})

describe("A call plays the recorded one", () => {
  it.effect.each<readonly [which: string, calls: ReadonlyArray<Cassette.Call>, asked: Program, given: unknown]>([
    [
      "with its payload, wherever it is",
      [listModels("vae", answered(["v"])), listModels("loras", answered(["l"]))],
      models("loras"),
      ["l"]
    ],
    [
      "of its procedure, where others have no payload either",
      [
        { procedure: "ClearQueue", end: answered(null) },
        { procedure: "ListEmbeddings", end: answered(["e"]) }
      ],
      call((comfy) => comfy("ListEmbeddings")),
      ["e"]
    ],
    [
      "that comes first, of those with its payload",
      [listModels("vae", answered(["1"])), listModels("vae", answered(["2"])), listModels("vae", answered(["3"]))],
      Effect.all([models("vae"), models("vae")]),
      [["1"], ["2"]]
    ],
    [
      "with the keys of its payload in another order",
      [queue({ workflow, front: true })],
      call((comfy) => comfy("QueuePrompt", { front: true, workflow })),
      queued
    ],
    [
      "that sent no key or token, where it sends both",
      [queue({ workflow })],
      call((comfy) =>
        comfy("QueuePrompt", { workflow, extraData: { api_key_comfy_org: "key", auth_token_comfy_org: "token" } })
      ),
      queued
    ],
    [
      "that has an answer, where it discards it",
      [listModels("vae", answered(["v"]))],
      call((comfy) => comfy("ListModels", { folder: "vae" }, { discard: true })),
      undefined
    ]
  ])("%s", ([, calls, asked, given]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* replayed(asked, calls), given)
    })
  )

  it.effect("and leaves the others unplayed, in their order", () =>
    Effect.gen(function* () {
      const calls = Array.map(["vae", "loras", "checkpoints"], (folder) => listModels(folder, answered([])))
      const unplayed = Effect.flatMap(Cassette.Player, (player) => player.unplayed)
      const left = yield* replayed(Effect.andThen(models("loras"), unplayed), calls)
      assert.deepStrictEqual(left, [listModels("vae", answered([])), listModels("checkpoints", answered([]))])
    })
  )
})

describe("A call dies when the cassette has", () => {
  const vae = listModels("vae", answered(["v"]))
  it.effect.each<
    readonly [
      what: string,
      calls: ReadonlyArray<Cassette.Call>,
      asked: Program,
      died: Cassette.NoRecording,
      message: string
    ]
  >([
    [
      "only other payloads",
      [vae, listModels("loras", answered([]))],
      models("checkpoints"),
      new Cassette.NoRecording({ procedure: "ListModels", payload: { folder: "checkpoints" }, unplayed: 2 }),
      'The cassette has no ListModels call to play with the payload {"folder":"checkpoints"}; 2 calls of ListModels with other payloads are unplayed.'
    ],
    [
      "one other payload",
      [vae],
      models("loras"),
      new Cassette.NoRecording({ procedure: "ListModels", payload: { folder: "loras" }, unplayed: 1 }),
      'The cassette has no ListModels call to play with the payload {"folder":"loras"}; 1 call of ListModels with other payloads is unplayed.'
    ],
    [
      "played it already",
      [vae],
      Effect.andThen(models("vae"), models("vae")),
      new Cassette.NoRecording({ procedure: "ListModels", payload: { folder: "vae" }, unplayed: 0 }),
      'The cassette has no ListModels call to play with the payload {"folder":"vae"}; 0 calls of ListModels with other payloads are unplayed.'
    ],
    [
      "no call of a procedure without a payload",
      [vae],
      call((comfy) => comfy("GetSystemStats")),
      new Cassette.NoRecording({ procedure: "GetSystemStats", unplayed: 0 }),
      "The cassette has no GetSystemStats call to play with the payload null; 0 calls of GetSystemStats with other payloads are unplayed."
    ]
  ])("%s", ([, calls, asked, died, message]) =>
    Effect.gen(function* () {
      const defect = Result.getOrUndefined(Exit.findDefect(yield* Effect.exit(replayed(asked, calls))))
      assert.isTrue(Equal.equals(defect, died), Formatter.format(defect))
      assert.strictEqual(died.message, message)
    })
  )

  it.effect("no answer, as it was discarded", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(replayed(models("vae"), [listModels("vae", ended())]))
      assert.deepStrictEqual(
        Result.map(Exit.findDefect(exit), (defect) => Schema.is(Cassette.InvalidCassette)(defect)),
        Result.succeed(true)
      )
    })
  )
})

it.effect("a cassette is refused with every call that the procedures' schemas do not take", () =>
  Effect.gen(function* () {
    const refused = yield* Effect.flip(
      Layer.build(
        Cassette.layerReplay({
          calls: [
            listModels("vae", answered(["fine"])),
            { procedure: "Nope", end: stopped },
            listModels("vae", answered(5)),
            listModels("vae", failed("no error of its")),
            { procedure: "SubscribeLogs", payload: {}, elements: [{ value: "no entry", at: 0 }], end: ended() }
          ]
        })
      )
    )
    assert.instanceOf(refused, Cassette.InvalidCassette)
    assert.deepStrictEqual(refused.problems, [
      "calls[1] (Nope): ComfyRpcs has no such procedure",
      "calls[2] (ListModels): Expected array",
      'calls[3] (ListModels): Expected { readonly "_tag": "ComfyRequestError", ... }',
      "calls[4] (SubscribeLogs): Expected object"
    ])
    assert.strictEqual(refused.message, Array.join(refused.problems, "\n"))
  })
)
