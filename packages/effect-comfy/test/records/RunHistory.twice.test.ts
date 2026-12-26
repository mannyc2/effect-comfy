/** What `RunHistory` offers when another run did the same already, or may still be doing it. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Record } from "effect"
import { isLink } from "../../src/internal/apiGraph.ts"
import type { RunHistory, RunRecord } from "../../src/records/index.ts"
import {
  changed,
  failed,
  id,
  type More,
  node,
  outOfMemory,
  plainWith,
  refused,
  run,
  server,
  timed,
  unheard,
  type Workflow,
  workflow
} from "./pictures.ts"
import { fixesOf, fixTold, troubleOf } from "./telling.ts"

const large = { width: 1536, height: 1024 }
const toUsualSize = "5 width 1536 to 1152, height 1024 to 768"

const begun: More = { outcome: undefined, ended: undefined }
const lost: More = { outcome: { _tag: "Broken", error: "ComfyUnreachable" }, queued: 200 }
const dropped: More = { outcome: { _tag: "Broken", error: "PromptNotFound" }, queued: 200, running: undefined }
const stopped: More = { outcome: { _tag: "Stopped" } }
const interrupted: More = { outcome: { _tag: "Interrupted" } }
const broken = (error: string, status?: number): More => ({ outcome: { _tag: "Broken", error, status } })
/** ComfyUI didn't let it in. */
const turnedAway: More = { ...unheard, ...broken("ErrorStatus", 503) }

/** What is offered for a run, each with the run that did it already. */
const offersOf = ({ fixes }: RunHistory.Trouble) => Array.map(fixes, (each) => [fixTold(each), each.done])
const offers = (own: RunRecord.RunRecord, ...others: ReadonlyArray<RunRecord.RunRecord>) =>
  offersOf(troubleOf(own, others))

/** An upscaler that nothing reads from, as a patch leaves it. */
const loose: Workflow = {
  "10": node("UpscaleModelLoader", { model_name: "4x.pth" }),
  "11": node("ImageUpscaleWithModel", { upscale_model: ["10", 0], image: ["8", 0] })
}

layer(Layer.empty)("a change that would help", (it) => {
  const own = run(20, { ...large, seed: 2 }, outOfMemory("3"))
  const offered = (...tries: ReadonlyArray<RunRecord.RunRecord>) => offers(own, run(10, {}), ...tries)

  it.effect("is not offered while another run may be making it, or may have made it unseen", () =>
    Effect.sync(() => {
      // Someone tried it, before the large one or after it.
      for (const at of [5, 30]) {
        const tried = (more: More) => run(at, { seed: 2 }, more)
        assert.deepStrictEqual(
          Array.map([begun, lost, dropped, stopped], (more) => offered(tried(more))),
          [[], [], [], []]
        )
        // ComfyUI said nothing of it. But it had said what it is, or its answer leaves open whether it got the prompt.
        const { url, ...told } = server
        const absent: More = { ...unheard, server: { url } }
        for (const more of [
          ...Array.map(Record.toEntries(told), ([key, value]) => ({ ...stopped, server: { url, [key]: value } })),
          { ...broken("ComfyUnreachable"), server },
          broken("InvalidAnswer", 200),
          broken("ErrorStatus", 504)
        ]) {
          assert.deepStrictEqual(offered(tried({ ...absent, ...more })), [])
        }
        // Another picture says nothing, and neither does a try that is known to have come to nothing.
        for (const other of [
          run(at, { seed: 3 }, lost),
          run(at, { seed: 2, text: "~bbbbbbbbbbbb" }, lost),
          tried(interrupted),
          tried({ ...stopped, ...absent }),
          tried(turnedAway)
        ]) {
          assert.deepStrictEqual(offered(other), [[toUsualSize, undefined]])
        }
        // But when the program had chosen the prompt's id, ComfyUI may have it from before.
        for (const more of [{ ...stopped, ...absent }, turnedAway]) {
          assert.deepStrictEqual(offered(tried({ ...more, promptId: "0a1b" })), [])
        }
        // One that made it does, whatever became of the others.
        assert.deepStrictEqual(offered(tried({}), run(40, { seed: 2 }, lost)), [[toUsualSize, id(at)]])
      }
    })
  )

  it.effect("is offered once another run saw how that prompt ended", () =>
    Effect.sync(() => {
      const promptId = "0a0b0c0d-0000-4000-8000-000000000001"
      // One run queued it. Another found it, and was stopped at 16 seconds.
      const watched = run(15, { seed: 2 }, { ...stopped, promptId })
      const until = (ended: number, of = promptId) => run(5, { seed: 2 }, { ...interrupted, promptId: of, ended })
      assert.deepStrictEqual(offered(watched, until(12_000)), [[toUsualSize, undefined]])
      // It was queued again since, or it was another prompt.
      assert.deepStrictEqual(offered(watched, until(8_000)), [])
      assert.deepStrictEqual(offered(watched, until(12_000, "0a0b0c0d-0000-4000-8000-000000000002")), [])
      // The last end counts, whichever run saw it.
      assert.deepStrictEqual(offered(watched, until(12_000), run(6, { seed: 2 }, { ...interrupted, promptId })), [
        [toUsualSize, undefined]
      ])
    })
  )

  it.effect("is not offered then either when it leaves a node out, or when ComfyUI refused the run", () =>
    Effect.sync(() => {
      const upscaled = run(20, { seed: 2 }, outOfMemory("11", "ImageUpscaleWithModel"))
      const plain = { seed: 2, upscale: false }
      const without = "without ImageUpscaleWithModel (UpscaleModelLoader)"
      assert.deepStrictEqual(fixesOf(upscaled), [without])
      assert.deepStrictEqual(fixesOf(upscaled, run(30, plain, begun)), [])
      // Where the upscaler had worked before, the same can be tried again, too.
      assert.deepStrictEqual(
        Array.map([run(30, { seed: 3 }), run(30, plain, begun), run(30, plain)], (other) =>
          offers(upscaled, run(10, {}), other)
        ),
        [
          [
            ["again", undefined],
            [without, undefined]
          ],
          [["again", undefined]],
          [
            ["again", undefined],
            [without, id(30)]
          ]
        ]
      )
      const tooHigh = { code: "value_bigger_than_max", node: "3", classType: "KSampler", input: "cfg" }
      const strong = run(20, { seed: 2, cfg: 400 }, refused(tooHigh))
      assert.deepStrictEqual(fixesOf(strong, run(10, {})), ["3 cfg 400 to 6"])
      assert.deepStrictEqual(fixesOf(strong, run(10, {}), run(30, { seed: 2 }, begun)), [])
    })
  )

  it.effect("is not offered then for a black picture either", () =>
    Effect.sync(() => {
      const strong = run(20, { seed: 2, cfg: 30 })
      const usual = { seed: 2 }
      assert.deepStrictEqual(
        Array.map([run(30, { seed: 3 }), run(30, usual, begun), run(30, usual)], (other) =>
          offersOf(troubleOf(strong, [run(10, {}), other], true))
        ),
        [[["3 cfg 30 to 6", undefined]], [], [["3 cfg 30 to 6", id(30)]]]
      )
    })
  )

  it.effect("is known in a run without the nodes that nothing reads from, whatever ComfyUI has of those", () =>
    Effect.sync(() => {
      const sized = (settings: typeof large | undefined, seed: number, nodes: Workflow = {}) =>
        plainWith(nodes, { ...settings, seed })
      const tooLarge = run(20, sized(large, 2, loose), outOfMemory("3"))
      const small = sized(undefined, 1, loose)
      const usual = Record.keys(sized(undefined, 1))
      // No run says what an upscaler at the end is for, or ComfyUI had its result from before, or it did not run.
      for (const before of [run(10, sized(undefined, 1)), run(10, small), run(10, small, { cached: usual })]) {
        for (const other of [sized(undefined, 2), sized(undefined, 2, loose)]) {
          assert.deepStrictEqual(offers(tooLarge, before, run(30, other, lost)), [])
        }
      }
    })
  )
})

const took = (of: Workflow, ...without: ReadonlyArray<string>): More =>
  timed(
    Record.map(
      Record.filter(of, (_, at) => !Array.contains(without, at)),
      () => 100
    )
  )

/** A run that worked. All its nodes ran but the loose ones. */
const worked = (second: number, of: Workflow, more: More = {}) =>
  run(second, of, { ...took(of, "10", "11"), cached: [], ...more })

/** The run that made what another, which failed by chance, was to give. */
const doneFor = (wanted: Workflow, ...others: ReadonlyArray<RunRecord.RunRecord>) =>
  Array.map(
    troubleOf(run(20, wanted, failed("3")), [
      worked(10, { ...wanted, ...changed("3", { ...wanted["3"]?.inputs, seed: 1 }) }),
      ...others
    ]).fixes,
    ({ done }) => done
  )

const picture = (nodes: Workflow = {}) => plainWith({ ...changed("3", { seed: 2 }), ...nodes })
const shown = (at: string): Workflow => ({ [at]: node("PreviewImage", { images: ["8", 0] }) })

/** With a node of someone's own at the end, whose name says nothing. */
const sent = (seed = 2) => picture({ "12": node("ImageToPhone", { images: ["8", 0] }), ...changed("3", { seed }) })

/** With marks for what someone wrote: a prompt, and the names of a node of their own and of its inputs. */
const noted = (seed: number, mark: string): Workflow =>
  picture({
    ...changed("3", { seed }),
    ...changed("6", { text: `~${mark}00000000` }),
    "12": node(`~${mark}11111111`, {
      images: ["8", 0],
      [`~${mark}22222222`]: 1,
      [`~${mark}33333333`]: `~${mark}44444444`
    }),
    ...changed("9", { images: ["12", 0] })
  })

/** The same picture before it, with another seed. */
const seeded = (of: Workflow, seed = 1): Workflow => ({ ...of, "3": node("KSampler", { ...of["3"]?.inputs, seed }) })

/** Another try, which ComfyUI didn't let in. */
const notLetIn = (of: Workflow = picture()) => run(20, of, { ...turnedAway, cached: [] })

/** ComfyUI left a node out of what it queued, with all that reads from it. */
const lacking = (at: string, classType: string, input: string): More => ({
  leftOut: [{ code: "required_input_missing", node: at, classType, input }]
})

/** Whether a node of this class is known to be an output, so that a run without it surely gave something else. */
const isKnownOutput = (classType: string): boolean => {
  const wanted = picture({ "12": node(classType, { images: ["8", 0] }) })
  return offers(run(20, wanted, failed("3")), run(10, seeded(wanted)), worked(30, picture())).length > 0
}

layer(Layer.empty)("two runs that were to give the same", (it) => {
  it.effect("can have other ids and names, and nodes that nothing reads from", () =>
    Effect.sync(() => {
      const renamed = Record.fromEntries(
        Array.map(Record.toEntries(picture()), ([at, { class_type: classType, inputs }]) => [
          `9${at}`,
          node(
            classType,
            Record.map(inputs, (value) => (isLink(value) ? [`9${value[0]}`, value[1]] : value))
          )
        ])
      )
      const turned = Record.map(picture(), ({ class_type: classType, inputs }) =>
        node(classType, Record.fromEntries(Array.reverse(Record.toEntries(inputs))))
      )
      const named = picture(changed("9", { filename_prefix: "~aaaaaaaaaaaa" }))
      const others = [picture(), picture(loose), named, renamed, turned]
      for (const wanted of [picture(), picture(loose)]) {
        assert.deepStrictEqual(
          Array.map(others, (made) => doneFor(wanted, worked(30, made))),
          Array.map(others, () => [id(30)])
        )
      }
    })
  )

  it.effect("can have a node to spare once a run shows that nothing runs for it", () =>
    Effect.sync(() => {
      const made = worked(30, picture())
      const own = run(20, picture(loose), failed("3"))
      // Without that, the same may have been made already. That another node read from an upscaler doesn't show it:
      // most of ComfyUI's outputs pass on what they save. Neither does it that ComfyUI had its result from before.
      const upscaled = workflow({ seed: 1 })
      const cached = worked(10, seeded(picture(loose)), { cached: Record.keys(loose) })
      assert.deepStrictEqual(
        [offers(own, run(10, upscaled, took(upscaled)), made), offers(own, cached, made)],
        [[], []]
      )
      // ComfyUI left it alone another time.
      assert.deepStrictEqual(offers(own, cached, worked(5, seeded(picture(loose), 3)), made), [["again", id(30)]])
      // Or it only held a value, before a patch set the input itself.
      const steps: Workflow = { "50": node("PrimitiveInt", { value: 28 }) }
      const held = worked(5, picture({ ...steps, ...changed("3", { seed: 3, steps: ["50", 0] }) }))
      const set = run(20, picture(steps), failed("3"))
      assert.deepStrictEqual(offers(set, run(10, seeded(picture(steps))), held, made), [["again", id(30)]])
    })
  )

  it.effect("differ in nothing that leads there, nor in a seed", () =>
    Effect.sync(() => {
      const drawn = (at: string, from: number) =>
        picture({ [at]: node("DrawSeed", { from, to: 99 }), ...changed("3", { seed: [at, 0] }) })
      const half = (slot: number) =>
        picture({
          "42": node("SplitBatch", { samples: ["5", 0] }),
          ...changed("3", { seed: 2, latent_image: ["42", slot] })
        })
      assert.deepStrictEqual(
        [
          doneFor(picture(), worked(30, picture(changed("3", { seed: 3 })))),
          doneFor(picture(), worked(30, picture(changed("6", { text: "~bbbbbbbbbbbb" })))),
          // The same numbers and nodes, each in the other's place.
          doneFor(picture(), worked(30, picture(changed("5", { width: 768, height: 1152 })))),
          doneFor(picture(), worked(30, picture(changed("3", { seed: 2, positive: ["7", 0], negative: ["6", 0] })))),
          doneFor(drawn("40", 5), worked(30, drawn("41", 5))),
          doneFor(drawn("40", 5), worked(30, drawn("40", 6))),
          doneFor(half(0), worked(30, half(1)))
        ],
        [[undefined], [undefined], [undefined], [undefined], [id(30)], [undefined], [undefined]]
      )
    })
  )

  it.effect("give all that was asked for", () =>
    Effect.sync(() => {
      const both = picture(shown("12"))
      assert.deepStrictEqual(doneFor(picture(), worked(30, both)), [id(30)])
      assert.deepStrictEqual(doneFor(both, worked(30, picture())), [undefined])
      // One that had a part of it from before comes last: ComfyUI didn't save that again.
      const rest = worked(30, both, { ...took(both, "12"), cached: ["12"] })
      assert.deepStrictEqual([doneFor(both, rest), doneFor(both, worked(25, both), rest)], [[id(30)], [id(25)]])
      // Of several, it is the newest.
      assert.deepStrictEqual(doneFor(both, worked(30, both), worked(40, both)), [id(40)])
      // A node that ran with nothing reading from it is one that a workflow runs for, though another can read from it.
      const read = worked(5, { ...sent(3), "13": node("Count", { of: ["12", 0] }) })
      assert.deepStrictEqual(doneFor(sent(), worked(30, picture()), read), [undefined])
    })
  )

  it.effect("can be the same though one lacks a part, which a node keeps ComfyUI from each time", () =>
    Effect.sync(() => {
      const both = picture(shown("12"))
      const lacks = (at: number) => worked(at, both, took(both, "12"))
      const before = worked(10, seeded(both))
      const tooLarge = run(
        20,
        { ...both, "5": node("EmptyLatentImage", { ...both["5"]?.inputs, ...large }) },
        outOfMemory("3")
      )
      assert.deepStrictEqual(
        Array.map([5, 30], (at) => offers(tooLarge, before, lacks(at))),
        [[], []]
      )
      // Who asked for the same after it wanted it anyway, whatever became of that.
      assert.deepStrictEqual(
        Array.map([5, 30], (at) => [
          offers(run(20, both, failed("3")), before, lacks(at)),
          offers(notLetIn(both), lacks(at)),
          offersOf(troubleOf(worked(20, both), [lacks(at)], true))
        ]),
        [Array.replicate([["again", undefined]], 3), Array.replicate([], 3)]
      )
    })
  )

  it.effect("give no more than they were asked for", () =>
    Effect.sync(() => {
      const both = picture(shown("12"))
      const one: More = { ...took(both, "12"), outputs: ["9"] }
      assert.deepStrictEqual(
        [
          doneFor(both, worked(30, both, one)),
          // ComfyUI also lists what it has of the others. And all that is known of a prompt can be that it succeeded.
          doneFor(both, worked(30, both, { ...one, cached: ["12"] })),
          doneFor(both, worked(30, both, { ...one, nodes: {} })),
          doneFor(picture(), worked(30, both, { ...one, nodes: {} }))
        ],
        [[undefined], [undefined], [undefined], [id(30)]]
      )
      const own = run(20, both, { ...failed("3"), outputs: ["9"] })
      const open = (at: string) => run(30, both, { ...begun, outputs: [at] })
      assert.deepStrictEqual(
        Array.map([worked(30, picture()), open("9"), open("12")], (other) => offers(own, run(10, seeded(both)), other)),
        [[["again", id(30)]], [], [["again", undefined]]]
      )
    })
  )

  it.effect("give what the workflow runs for, which one shows that did without", () =>
    Effect.sync(() => {
      const own = run(20, sent(), failed("3"))
      const before = (more: More) => offers(own, worked(5, sent(1), more), worked(30, picture()))
      // It worked, and did not run the node, nor another that reads from it.
      const without = took(sent(), "12")
      assert.deepStrictEqual(before(without), [["again", id(30)]])
      const counted = worked(5, { ...sent(1), "13": node("Count", { of: ["12", 0] }) }, without)
      assert.deepStrictEqual(offers(own, counted, worked(30, picture())), [["again", id(30)]])
      assert.deepStrictEqual(
        [
          // That says nothing when it was not asked for all, or when the node was left out for a mistake.
          before({ ...without, outputs: ["9"] }),
          before({ ...without, ...lacking("12", "ImageToPhone", "images") }),
          // Neither does it when the run came to its prompt late, or too late,
          before(took(sent(), "3", "4", "5", "6", "7", "12")),
          before({ nodes: {} }),
          // or when ComfyUI had the result of the node from before, or when the run failed.
          before({ ...without, cached: ["12"] }),
          before({ ...without, ...failed("9", "SaveImage") })
        ],
        Array.replicate([], 6)
      )
    })
  )

  it.effect("give what nodes at the end make that are called like outputs, also when no run shows it", () =>
    Effect.sync(() => {
      const known = [
        "SaveImage",
        "saveImageWithMetadata",
        "PreviewAny",
        "ShowText|pysssy",
        "DisplayAny",
        "CheckpointSave",
        "Image Saver",
        "Mesh Viewer",
        "Image Comparer (rgthree)",
        "VHS_VideoCombine"
      ]
      const unknown = [
        "ImageToPhone",
        "ModelMergeMochiPreview",
        "LTX2SamplingPreviewOverride",
        "Unsaved",
        "ViewerSettings",
        "Image Comparer Settings",
        "VHS_VideoCombineSettings"
      ]
      assert.deepStrictEqual(
        Array.filter([...known, ...unknown], (each) => isKnownOutput(each)),
        known
      )
    })
  )

  it.effect("give a picture that is saved on the way, whatever comes after it", () =>
    Effect.sync(() => {
      const passed = picture({ ...loose, "11": node("ImageUpscaleWithModel", { image: ["9", 0] }) })
      const own = run(20, passed, failed("3"))
      const open = (of: Workflow) => offers(own, run(10, seeded(passed)), run(30, of, begun))
      assert.deepStrictEqual([open(picture()), open(sent())], [[], []])
      assert.deepStrictEqual(open(picture({ "9": node("ImageToPhone", { images: ["8", 0] }) })), [["again", undefined]])
      // So does one that was only asked for what comes after it.
      const after = run(30, passed, { ...begun, outputs: ["11"] })
      assert.deepStrictEqual(offers(run(20, picture(), failed("3")), run(10, seeded(picture())), after), [])
    })
  )

  it.effect("give all but what ComfyUI leaves out for a mistake", () =>
    Effect.sync(() => {
      const width: Workflow = { "50": node("PrimitiveInt", { value: 1 }) }
      const narrowed = { ...shown("12"), "13": node("ImageScale", { image: ["8", 0], width: ["50", 0] }), ...width }
      const [unconnected, tooNarrow] = [
        picture({ "12": node("PreviewImage", {}) }),
        picture({ ...narrowed, "12": node("PreviewImage", { images: ["13", 0] }) })
      ]
      for (const [wanted, left] of [
        [unconnected, lacking("12", "PreviewImage", "images")],
        [tooNarrow, lacking("13", "ImageScale", "width")],
        // The node that only holds the value.
        [tooNarrow, lacking("50", "PrimitiveInt", "value")]
      ] as const) {
        const without = { ...took(wanted, "12", "13", "50"), ...left }
        const before = worked(10, seeded(wanted), without)
        const after = [
          worked(30, wanted, without),
          worked(30, picture()),
          run(30, wanted, { ...begun, ...left }),
          run(30, picture(), begun)
        ]
        const offeredTo = (more: More) => Array.map(after, (other) => offers(run(20, wanted, more), before, other))
        assert.deepStrictEqual(offeredTo({ ...failed("3"), ...left }), [
          [["again", id(30)]],
          [["again", id(30)]],
          [],
          []
        ])
        // ComfyUI said nothing of it to one that it didn't let in. But it would leave out the same again.
        const isNew = [["again", undefined]]
        assert.deepStrictEqual(offeredTo({ ...turnedAway, cached: [] }), [[], isNew, [], isNew])
      }
    })
  )

  it.effect("give what a patch mends", () =>
    Effect.sync(() => {
      const scaled = (inputs: Workflow[string]["inputs"], seed = 2) =>
        picture({
          "12": node("PreviewImage", { images: ["13", 0] }),
          "13": node("ImageScale", { image: ["8", 0], ...inputs }),
          ...changed("3", { seed })
        })
      const own = run(20, scaled({}), lacking("13", "ImageScale", "width"))
      const others = [worked(10, scaled({ width: 512 }, 1)), run(30, picture(), begun)]
      assert.deepStrictEqual(offersOf(troubleOf(own, others, true)), [["13 width something else to 512", undefined]])
    })
  )

  it.effect("gave it too when all that is known is that the prompt succeeded", () =>
    Effect.sync(() => {
      const found: More = { nodes: {}, cached: [] }
      assert.deepStrictEqual(
        [
          doneFor(picture(), run(30, picture(), found)),
          doneFor(picture(), run(30, picture(), { ...found, ...lacking("9", "SaveImage", "images") })),
          doneFor(picture(shown("12")), run(30, picture(), found))
        ],
        [[id(30)], [undefined], [undefined]]
      )
    })
  )

  it.effect("go by all that they end in when none of it seems to be what they ran for", () =>
    Effect.sync(() => {
      const viewed = (seed: number, more: Workflow = {}) => ({
        ...Record.filter(sent(seed), (_, at) => at !== "9"),
        ...more
      })
      // An older version asked for only the other picture, and its record doesn't say so.
      const before = worked(5, sent(1), took(sent(), "12"))
      const own = (more?: Workflow) => run(20, viewed(2, more), { ...turnedAway, cached: [] })
      const open = (seed: number, more?: Workflow) => run(30, viewed(seed, more), { ...begun, cached: [] })
      assert.deepStrictEqual(
        [
          offers(own(), before),
          offers(own(), before, open(2)),
          offers(own(), before, open(3)),
          offers(own(), before, worked(30, viewed(2)))
        ],
        [[["again", undefined]], [], [["again", undefined]], [["again", id(30)]]]
      )
      // Of two that nobody knows, either can be what they ran for.
      assert.deepStrictEqual([offers(own(loose), open(2)), offers(own(), open(2, loose))], [[], []])
    })
  )

  it.effect("are not known without their workflows, or when their texts were hidden with other keys", () =>
    Effect.sync(() => {
      const own = run(20, { seed: 2 }, lost)
      assert.deepStrictEqual(fixesOf(own, run(10, { seed: 2 })), ["again"])
      assert.deepStrictEqual(fixesOf(own, run(10, { seed: 2 }, { key: "another" })), [])
      assert.deepStrictEqual(fixesOf({ ...own, workflow: undefined }, run(10, { seed: 2 })), [])
    })
  )

  it.effect("can be the same when their texts were hidden with other keys, so that nothing is made twice", () =>
    Effect.sync(() => {
      const own = run(20, noted(2, "aaaa"), turnedAway)
      const another: More = { key: "another" }
      const open = (seed: number, more: More = {}) => fixesOf(own, run(10, noted(seed, "bbbb"), { ...begun, ...more }))
      assert.deepStrictEqual([open(2), open(2, another), open(3, another)], [["again"], [], ["again"]])
      // One that worked since may have been that other try.
      assert.deepStrictEqual(
        Array.map([2, 3], (seed) => fixesOf(own, worked(30, noted(seed, "bbbb"), another))),
        [[], ["again"]]
      )
      // What a run was to make isn't known without its workflow, and any could be the same.
      assert.deepStrictEqual(open(2, { workflow: undefined }), ["again"])
    })
  )
})

const promptId = "0a0b0c0d-0000-4000-8000-000000000001"

/** It queued the prompt, and lost contact. */
const sender = (second: number, of: Workflow = picture(), more: More = {}) =>
  run(second, of, { ...lost, promptId, ...more })

/** It found the prompt finished, and was not told what it was. */
const found = (second: number, more: More = {}) =>
  run(second, picture(), { promptId, workflow: undefined, nodes: {}, cached: [], ...more })

/** Whether one that found the prompt at this second made what was asked for. It was queued at 10 and at 30 seconds. */
const isDoneBy = (at: number, first: Workflow, second: Workflow): boolean =>
  Array.some(
    offers(notLetIn(), sender(10, first, interrupted), sender(30, second, interrupted), found(at)),
    ([, done]) => done === id(at)
  )

layer(Layer.empty)("a run of a prompt that others followed too", (it) => {
  it.effect("made what the one that queued it was to make", () =>
    Effect.sync(() => {
      const small = { seed: 2, upscale: false }
      const wide = run(20, { ...small, ...large }, outOfMemory("3"))
      for (const more of [
        {},
        // It came for the last node, or its own texts would be hidden with another key.
        timed({ "9": 100 }),
        { key: "another" }
      ]) {
        assert.deepStrictEqual(offers(notLetIn(), sender(25), found(30, more)), [["again", id(30)]])
        assert.deepStrictEqual(offers(wide, run(10, { ...small, seed: 1 }), sender(25), found(30, more)), [
          [toUsualSize, id(30)]
        ])
      }
      // Another prompt says nothing of this one, and nothing is known of one that no run queued.
      const other = found(30, { promptId: "0a0b0c0d-0000-4000-8000-000000000002" })
      assert.deepStrictEqual(offers(notLetIn(), sender(25), other), [])
      assert.deepStrictEqual(offers(notLetIn(), sender(25, picture(), { promptId: undefined }), found(30)), [])
      assert.deepStrictEqual(offers(notLetIn(), found(30)), [["again", undefined]])
    })
  )

  it.effect("saw only a part of what it made when it came late", () =>
    Effect.sync(() => {
      const both = picture({
        "30": node("LoadImage", { image: "~aaaaaaaaaaaa" }),
        "31": node("PreviewImage", { images: ["30", 0] })
      })
      const late = found(30, timed({ "30": 100, "31": 100 }))
      assert.deepStrictEqual(offers(notLetIn(both), sender(25, both), late), [])
    })
  )

  it.effect("gave no more than the one that queued it asked for, or than ComfyUI took of it", () =>
    Effect.sync(() => {
      const both = picture(shown("12"))
      const asked = [sender(25, both, { outputs: ["9"] }), found(30)]
      assert.deepStrictEqual(offers(notLetIn(both), ...asked), [["again", undefined]])
      assert.deepStrictEqual(offers(notLetIn(), ...asked), [["again", id(30)]])
      const unconnected = picture({ "12": node("PreviewImage", {}) })
      const taken = [sender(25, unconnected, lacking("12", "PreviewImage", "images")), found(30)]
      assert.deepStrictEqual(offers(notLetIn(unconnected), ...taken), [])
      assert.deepStrictEqual(offers(notLetIn(), ...taken), [["again", id(30)]])
      // What it was asked for may not be known, when the ids were hidden with another key. It can be all of it then.
      const unread = found(30, { ...begun, outputs: ["~bbbbbbbbbbbb"] })
      assert.deepStrictEqual(offers(notLetIn(), sender(25, picture(), interrupted), unread), [])
    })
  )

  it.effect("goes by the last one before it, or else by the first one after it", () =>
    Effect.sync(() => {
      const [same, another] = [picture(), seeded(picture(), 3)]
      assert.deepStrictEqual(
        Array.map([5, 25, 40], (at) => [isDoneBy(at, same, another), isDoneBy(at, another, same)]),
        [
          [true, false],
          [true, false],
          [false, true]
        ]
      )
      // One that was told what it is goes by that. The texts of the others can be hidden with another key.
      const wide = { seed: 2, ...large }
      const own = run(20, wide, { ...outOfMemory("3"), promptId, key: "another" })
      assert.deepStrictEqual(offers(own, run(10, {}, { key: "another" }), run(15, wide, { ...lost, promptId })), [
        [toUsualSize, undefined]
      ])
    })
  )

  it.effect("is settled by an end from after it had last heard of it, or had given up", () =>
    Effect.sync(() => {
      const until = (ended: number) => run(5, picture(), { ...interrupted, promptId, ended })
      const unanswered = sender(10, picture(), { queued: undefined, running: undefined, lastEvent: undefined })
      // It gave up at 14 seconds, and can have sent the prompt again until then.
      assert.deepStrictEqual(
        Array.map([8_000, 9_000, 10_000], (ended) => offers(notLetIn(), { ...unanswered, ended: 4_000 }, until(ended))),
        [[], [], [["again", undefined]]]
      )
      // Of one that broke off without a word nobody knows until when.
      assert.deepStrictEqual(offers(notLetIn(), { ...unanswered, ...begun }, until(10_000)), [])
    })
  )
})
