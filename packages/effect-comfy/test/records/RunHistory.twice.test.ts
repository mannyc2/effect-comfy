/** What `RunHistory` offers when another run did the same already, or may still be doing it. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Predicate, Record } from "effect"
import { isLink } from "../../src/internal/apiGraph.ts"
import { RunHistory, type RunRecord } from "../../src/records/index.ts"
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
import { fixesOf, fixTold, only, troubleOf } from "./telling.ts"
import {
  begun,
  broken,
  dropped,
  interrupted,
  lacking,
  lost,
  notLetIn,
  offers,
  offersOf,
  picture,
  saving,
  seeded,
  stopped,
  turnedAway
} from "./tries.ts"

const large = { width: 1536, height: 1024 }
const toUsualSize = "5 width 1536 to 1152, height 1024 to 768"

/** An upscaler that nothing reads from, as a patch leaves it. */
const loose: Workflow = {
  "10": node("UpscaleModelLoader", { model_name: "4x.pth" }),
  "11": node("ImageUpscaleWithModel", { upscale_model: ["10", 0], image: ["8", 0] })
}

/** The run that something is held back for, and what is offered. One that worked came out black. */
const heldFor = (of: RunRecord.RunRecord, ...tries: ReadonlyArray<RunRecord.RunRecord>) => {
  const { fixes, open } = troubleOf(of, [run(10, {}), ...tries], Predicate.isTagged(of.outcome, "Succeeded"))
  return [open, ...Array.map(fixes, (each) => fixTold(each))]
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
        // ComfyUI said nothing of it. But it had said what it is, or nobody had asked, or its answer leaves open
        // whether it got the prompt.
        const { url, ...told } = { ...server, answered: true }
        const absent: More = { ...unheard, server: { url, answered: false } }
        for (const more of [
          ...Array.map(Record.toEntries(told), ([key, value]) => ({ ...stopped, server: { url, [key]: value } })),
          { ...stopped, server: { url } },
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
      const watched = run(15, { seed: 2 }, { ...stopped, promptId, found: true })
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

  it.effect("is held back for a run that has its name then", () =>
    Effect.sync(() => {
      const usual = { seed: 2 }
      const tooHigh = { code: "value_bigger_than_max", node: "3", classType: "KSampler", input: "cfg" }
      for (const [of, fix] of [
        [own, toUsualSize],
        [run(20, { seed: 2, cfg: 400 }, refused(tooHigh)), "3 cfg 400 to 6"],
        [run(20, { seed: 2, cfg: 30 }), "3 cfg 30 to 6"],
        [run(20, usual, failed("3")), "again"]
      ] as const) {
        assert.deepStrictEqual(heldFor(of), [undefined, fix])
        assert.deepStrictEqual(heldFor(of, run(30, usual, lost), run(40, usual, begun)), [id(40)])
        // Once a run made it, no other matters.
        assert.deepStrictEqual(heldFor(of, run(30, usual), run(40, usual, begun)), [undefined, fix])
      }
      // Something else can still be offered.
      const upscaled = run(20, usual, outOfMemory("11", "ImageUpscaleWithModel"))
      const [again, without] = ["again", "without ImageUpscaleWithModel (UpscaleModelLoader)"]
      assert.deepStrictEqual(heldFor(upscaled), [undefined, again, without])
      assert.deepStrictEqual(heldFor(upscaled, run(30, usual, begun)), [id(30), without])
      assert.deepStrictEqual(heldFor(upscaled, run(30, { ...usual, upscale: false }, begun)), [id(30), again])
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

/** A node draws the seed. */
const drawn = (at: string, from: number) =>
  picture({ [at]: node("DrawSeed", { from, to: 99 }), ...changed("3", { seed: [at, 0] }) })

/** It works on one half of a batch. */
const half = (slot: number) =>
  picture({ "42": node("SplitBatch", { samples: ["5", 0] }), ...changed("3", { seed: 2, latent_image: ["42", slot] }) })

/** It shows the picture in another size too. */
const scaled = (inputs: Workflow[string]["inputs"], seed = 2) =>
  picture({
    "12": node("SaveImage", { images: ["13", 0] }),
    "13": node("ImageScale", { image: ["8", 0], ...inputs }),
    ...changed("3", { seed })
  })

const preview = (at: string, from = "8"): Workflow => ({ [at]: node("PreviewImage", { images: [from, 0] }) })

/** It saves the picture, and then an enlarged one. */
const enlarged = picture({
  "10": node("UpscaleModelLoader", { model_name: "4x.pth" }),
  "11": node("ImageUpscaleWithModel", { upscale_model: ["10", 0], image: ["8", 0] }),
  "12": node("SaveImage", { images: ["11", 0] })
})
const enlargingFailed = outOfMemory("11", "ImageUpscaleWithModel")
const isNew = [["again", undefined]]

/** The picture isn't saved, and these nodes get it. */
const unsaved = (nodes: Workflow): Workflow => Record.filter(picture(nodes), (_, at) => at !== "9")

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
      const both = picture(saving("12"))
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

  it.effect("only show something, which another run saved, or showed in another way", () =>
    Effect.sync(() => {
      const compared: Workflow = { "13": node("Image Comparer (rgthree)", { image_a: ["8", 0], image_b: ["8", 0] }) }
      const [plain, shown] = [picture(), unsaved(preview("12"))]
      assert.deepStrictEqual(
        [
          doneFor(picture(preview("12")), worked(30, plain)),
          doneFor(shown, worked(30, plain)),
          doneFor(shown, worked(30, unsaved(compared))),
          doneFor(shown, worked(30, unsaved(preview("14"))))
        ],
        Array.replicate([id(30)], 4)
      )
      // Whoever only showed it has saved nothing.
      assert.deepStrictEqual(doneFor(plain, worked(30, shown)), [undefined])
      assert.deepStrictEqual(offers(notLetIn(plain), run(30, shown, begun)), [["again", undefined]])
      // Another run may be making the picture without showing something else next to it, or may have made it.
      const both = picture({ ...preview("12", "13"), "13": node("ImageInvert", { image: ["8", 0] }) })
      assert.deepStrictEqual(
        Array.map([run(30, plain, begun), worked(30, plain)], (other) => heldFor(notLetIn(both), other)),
        [[id(30)], [id(30)]]
      )
      assert.deepStrictEqual(doneFor(both, worked(30, both)), [id(30)])
    })
  )

  it.effect("were made by a run that failed or was interrupted later on", () =>
    Effect.sync(() => {
      const ran = timed({ "3": 100, "8": 100, "9": 100, "11": 100 })
      const [broke, cut] = [
        { ...enlargingFailed, ...ran },
        { outcome: { _tag: "Interrupted", node: "11" }, ...ran }
      ] as const
      const wanted = [picture(), enlarged]
      assert.deepStrictEqual(
        Array.map([broke, cut], (more) => Array.map(wanted, (each) => doneFor(each, run(30, enlarged, more)))),
        Array.replicate([[id(30)], [undefined]], 2)
      )
      // It had come to the node that saves the picture, or nobody knows how far it came, or that was there from before.
      for (const more of [
        { ...failed("9", "SaveImage"), ...ran },
        { ...failed("11.0.1", "SaveImage"), ...ran },
        { outcome: { _tag: "Interrupted" }, ...ran },
        { ...broke, ...timed({ "11": 100 }), cached: ["3", "8", "9"] }
      ] as const) {
        assert.deepStrictEqual(doneFor(picture(), run(30, enlarged, more)), [undefined])
      }
      // A picture that came out black before that isn't what anyone wanted.
      const [black, own] = [run(10, enlarged, { ...broke }), notLetIn()]
      const history = RunHistory.make([black, own], { isBlack: (each) => each.id === black.id })
      assert.deepStrictEqual(offersOf(only(RunHistory.trouble(history, own.id))), [["again", undefined]])
    })
  )

  it.effect("may have been made before a run failed in something else, when nobody saw that", () =>
    Effect.sync(() => {
      const promptId = "0a0b0c0d-0000-4000-9000-000000000099"
      const asked = run(10, enlarged, { ...lost, promptId, running: undefined, cached: [] })
      const unseen: ReadonlyArray<ReadonlyArray<RunRecord.RunRecord>> = [
        // It lost contact, and another run heard later how the prompt had ended.
        [asked, run(15, enlarged, { ...enlargingFailed, ...unheard, promptId, cached: [] })],
        // That one had come while the last node was running.
        [
          asked,
          run(15, enlarged, {
            ...enlargingFailed,
            ...timed({ "11": 100 }),
            promptId,
            queued: 200,
            found: true,
            cached: []
          })
        ],
        // It lost contact while the sampler ran, and heard itself.
        [run(15, enlarged, { ...enlargingFailed, ...timed({ "3": 100 }) })]
      ]
      for (const others of unseen) {
        assert.deepStrictEqual(offers(notLetIn(), ...others), [])
        // It can't have made what needs the node that failed.
        for (const of of [enlarged, Record.filter(enlarged, (_, at) => at !== "9")]) {
          assert.deepStrictEqual(offers(notLetIn(of), ...others), isNew)
        }
      }
      const seen = run(15, enlarged, { ...enlargingFailed, ...timed({ "3": 100, "8": 100, "11": 100 }) })
      assert.deepStrictEqual(offers(notLetIn(), seen), isNew)
    })
  )

  it.effect("can be the same though one lacks a part, which a node keeps ComfyUI from each time", () =>
    Effect.sync(() => {
      const both = picture(saving("12"))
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
      const both = picture(saving("12"))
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
        "MaskPreview",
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
      const narrowed = { "13": node("ImageScale", { image: ["8", 0], width: ["50", 0] }), ...width }
      const [unconnected, tooNarrow] = [
        picture({ "12": node("SaveImage", {}) }),
        picture({ ...narrowed, "12": node("SaveImage", { images: ["13", 0] }) })
      ]
      for (const [wanted, left] of [
        [unconnected, lacking("12", "SaveImage", "images")],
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
        assert.deepStrictEqual(offeredTo({ ...turnedAway, cached: [] }), [[], isNew, [], isNew])
      }
    })
  )

  it.effect("give what a patch mends", () =>
    Effect.sync(() => {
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
          doneFor(picture(saving("12")), run(30, picture(), found))
        ],
        [[id(30)], [undefined], [undefined]]
      )
    })
  )

  it.effect("gave it too when one lost contact while it ran, and heard later that it had worked", () =>
    Effect.sync(() => {
      const late: More = { ...timed({ "3": 20_000 }), cached: ["4", "5", "6", "7"] }
      assert.deepStrictEqual(doneFor(picture(), run(30, picture(), late)), [id(30)])
      // Nothing that it didn't see can be what ComfyUI runs nothing for.
      const uploading = picture({ "12": node("Uploader", { images: ["8", 0] }) })
      const others = [run(30, uploading, late), run(31, picture())]
      assert.deepStrictEqual(offers(notLetIn(uploading), ...others), [["again", id(30)]])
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
