/** What several runs of one prompt tell: the one that queued it, and those that found it. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option } from "effect"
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
  took,
  type Workflow,
  workflow
} from "./pictures.ts"
import { fixTold, troubleOf } from "./telling.ts"
import {
  begun,
  broken,
  interrupted,
  lacking,
  lost,
  notLetIn,
  offers,
  picture,
  saving,
  seeded,
  stopped,
  turnedAway
} from "./tries.ts"

const promptId = "0a0b0c0d-0000-4000-8000-000000000001"

/** It queued the prompt, as number 4, and lost contact. */
const sender = (second: number, of: Workflow = picture(), more: More = {}) =>
  run(second, of, { ...lost, promptId, queueNumber: 4, ...more })

/** It may have sent the prompt, but got no answer. */
const unanswered = (second: number, of: Workflow = picture(), more: More = {}) =>
  run(second, of, { ...turnedAway, promptId, cached: [], ...more })

/** It found the prompt finished, and nobody told it what it was. */
const found = (second: number, more: More = {}) =>
  run(second, picture(), { promptId, workflow: undefined, queued: undefined, nodes: {}, cached: [], ...more })

/** It found the prompt in the queue, as number 4. */
const inQueue = (second: number, more: More = {}) =>
  found(second, { queued: 200, queueNumber: 4, found: true, ...more })

/** It asked for a prompt that ComfyUI doesn't have any more. */
const looked = (second: number, more: More = {}) =>
  found(second, { ...broken("PromptNotFound"), running: undefined, ...more })

const worked: More = { outcome: { _tag: "Succeeded", files: 1 } }
const large = { width: 1536, height: 1024 }
const both = picture(saving("12"))
const other = seeded(picture(), 3)

// The size that worked, one that was too large, and what is offered for that.
const [small, wide] = [plainWith({}, { seed: 1 }), plainWith({}, { seed: 2, ...large })]
const smaller = [["5 width 1536 to 1152, height 1024 to 768", undefined]]

/** It ran on a ComfyUI from before 0.48, which doesn't say when it was started. */
const older: More = { server: { ...server, bootId: undefined } }

/** The same at another address. */
const elsewhere: More = { server: { ...server, bootId: undefined, url: "http://10.0.0.9:8188" } }

/** Another ComfyUI at that address, and both say when they were started. */
const startedElsewhere: More = { server: { ...server, bootId: "boot-2", url: "http://10.0.0.9:8188" } }

/** ComfyUI was started again. */
const restarted: More = { server: { ...server, bootId: "boot-2" } }

/** One of the ComfyUIs behind a host, which all have its address. */
const behindHost = (backend: string): More => ({ server: { ...server, bootId: undefined, backend } })

/** It left it to the host which of them to ask, so it doesn't know what that one is. */
const byHost: More = { server: { url: server.url, answered: true } }

/** The same ComfyUI by another address. */
const around: More = { server: { ...server, url: "http://10.0.0.9:8188" } }

/** Nobody told the recorder the address. */
const nameless = (bootId?: string): More => ({ server: { devices: server.devices, bootId } })

/** A call of a template that got no answer. It draws its seeds anew, and tells them only once ComfyUI has queued it. */
const redrawn = (second: number, more: More = {}) => unanswered(second, picture(), { workflow: undefined, ...more })

/** The run that queued a prompt, and one that was there with it from the beginning. */
const followed = (second: number, more: More) => [
  sender(second, workflow({ seed: second }), { ...more, ...worked, promptId: `${promptId}-${second}` }),
  inQueue(second + 1, { ...more, ...worked, promptId: `${promptId}-${second}`, began: 40 })
]

const isSlow = (own: RunRecord.RunRecord, ...others: ReadonlyArray<RunRecord.RunRecord>) =>
  Option.isSome(RunHistory.slow(RunHistory.make([...others, own]), own.id))

const isNew = [["again", undefined]]
const isDone = [["again", id(30)]]

/** What is offered to one that was to make this, and that ComfyUI didn't let in. */
const offersFor = (wanted: Workflow, ...runs: ReadonlyArray<RunRecord.RunRecord>) => offers(notLetIn(wanted), ...runs)

/** The same for the usual picture, and for that with another seed. */
const offersForEach = (...runs: ReadonlyArray<RunRecord.RunRecord>) =>
  Array.map([picture(), other], (wanted) => offersFor(wanted, ...runs))

/** It saw that the prompt was interrupted. */
const sawEnd = (second: number, more: More = {}) => run(second, picture(), { ...interrupted, promptId, ...more })

/** The runs that something went wrong with, those for the same reason together. */
const troubled = (...runs: ReadonlyArray<RunRecord.RunRecord>) =>
  Array.map(RunHistory.troubles(RunHistory.make(runs)), (same) =>
    Array.map(same, ({ run: its, what: { _tag } }) => [its, _tag])
  )

layer(Layer.empty)("a run that found its prompt", (it) => {
  it.effect("made what the one that queued it was to make", () =>
    Effect.sync(() => {
      const plain = { seed: 2, upscale: false }
      const tooLarge = run(20, { ...plain, ...large }, outOfMemory("3"))
      for (const more of [
        {},
        { queued: 200, queueNumber: 4, found: true },
        // It came for the last node, or its own texts would be hidden with another key.
        timed({ "9": 100 }),
        { key: "another" }
      ]) {
        assert.deepStrictEqual(offers(notLetIn(), sender(25), found(30, more)), [["again", id(30)]])
        assert.deepStrictEqual(offers(tooLarge, run(10, { ...plain, seed: 1 }), sender(25), found(30, more)), [
          ["5 width 1536 to 1152, height 1024 to 768", id(30)]
        ])
      }
      // Another prompt says nothing of this one, and nothing is known of one that no run queued.
      const another = found(30, { promptId: "0a0b0c0d-0000-4000-8000-000000000002" })
      assert.deepStrictEqual(offers(notLetIn(), sender(25), another), [])
      assert.deepStrictEqual(offers(notLetIn(), sender(25, picture(), { promptId: undefined }), found(30)), [])
      assert.deepStrictEqual(offers(notLetIn(), found(30)), [["again", undefined]])
    })
  )

  it.effect("is for nothing that is known when it was told something else than the one that queued it", () =>
    Effect.sync(() => {
      for (const come of [found, inQueue]) {
        // A program that tries again can have drawn another seed by then. Either picture may be there already.
        assert.deepStrictEqual(offersForEach(sender(25), come(30, { workflow: other })), [[], []])
        // It can also ask for only one of the outputs, or for more of them.
        const fewer = [sender(25, both), come(30, { workflow: both, outputs: ["9"] })]
        const more = [sender(25, both, { outputs: ["9"] }), come(30, { workflow: both })]
        for (const runs of [fewer, more]) {
          assert.deepStrictEqual([offersFor(both, ...runs), offersFor(picture(), ...runs)], [[], []])
        }
        // What went wrong isn't put down to its own settings, and neither its own try nor the first is offered.
        const own = come(30, { ...outOfMemory("3"), workflow: wide })
        const { fixes, why } = troubleOf(own, [run(5, small), sender(25)])
        assert.deepStrictEqual([why, fixes], [{ _tag: "Unknown" }, []])
      }
      // The first can hear late that ComfyUI has it, when another has found it already.
      const late = sender(10, picture(), { queued: 8_000 })
      assert.deepStrictEqual(offersForEach(late, found(12, { workflow: other })), [[], []])
    })
  )

  it.effect("goes by what others were told when nobody told it, and all of them were told the same", () =>
    Effect.sync(() => {
      const [went, untold] = [outOfMemory("3"), { workflow: undefined }]
      const [own, before] = [found(30, { ...went, workflow: wide }), run(5, small)]
      for (const come of [found, inQueue]) {
        // Whoever only has the id may have found it before.
        assert.deepStrictEqual(offersFor(picture(), come(25), found(30, { workflow: picture() })), [["again", id(25)]])
        assert.deepStrictEqual(offers(own, before, come(25, { ...went, ...untold })), smaller)
      }
      // One that was told something else may be right as well.
      const each = [found(25), found(28, { workflow: picture() }), found(30, { workflow: other })]
      assert.deepStrictEqual(offersForEach(...each), [[], []])
      // So may one that can have queued it, and wasn't told what it was.
      for (const first of [sender(25, picture(), { ...went, ...untold }), redrawn(25)]) {
        assert.deepStrictEqual(offers(own, before, first), [])
      }
    })
  )

  it.effect("made all of it, though it came late and saw only a part", () =>
    Effect.sync(() => {
      const beside = {
        "30": node("LoadImage", { image: "~aaaaaaaaaaaa" }),
        "31": node("PreviewImage", { images: ["30", 0] })
      }
      const rest = timed({ "30": 100, "31": 100 })
      assert.deepStrictEqual(offers(notLetIn(picture(beside)), sender(25, picture(beside)), found(30, rest)), [
        ["again", id(30)]
      ])
      // So the node that it didn't see is not one to spare.
      const { "9": saved, ...sent } = picture({ "12": node("ImageToPhone", { images: ["8", 0] }), ...beside })
      assert.isDefined(saved)
      const [first, late] = [seeded(sent), inQueue(8, { workflow: seeded(sent), ...rest })]
      assert.deepStrictEqual(offers(notLetIn(sent), sender(5, first), late), [["again", undefined]])
      // Neither is it one when that run saw all, but no record says that the prompt was for all.
      assert.deepStrictEqual(offers(notLetIn(sent), { ...late, began: 40 }), [["again", undefined]])
    })
  )

  it.effect("made no more than the one that queued it asked for, or than ComfyUI took of it", () =>
    Effect.sync(() => {
      const unconnected = picture({ "12": node("SaveImage", {}) })
      const taken = sender(25, unconnected, lacking("12", "SaveImage", "images"))
      // The same may have been sent again, without an answer that says what ComfyUI took.
      for (const others of [[], [unanswered(28, unconnected)]]) {
        assert.deepStrictEqual(offersFor(unconnected, taken, ...others, found(30)), [])
        assert.deepStrictEqual(offersFor(picture(), taken, ...others, found(30)), [["again", id(30)]])
      }
      // ComfyUI takes no more of it when someone else sends it again.
      const lacked = { ...lacking("12", "SaveImage", "images"), ...interrupted }
      assert.deepStrictEqual(offersFor(unconnected, sender(5, unconnected, lacked), found(30)), [])
      // It can by then, when what was wrong with it is not in the workflow.
      const missing = notLetIn(unconnected, { outputs: ["12"] })
      assert.deepStrictEqual(offers(missing, sender(5, unconnected, lacked), found(30)), [])
    })
  )

  it.effect("may have found more than it asked for when no record tells who queued the prompt", () =>
    Effect.sync(() => {
      const one = { workflow: both, outputs: ["9"] }
      // Neither does a call that got no answer.
      for (const calls of [[], [unanswered(25, both, one)]]) {
        assert.deepStrictEqual(
          Array.map([inQueue(30, { ...one, ...begun }), found(30, one)], (each) => [
            offersFor(both, ...calls, each),
            offersFor(picture(), ...calls, each)
          ]),
          [
            [[], []],
            [[], [["again", id(30)]]]
          ]
        )
      }
    })
  )

  it.effect("can have made any of what was asked for under its id", () =>
    Effect.sync(() => {
      // Someone else may have sent the one that finished. Whose picture it is, nobody can say.
      const others = [sender(10, picture(), interrupted), sender(30, other, interrupted)]
      for (const at of [5, 25, 40]) {
        assert.deepStrictEqual(offersForEach(...others, found(at)), [[], []])
        assert.deepStrictEqual(offersFor(seeded(picture(), 4), ...others, found(at)), [["again", undefined]])
      }
    })
  )

  it.effect("isn't held to be black for what may have been another prompt", () =>
    Effect.sync(() => {
      const history = RunHistory.make([sender(5, picture(), worked), redrawn(8, restarted), found(15, restarted)], {
        isBlack: (each) => each.id === id(5)
      })
      const { fixes, why } = Option.getOrThrow(RunHistory.trouble(history, id(5)))
      assert.deepStrictEqual([why, fixes], [{ _tag: "Unknown" }, []])
    })
  )

  it.effect("says nothing of what it made when the one that queued it wasn't told, but may have made the same", () =>
    Effect.sync(() => {
      const untold = sender(10, picture(), { workflow: undefined })
      const known = inQueue(15, { ...lost, workflow: picture() })
      assert.deepStrictEqual(offersForEach(untold, known), [[], [["again", undefined]]])
      assert.deepStrictEqual(offersForEach(untold, known, found(30)), [[], [["again", undefined]]])
      // It can have been for more outputs than that one asked for.
      const one = inQueue(15, { ...lost, workflow: both, outputs: ["9"] })
      assert.deepStrictEqual(offersFor(both, untold, one), [])
      // What is wrong with the workflow can't be said either, and there is nothing to do again.
      const went = found(30, { ...outOfMemory("3"), workflow: undefined })
      const { fixes, what, why } = troubleOf(went, [run(5, { seed: 2, upscale: false }), untold])
      assert.deepStrictEqual(
        [what, why, fixes],
        [{ _tag: "OutOfMemory", node: "3", classType: "KSampler" }, { _tag: "Unknown" }, []]
      )
      const full = failed("9", "SaveImage", { exceptionType: "OSError", message: "[Errno 28] No space left on device" })
      assert.deepStrictEqual(offers(found(30, full), untold), [])
    })
  )
})

layer(Layer.empty)("a prompt that was sent again under its id", (it) => {
  it.effect("isn't told from the one before by its number, its time or its address", () =>
    Effect.sync(() => {
      const [first, second] = [sender(5, picture(), { queueNumber: 4 }), sender(10, other, { queueNumber: 6 })]
      for (const more of [{ queueNumber: 6 }, { queueNumber: 4 }, older, elsewhere, startedElsewhere, around]) {
        assert.deepStrictEqual(offersForEach(first, second, inQueue(30, more)), [[], []])
        assert.deepStrictEqual(offersForEach(first, unanswered(15, other), inQueue(30, more)), [[], []])
      }
    })
  )

  it.effect("is the same picture when both were for that", () =>
    Effect.sync(() => {
      for (const second of [sender(15), unanswered(15)]) {
        assert.deepStrictEqual(offersForEach(sender(10), second, found(30)), [isDone, isNew])
      }
      // It isn't known which of them ended so. ComfyUI may have made the first before it was started again.
      const went = { ...failed("3"), ...older }
      const tries = [sender(10, picture(), older), sender(15, picture(), went)]
      assert.deepStrictEqual(offersFor(picture(), ...tries, found(30, went)), [])
      const turned = [sender(10, both, { outputs: ["9", "12"] }), unanswered(15, both, { outputs: ["12", "9"] })]
      assert.deepStrictEqual(offersFor(both, ...turned, found(30)), isDone)
      // What ComfyUI left out of the first, it can have taken when it was sent again.
      const [unconnected, lacked] = [picture({ "12": node("SaveImage", {}) }), lacking("12", "SaveImage", "images")]
      const again = [sender(10, unconnected, { ...lacked, ...interrupted }), found(30)]
      assert.deepStrictEqual(offers(notLetIn(unconnected, { outputs: ["12"] }), ...again), [])
    })
  )

  it.effect("isn't known to be at one ComfyUI of a host when a run left it to the host which to ask", () =>
    Effect.sync(() => {
      const [one, two] = [behindHost("gpu-1"), behindHost("gpu-2")]
      const went = (more: More) => found(30, { ...failed("3"), ...more, workflow: picture() })
      // Each of them can have one with this id. So the first may still go on when that one failed.
      for (const [there, asked] of [
        [one, byHost],
        [byHost, one],
        [one, two]
      ] as const) {
        assert.deepStrictEqual(offersFor(picture(), sender(10, picture(), there), went(asked)), [])
      }
      // The host finds a prompt by its id, so two that asked it the same way found the same one.
      assert.deepStrictEqual(offersFor(picture(), sender(10, picture(), byHost), went(byHost)), isNew)
      // What one of them left out, the other can have made.
      const first = sender(5, both, { ...worked, ...byHost, outputs: ["9"], ...timed({ "3": 1, "9": 1 }) })
      const others = [looked(20, { ...one, workflow: both }), found(40, { ...two, workflow: both })]
      assert.deepStrictEqual(offersFor(both, first, ...others), [])
    })
  )

  it.effect("may have been either of two also once both are over", () =>
    Effect.sync(() => {
      const last = sender(40, seeded(picture(), 4), interrupted)
      assert.deepStrictEqual(offersForEach(sender(10), unanswered(15, other), found(30), last), [[], []])
    })
  )

  it.effect("isn't named as the one that made it when a call may have sent something else", () =>
    Effect.sync(() => {
      const runs = [sender(10, both, { outputs: ["9"] }), unanswered(15, both, { workflow: undefined }), found(30)]
      assert.deepStrictEqual(troubled(...runs), [])
      assert.deepStrictEqual([offersFor(picture(), ...runs), offersFor(both, ...runs)], [[], []])
      // It says which run that may be.
      const during = [sender(5), redrawn(8), found(15)]
      const { fixes, open } = troubleOf(notLetIn(), during)
      assert.deepStrictEqual([open, fixes], [id(15), []])
    })
  )

  it.effect("isn't known when a call can have sent it that nobody knows, whatever the one that found it was told", () =>
    Effect.sync(() => {
      const told = found(30, { workflow: picture() })
      for (const each of [told, inQueue(30, { workflow: picture() })]) {
        assert.deepStrictEqual(offersForEach(redrawn(10), each), [[], isNew])
      }
      assert.deepStrictEqual(offersForEach(sender(10, picture(), { workflow: undefined }), unanswered(15), told), [
        [],
        isNew
      ])
      // The first may be gone, since ComfyUI doesn't say whether it was started again.
      const since = [sender(10, picture(), older), redrawn(15, older), found(30, { ...older, workflow: other })]
      assert.deepStrictEqual(offersForEach(...since), [[], []])
    })
  )

  it.effect("may be going on, though the one before it is over", () =>
    Effect.sync(() => {
      const first = sender(5, both, { ...interrupted, outputs: ["9"] })
      // It says when it is for some of the outputs only.
      for (const more of [{}, { workflow: undefined }]) {
        assert.deepStrictEqual(offersFor(both, first, sender(10, both, more)), [])
      }
      assert.deepStrictEqual(offersFor(both, first), isNew)
    })
  )

  it.effect("is settled by the end of one that was asked for since it had last heard of it, or had given up", () =>
    Effect.sync(() => {
      const early = sender(10, picture(), { queued: undefined, running: undefined, lastEvent: undefined, ended: 4_000 })
      // It gave up at 14 seconds, and can have sent the prompt again until then.
      assert.deepStrictEqual(
        Array.map([12, 14, 15], (second) => offers(notLetIn(), early, sawEnd(second))),
        [[], [], isNew]
      )
      // One from before can hear late how its own ended.
      assert.deepStrictEqual(offers(notLetIn(), sawEnd(5, { ended: 10_000 }), early), [])
      // So can one that had found a prompt while that call was still open.
      assert.deepStrictEqual(offers(notLetIn(), early, inQueue(12, { ...interrupted, ended: 10_000 })), [])
      // Of one that broke off without a word nobody knows until when.
      assert.deepStrictEqual(offers(notLetIn(), { ...early, ...begun }, sawEnd(15)), [])
    })
  )

  it.effect("says nothing of what ComfyUI made before it was started again, or may have been", () =>
    Effect.sync(() => {
      const after = (...runs: ReadonlyArray<RunRecord.RunRecord>) =>
        Array.map([{}, restarted, older], (more) =>
          offersFor(picture(), ...runs, sender(25, picture(), { ...interrupted, ...more }))
        )
      assert.deepStrictEqual(after(sender(10)), [isNew, [], []])
      // Neither is it known of a call that got no answer, also when others got one before and after it.
      const [here, there] = [unanswered(15, picture(), older), unanswered(15, picture(), elsewhere)]
      assert.deepStrictEqual(after(here), [[], [], []])
      assert.deepStrictEqual(after(sender(10), here), [[], [], []])
      assert.deepStrictEqual(after(sender(10), there), [[], [], []])
      // Without an address, those can have been of another ComfyUI.
      const nobody = unanswered(15, picture(), nameless())
      const known = [
        run(10, other, nameless("boot-1")),
        nobody,
        sender(18, other, { ...worked, ...nameless("boot-1") })
      ]
      assert.deepStrictEqual(offersFor(picture(), ...known), [])
    })
  )

  it.effect("says nothing of the others that can have sent the prompt which was seen to end", () =>
    Effect.sync(() => {
      const over = found(30, { ...interrupted, ...older })
      const [first, second] = [sender(10, picture(), older), unanswered(15, picture(), older)]
      assert.deepStrictEqual(offersFor(picture(), first, over), isNew)
      // ComfyUI can have made the first, been started again, and got the second.
      assert.deepStrictEqual(offersFor(picture(), first, second, over), [])
      assert.deepStrictEqual(offersFor(picture(), first, second, found(18, { ...lost, ...older }), over), [])
    })
  )

  it.effect("goes by its own values when ComfyUI refused it first", () =>
    Effect.sync(() => {
      const problem = { code: "value_bigger_than_max", node: "3", classType: "KSampler", input: "cfg" }
      const refusal: More = { outcome: { _tag: "Refused", error: "TemplateInvalid", problems: [problem] } }
      const own = found(10, { ...refusal, running: undefined })
      const { fixes, what, why } = troubleOf(own, [run(5, {}), run(20, {}, { promptId })])
      assert.deepStrictEqual(
        [what, why, fixes],
        [
          { _tag: "Refused", error: "TemplateInvalid", problems: [{ ...problem, value: undefined }] },
          { _tag: "Unknown" },
          []
        ]
      )
      // Each call that it refuses is one.
      assert.deepStrictEqual(troubled(own, found(15, { ...refusal, running: undefined })), [
        [
          [id(15), "Refused"],
          [id(10), "Refused"]
        ]
      ])
    })
  )
})

layer(Layer.empty)("several runs of one prompt", (it) => {
  it.effect("are one that went wrong, told of the one that queued it, or else of the first that saw it", () =>
    Effect.sync(() => {
      const went = failed("3")
      const between = run(15, {}, went)
      assert.deepStrictEqual(troubled(sender(10, picture(), went), between, found(20, went), found(30, went)), [
        [
          [id(15), "Failed"],
          [id(10), "Failed"]
        ]
      ])
      assert.deepStrictEqual(troubled(sender(10), found(20, went), found(30, went)), [[[id(20), "Failed"]]])
      // Nobody saw it end. Who stopped the first run knows that something went wrong with the others only.
      assert.deepStrictEqual(troubled(sender(10), inQueue(20, lost)), [[[id(10), "Lost"]]])
      assert.deepStrictEqual(troubled(sender(10, picture(), stopped), inQueue(20, lost), inQueue(30, lost)), [
        [[id(30), "Lost"]]
      ])
    })
  )

  it.effect("are told by the one that saw the prompt end, unless that was at another address", () =>
    Effect.sync(() => {
      const isLost = [[[id(10), "Lost"]]]
      for (const more of [{}, restarted, around]) {
        assert.deepStrictEqual(troubled(sender(10), found(30, more)), [])
        // The first is over too when the prompt was sent again.
        assert.deepStrictEqual(troubled(sender(10), sender(30, picture(), { ...worked, ...more })), [])
      }
      assert.deepStrictEqual(troubled(sender(10), found(30, startedElsewhere)), isLost)
      assert.deepStrictEqual(troubled(sender(10, picture(), older), found(30, elsewhere)), isLost)
      // One that left it to a host which of its ComfyUIs to ask doesn't know where it was.
      for (const more of [byHost, behindHost("gpu-2")]) {
        assert.deepStrictEqual(troubled(sender(10, picture(), behindHost("gpu-1")), found(30, more)), isLost)
      }
      assert.deepStrictEqual(troubled(sender(10, picture(), byHost), found(30, byHost)), [])
      // Whoever asks each of them for the prompt finds it at one only.
      assert.deepStrictEqual(troubled(looked(10), found(30, startedElsewhere)), [])
    })
  )

  it.effect("came out black together, but not the one that was sent again", () =>
    Effect.sync(() => {
      const first = run(10, picture(), { promptId })
      const [late, second] = [found(15), run(20, picture(), { promptId })]
      for (const seen of [first, late]) {
        const history = RunHistory.make([first, late, second], { isBlack: (each) => each === seen })
        assert.deepStrictEqual(
          Array.map([first, late, second], (each) => Option.isSome(RunHistory.trouble(history, each.id))),
          [true, true, false]
        )
        assert.deepStrictEqual(
          Array.map(RunHistory.troubles(history), (same) => Array.map(same, (each) => each.run)),
          [[id(10)]]
        )
      }
      // One heard that it had failed, after it had saved a black picture. It worked once someone sent it again.
      const [broke, well] = [found(15, failed("9", "SaveImage")), found(20, worked)]
      const history = RunHistory.make([broke, well], { isBlack: (each) => each === broke })
      assert.isTrue(Option.isNone(RunHistory.trouble(history, well.id)))
    })
  )

  it.effect("aren't held against each other", () =>
    Effect.sync(() => {
      const quick = [run(40, { seed: 40, steps: 10 }, { promptId }), found(50)]
      const others = Array.map([10, 20, 30], (second) => run(second, { seed: second }))
      assert.deepStrictEqual(
        Array.map([2, 3], (count) => {
          const history = RunHistory.make([...Array.take(others, count), ...quick])
          return Array.map(RunHistory.unusual(history, id(50)), ({ among }) => among)
        }),
        // It takes three others to say what is usual.
        [[], [3]]
      )
    })
  )

  it.effect("are named by the one that queued the prompt, when it saw what became of it", () =>
    Effect.sync(() => {
      const strong = run(40, { cfg: 30, seed: 2, upscale: false })
      const why = (...runs: ReadonlyArray<RunRecord.RunRecord>) => {
        const { fixes, why: because } = troubleOf(strong, runs, true)
        return [
          RunHistory.Why.guards.Setting(because) ? because.like : undefined,
          Array.map(fixes, (fix) => [
            fixTold(fix),
            RunHistory.Fix.guards.Change(fix) ? fix.because : undefined,
            fix.done
          ])
        ]
      }
      const saw = timed({ "9": 100 })
      assert.deepStrictEqual(why(sender(10, picture(), { outcome: { _tag: "Succeeded", files: 1 } }), found(20, saw)), [
        id(10),
        [["3 cfg 30 to 6", id(10), id(10)]]
      ])
      assert.deepStrictEqual(why(sender(10), found(20, saw)), [id(20), [["3 cfg 30 to 6", id(20), id(20)]]])
    })
  )

  it.effect("can be tried again only when nothing else may have done that, however late one looks", () =>
    Effect.sync(() => {
      const before = run(5, seeded(picture()))
      const look = found(30, failed("3"))
      const first = sender(10, picture(), failed("3"))
      assert.deepStrictEqual(offers(look, before, first), isNew)
      // Another one is under way, from before it or after it.
      for (const at of [8, 20]) {
        assert.deepStrictEqual(offers(look, before, first, run(at, picture(), begun)), [])
        assert.deepStrictEqual(offers(first, before, run(at, picture(), begun)), [])
      }
      // An earlier one worked, and its record lacks one of two outputs, so it doesn't show whether it made both. Whoever
      // sent the prompt after that wanted it anyway, but who only found it may have come before.
      const [usual, sent] = [run(5, seeded(both)), sender(10, both, failed("3"))]
      const part = run(8, both, { ...timed({ "3": 100, "8": 100, "9": 100 }), cached: ["4", "5", "6", "7"] })
      assert.deepStrictEqual([offers(sent, usual, part), offers(look, usual, sent, part)], [isNew, []])
      // The first lost contact, and was tried again without an answer. Either can be the one that failed, and the other
      // is over too when ComfyUI wasn't started again.
      const untold = { ...look, workflow: picture() }
      assert.deepStrictEqual(offers(untold, before, unanswered(15)), isNew)
      assert.deepStrictEqual(offers(untold, before, sender(10), unanswered(15)), isNew)
      const unsure = [sender(10, picture(), older), unanswered(15, picture(), older)]
      assert.deepStrictEqual(offers({ ...untold, ...older }, before, ...unsure), [])
      // When it was sent to another address the second time, it can be on its way there.
      const twice = [sender(10, picture(), older), unanswered(15, picture(), elsewhere)]
      assert.deepStrictEqual(offers({ ...untold, ...older }, before, ...twice), [])
    })
  )

  it.effect("are not held up by one that looked for the prompt after ComfyUI had forgotten it", () =>
    Effect.sync(() => {
      const own = run(20, picture(), { ...failed("3"), promptId })
      for (const more of [{}, { workflow: picture() }]) {
        assert.deepStrictEqual(offers(own, run(10, seeded(picture())), looked(30, more)), [["again", undefined]])
      }
      // It says so when nobody knows how the prompt ended, however often it looked.
      assert.deepStrictEqual(troubled(own, looked(30), looked(35)), [[[id(20), "Failed"]]])
      assert.deepStrictEqual(troubled(looked(30), looked(35)), [[[id(35), "Dropped"]]])
      const history = RunHistory.make([run(10, picture(), { promptId }), looked(30)])
      assert.isTrue(Option.isNone(RunHistory.trouble(history, id(30))))
    })
  )
})

layer(Layer.empty)("the time that a prompt took", (it) => {
  const usual = Array.map([2, 3, 4], (second) => run(second, { seed: second }, took()))
  const loading = took({ loading: 6000 })
  const slowness = (own: RunRecord.RunRecord, ...others: ReadonlyArray<RunRecord.RunRecord>) =>
    Option.map(RunHistory.slow(RunHistory.make([...usual, ...others, own]), own.id), ({ reasons }) => reasons)

  it.effect("is read from a run that found it only when that was there as ComfyUI began", () =>
    Effect.sync(() => {
      const [its, slow] = [workflow({ seed: 50 }), { ...loading, workflow: workflow({ seed: 50 }) }]
      assert.isTrue(Option.isSome(slowness(sender(50, its, { ...loading, ...worked }))))
      for (const others of [[], [sender(45, its)]]) {
        assert.isTrue(Option.isNone(slowness(inQueue(50, slow), ...others)))
        assert.isTrue(Option.isSome(slowness(inQueue(50, { ...slow, began: 40 }), ...others)))
        // Of what it did, nobody can say how long it takes.
        const untold = inQueue(50, { ...slow, began: 40, workflow: undefined })
        assert.strictEqual(Option.isSome(slowness(untold, ...others)), others.length > 0)
      }
    })
  )

  it.effect("is one, however many runs followed the prompt", () =>
    Effect.sync(() => {
      const slow = run(50, { seed: 50 }, loading)
      const [first, second] = usual
      assert.isDefined(first)
      assert.isDefined(second)
      // It takes three others to say what is usual.
      assert.isFalse(isSlow(slow, first, ...followed(20, took())))
      assert.isTrue(isSlow(slow, first, second, ...followed(20, took())))
      const [sent = slow, seen = slow] = followed(30, loading)
      assert.isFalse(isSlow(seen, first, second, sent))
      assert.isTrue(isSlow(seen, ...usual, sent))
    })
  )

  it.effect("can be that of loading a model, after a run of a prompt that used another one", () =>
    Effect.sync(() => {
      const after = (...others: ReadonlyArray<RunRecord.RunRecord>) =>
        Option.map(slowness(run(50, { seed: 50 }, loading), ...others), (reasons) =>
          Array.map(reasons, (each) => (RunHistory.Reason.guards.Loading(each) ? each.after : undefined))
        )
      const oil = workflow({ seed: 10, model: "oil.safetensors" })
      const before = run(10, oil, loading)
      assert.deepStrictEqual(after(before), Option.some([id(10)]))
      // Nothing ran for one that ComfyUI refused, and when it ran isn't known of one that was found finished.
      const either = [sender(5), unanswered(6, other, { ended: 60_000 })]
      for (const others of [
        [run(20, {}, { ...refused({ code: "invalid_prompt" }), queued: undefined, running: undefined })],
        [found(20, { workflow: workflow() })],
        [...either, found(20)]
      ]) {
        assert.deepStrictEqual(after(before, ...others), Option.some([id(10)]))
      }
      // One that found it in the queue saw it run, though the run that counts can be another.
      const made: More = { outcome: { _tag: "Succeeded", files: 1 }, ended: 9_000 }
      assert.deepStrictEqual(after(sender(15, oil, made), inQueue(20)), Option.some([id(15)]))
      assert.deepStrictEqual(after(sender(15, oil, { running: undefined }), inQueue(20)), Option.some([id(20)]))
    })
  )
})

layer(Layer.empty)("the outputs that a run asked for", (it) => {
  it.effect("are known of a call that got no answer when it was told them", () =>
    Effect.sync(() => {
      const one = unanswered(15, both, { outputs: ["9"] })
      assert.deepStrictEqual([offersFor(both, one), offersFor(picture(), one)], [[["again", undefined]], []])
    })
  )

  it.effect("aren't known when one of them is no id of the workflow", () =>
    Effect.sync(() => {
      const titled: More = { outputs: ["~5f0c1ab2c3d4"] }
      // One of the two is under way, and it may be the one that is meant.
      const open = run(30, both, { ...begun, outputs: ["9"] })
      assert.deepStrictEqual(offers({ ...notLetIn(both), ...titled }, open), [])
      // Neither is it known which of them another run gave, but for what ran.
      const gave = run(30, both, {
        ...timed({ "3": 100, "8": 100, "9": 100 }),
        ...titled,
        cached: ["4", "5", "6", "7"]
      })
      assert.deepStrictEqual([offersFor(both, gave), offersFor(picture(), gave)], [[], [["again", id(30)]]])
      assert.deepStrictEqual(offersFor(both, sender(25, both, titled), found(30)), [])
      // A mark of another key tells no more.
      const unread = found(30, { ...begun, outputs: ["~bbbbbbbbbbbb"] })
      assert.deepStrictEqual(offers(notLetIn(), sender(25, picture(), interrupted), unread), [])
    })
  )

  it.effect("can be a text that is shown and read by others", () =>
    Effect.sync(() => {
      const captioned = picture({
        "40": node("Florence2Run", { image: ["41", 0] }),
        "41": node("LoadImage", { image: "~cccccccccccc" }),
        "42": node("ShowText|pysssss", { text: ["40", 2] }),
        ...changed("6", { text: ["42", 0] })
      })
      const caption: More = { ...timed({ "40": 100, "41": 100, "42": 100 }), cached: [], outputs: ["42"] }
      assert.deepStrictEqual(offersFor(captioned, run(5, captioned, caption)), [["again", undefined]])
      assert.deepStrictEqual(offers({ ...notLetIn(captioned), outputs: ["42"] }, run(5, captioned, caption)), [
        ["again", id(5)]
      ])
      // One that was written into it takes nothing to make.
      const written = { ...captioned, "42": node("ShowText|pysssss", { text: "~cccccccccccc" }) }
      assert.deepStrictEqual(offersFor(written, run(5, written, { ...lost, outputs: ["42"] })), [["again", undefined]])
    })
  )
})
