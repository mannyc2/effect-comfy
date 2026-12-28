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
  dropped,
  interrupted,
  lacking,
  lost,
  notLetIn,
  offers,
  picture,
  seeded,
  shown,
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
const both = picture(shown("12"))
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

/** One of them, when the host says of it when it was started. */
const pinned: More = { server: { ...server, backend: "gpu-1" } }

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

/** What is offered to one that was to make this, and that ComfyUI didn't let in. */
const offersFor = (wanted: Workflow, ...runs: ReadonlyArray<RunRecord.RunRecord>) => offers(notLetIn(wanted), ...runs)

/** The same for the usual picture, and for that with another seed. */
const offersForEach = (...runs: ReadonlyArray<RunRecord.RunRecord>) =>
  Array.map([picture(), other], (wanted) => offersFor(wanted, ...runs))

/** The runs that something went wrong with, those for the same reason together. */
const troubled = (...runs: ReadonlyArray<RunRecord.RunRecord>) =>
  Array.map(RunHistory.troubles(RunHistory.make(runs)), (same) =>
    Array.map(same, ({ run: its, what: { _tag } }) => [its, _tag])
  )

/** An earlier run of the prompt, which saw it end after this many milliseconds. */
const until = (ended: number) => run(5, picture(), { ...interrupted, promptId, ended })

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

  it.effect("made that whatever it was told, since a program that tries again can ask for something else", () =>
    Effect.sync(() => {
      for (const come of [found, inQueue]) {
        // Another seed.
        const drawn = [sender(25), come(30, { workflow: other })]
        assert.deepStrictEqual(offersForEach(...drawn), [[["again", id(30)]], [["again", undefined]]])
        // More outputs, or fewer.
        const fewer = [sender(25, both), come(30, { workflow: both, outputs: ["9"] })]
        assert.deepStrictEqual(offersFor(both, ...fewer), [["again", id(30)]])
        const more = [sender(25, both, { outputs: ["9"] }), come(30, { workflow: both })]
        assert.deepStrictEqual(
          [offersFor(both, ...more), offersFor(picture(), ...more)],
          [[["again", undefined]], [["again", id(30)]]]
        )
      }
      // It is on its way as long as nobody saw it end.
      const going = [sender(25, both), inQueue(30, { ...lost, workflow: both, outputs: ["9"] })]
      assert.deepStrictEqual(offersFor(both, ...going), [])
    })
  )

  it.effect("goes by what the first was told that was told what it is, when no record says it of the one before", () =>
    Effect.sync(() => {
      const [went, untold] = [outOfMemory("3"), { workflow: undefined }]
      const [own, before] = [found(30, { ...went, workflow: wide }), run(5, small)]
      for (const come of [found, inQueue]) {
        // Whoever only has the id may have found it before.
        assert.deepStrictEqual(offersFor(picture(), come(25), found(30, { workflow: picture() })), [["again", id(25)]])
        assert.deepStrictEqual(offers(own, before, come(25, { ...went, ...untold })), smaller)
      }
      // The program that queued it can have kept to itself what it was.
      const first = sender(25, picture(), { ...went, ...untold })
      assert.deepStrictEqual([offers(own, before, first), offers(first, before, own)], [smaller, smaller])
      assert.deepStrictEqual(offers(own, before, redrawn(25)), smaller)
      // One that was told something else after that changes nothing, but that may be what it was for.
      const each = [found(25), found(28, { workflow: picture() }), found(30, { workflow: other })]
      assert.deepStrictEqual(offersForEach(...each), [[["again", id(25)]], []])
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
      const unconnected = picture({ "12": node("PreviewImage", {}) })
      const taken = sender(25, unconnected, lacking("12", "PreviewImage", "images"))
      // The same may have been sent again, without an answer that says what ComfyUI took.
      for (const others of [[], [unanswered(28, unconnected)]]) {
        assert.deepStrictEqual(offersFor(unconnected, taken, ...others, found(30)), [])
        assert.deepStrictEqual(offersFor(picture(), taken, ...others, found(30)), [["again", id(30)]])
      }
      // ComfyUI takes no more of it when someone else sends it again.
      const lacked = { ...lacking("12", "PreviewImage", "images"), ...interrupted }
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

  it.effect(
    "can have made any of what was asked for under its id when none of the others can have queued the prompt",
    () =>
      Effect.sync(() => {
        // The one that finished was sent by someone else. Whose picture it is, nobody can say.
        const others = [sender(10, picture(), interrupted), sender(30, other, interrupted)]
        const third = seeded(picture(), 4)
        for (const at of [25, 40]) {
          assert.deepStrictEqual(offersForEach(...others, found(at)), [[], []])
          assert.deepStrictEqual(offersFor(third, ...others, found(at)), [["again", undefined]])
        }
        // Whoever asks for the same after it was made wants it anyway.
        assert.deepStrictEqual(offersForEach(...others, found(5)), [[["again", undefined]], [["again", undefined]]])
        // What it was told itself counts, and the others still can't be ruled out.
        assert.deepStrictEqual(offersForEach(...others, found(40, { workflow: other })), [[], [["again", id(40)]]])
        assert.deepStrictEqual(offersForEach(...others, found(40, { ...failed("3"), workflow: other })), [
          [["again", undefined]],
          [["again", undefined]]
        ])
        // So does what another was told that had found it before.
        const [over, watching] = [sender(10, picture(), interrupted), inQueue(15, { ...stopped, workflow: other })]
        assert.deepStrictEqual(offersForEach(over, watching, found(40)), [[], [["again", id(40)]]])
      })
  )

  it.effect(
    "can have made what was asked for before when a call that nobody knows may have been for something else",
    () =>
      Effect.sync(() => {
        const first = sender(5, picture(), interrupted)
        const isNew = [["again", undefined]]
        assert.deepStrictEqual(offersForEach(first, redrawn(8), found(15)), [isNew, isNew])
        assert.deepStrictEqual(offersForEach(first, redrawn(8), found(30)), [[], isNew])
        // What the first gave was black, and ComfyUI was started again. It isn't known that another gave the same.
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
  const isNew = [["again", undefined]]
  const isDone = [["again", id(30)]]

  it.effect("is the one that has the number in the queue", () =>
    Effect.sync(() => {
      const runs = [sender(5, picture(), { queueNumber: 4 }), sender(10, other, { queueNumber: 6 })]
      assert.deepStrictEqual(offersForEach(...runs, inQueue(30, { queueNumber: 6 })), [isNew, isDone])
      // Another number can only be that of one that got no answer.
      const since = unanswered(15)
      assert.deepStrictEqual(offersForEach(...runs, since, inQueue(30, { queueNumber: 6 })), [isNew, isDone])
      const seventh = inQueue(30, { queueNumber: 7, workflow: other })
      assert.deepStrictEqual(offersForEach(...runs, since, seventh), [isDone, isNew])
      // Someone else found it with that number before the program sent another.
      const known = [unanswered(10), inQueue(12, { ...stopped, queueNumber: 7 }), unanswered(15, other)]
      assert.deepStrictEqual(offersForEach(...known, seventh), [isDone, isNew])
      // Whoever finds it later finds the same.
      const later = [inQueue(28, { ...stopped, queueNumber: 7 }), found(30)]
      assert.deepStrictEqual(offersForEach(...runs, since, ...later), [isDone, isNew])
      // The program gave both the same number, and the first is over.
      const again = [sender(5, picture(), { queueNumber: 4, ...interrupted }), unanswered(15, other)]
      assert.deepStrictEqual(offersForEach(...again, inQueue(30, { queueNumber: 4 })), [isNew, isDone])
    })
  )

  it.effect("can be another one with the same number, unless ComfyUI says that it wasn't started again", () =>
    Effect.sync(() => {
      const runs = [sender(10), unanswered(15, other)]
      assert.deepStrictEqual(offersForEach(...runs, inQueue(30)), [isDone, isNew])
      assert.deepStrictEqual(offersForEach(...runs, inQueue(30, older)), [[], []])
      // Whoever found the first in the queue got to know both, though the call that sent it got no answer.
      const [first, seen] = [unanswered(10, picture(), older), inQueue(12, stopped)]
      assert.deepStrictEqual(offersForEach(first, seen, unanswered(15, other), inQueue(30)), [isDone, isNew])
      const fifth = inQueue(30, { queueNumber: 5 })
      assert.deepStrictEqual(offersForEach(first, seen, unanswered(15, other), fifth), [[], isDone])
    })
  )

  it.effect("leaves the one there that was sent to another address", () =>
    Effect.sync(() => {
      const [first, second] = [sender(10), sender(15, other, { ...elsewhere, queueNumber: 6 })]
      // It is at the address where the first was sent to, or nobody knows whether that is the same ComfyUI.
      assert.deepStrictEqual(offersForEach(first, second, inQueue(30)), [isDone, []])
      assert.deepStrictEqual(offersForEach(first, second, found(30, older)), [[], []])
      assert.deepStrictEqual(offersForEach(first, second, inQueue(30, { ...elsewhere, queueNumber: 6 })), [[], isDone])
      // Two ComfyUIs whose address nobody told are still two when each told its start.
      const [here, there] = [nameless("boot-1"), nameless("boot-2")]
      const each = [sender(10, picture(), { ...lost, ...here }), sender(15, other, { ...failed("3"), ...there })]
      assert.deepStrictEqual(offersForEach(...each, found(30, here)), [isDone, isNew])
      // It isn't there any more when ComfyUI took the second under the same id, by whichever address.
      const again = sender(15, other, { ...older, queueNumber: 6 })
      assert.deepStrictEqual(offersForEach(first, again, found(30, older)), [[], isDone])
      assert.deepStrictEqual(offersForEach(first, sender(15, other, around), found(30)), [isNew, isDone])
      const hosted = [
        sender(10, picture(), { ...lost, ...behindHost("gpu-1") }),
        sender(15, other, { ...lost, ...behindHost("gpu-2") })
      ]
      assert.deepStrictEqual(offersForEach(...hosted, found(30, behindHost("gpu-1"))), [[], []])
    })
  )

  it.effect("isn't the one that was sent to another address, where another ComfyUI can have got its own", () =>
    Effect.sync(() => {
      const before = seeded(picture())
      for (const [here, there, isNamed] of [
        [{}, startedElsewhere, true],
        [older, elsewhere, false]
      ] as const) {
        const first = sender(10, picture(), here)
        // What the second was told counts. It isn't named as the one that made it when it may be of the same ComfyUI.
        for (const come of [found, inQueue]) {
          const drawn = come(30, { ...worked, ...there, workflow: other })
          assert.deepStrictEqual(offersForEach(first, drawn), [[], isNamed ? isDone : []])
        }
        const tooLarge = found(30, { ...outOfMemory("3"), ...there, workflow: wide })
        assert.deepStrictEqual(offers(tooLarge, run(5, small, there), sender(10, other, here)), smaller)
        // The first can still be on its way when the second failed by chance.
        const look = found(30, { ...failed("3"), ...there, workflow: picture() })
        assert.deepStrictEqual(offers(look, run(5, before, there)), isNew)
        assert.deepStrictEqual(offers(look, run(5, before, there), first), [])
        // So can what was asked for before the first, since nobody knows when the second was sent.
        const earlier = run(8, picture(), { ...begun, ...there })
        const over = found(15, { ...failed("3"), ...here })
        assert.deepStrictEqual(offers(look, run(5, before, there), first, over), isNew)
        assert.deepStrictEqual(offers(look, run(5, before, there), earlier, first, over), [])
      }
      // It is either of them when one was sent there too, whichever came first.
      for (const same of [
        [sender(10, picture(), elsewhere), sender(15, picture(), older)],
        [unanswered(10, picture(), older), sender(15, picture(), elsewhere)]
      ]) {
        assert.deepStrictEqual(offersForEach(...same, found(30, older)), [isDone, isNew])
      }
      // By whichever address, it is the same ComfyUI when it tells the same start. It then has the first one, whatever
      // the second was told.
      const second = found(30, { ...around, workflow: other })
      assert.deepStrictEqual(offersForEach(sender(10, picture(), pinned), second), [isDone, isNew])
      const byBoth = [sender(10, picture(), around), inQueue(12, { ...lost, ...pinned })]
      const third = found(30, { ...elsewhere, workflow: other })
      assert.deepStrictEqual(offersForEach(...byBoth, third), [isDone, isNew])
    })
  )

  it.effect("is the one that a run sent to a certain ComfyUI of a host, when the host finds it by the id", () =>
    Effect.sync(() => {
      const [one, two] = [behindHost("gpu-1"), behindHost("gpu-2")]
      for (const [there, asked] of [
        [one, byHost],
        [byHost, one]
      ] as const) {
        const first = sender(10, picture(), there)
        for (const more of [{}, { workflow: picture() }]) {
          assert.deepStrictEqual(offersForEach(first, found(30, { ...asked, ...more })), [isDone, isNew])
          // Another ComfyUI there can have had one under this id too. So the first may still go on when that one failed.
          const went = found(30, { ...failed("3"), ...asked, ...more })
          assert.deepStrictEqual(offersForEach(first, went), [[], isNew])
        }
        // It can be another one when that run was told something else.
        assert.deepStrictEqual(offersForEach(first, found(30, { ...asked, workflow: other })), [[], []])
        // Whoever only looked at it sent none that could still go on.
        const [failing, watching] = [
          sender(10, picture(), { ...failed("3"), ...there }),
          inQueue(12, { ...lost, ...asked })
        ]
        assert.deepStrictEqual(offersFor(picture(), watching, { ...failing, ended: 9_000 }), isNew)
      }
      // Once someone found it at one of them, what another has is another one.
      const [first, last] = [sender(10, picture(), byHost), found(30, two)]
      assert.deepStrictEqual(offersFor(picture(), first, last), isDone)
      assert.deepStrictEqual(offersFor(picture(), first, inQueue(12, { ...lost, ...one }), last), [])
      // A prompt is still there when another was sent to a certain ComfyUI since, so the host can find either.
      const over = [sender(10, picture(), { ...failed("3"), ...byHost }), sender(15, other, two)]
      assert.deepStrictEqual(offersForEach(...over, found(30, { ...failed("3"), ...byHost })), [isNew, []])
    })
  )

  it.effect("goes by what the first was told, of those that can have sent it or found it", () =>
    Effect.sync(() => {
      const [call, last] = [unanswered(15, other), inQueue(30, { workflow: picture() })]
      assert.deepStrictEqual(offersForEach(call, last), [isNew, isDone])
      // Someone who wasn't told had seen it in the queue before the call.
      const seen = inQueue(10, lost)
      for (const more of [{}, { workflow: other }]) {
        assert.deepStrictEqual(offersForEach(seen, call, inQueue(30, more)), [isNew, isDone])
      }
      // One that wasn't told either says nothing.
      assert.deepStrictEqual(offersForEach(seen, redrawn(14), call, inQueue(30)), [isNew, isDone])
      // Nobody can say who of them is right when they were told different things.
      assert.deepStrictEqual(offersForEach(seen, call, last), [[], []])
      assert.deepStrictEqual(offersForEach(seen, call, unanswered(18), inQueue(30)), [[], []])
      const hosted = [inQueue(10, { ...lost, ...pinned }), unanswered(15, other, byHost)]
      assert.deepStrictEqual(offersForEach(...hosted, inQueue(30, { ...pinned, workflow: picture() })), [[], []])
      // One that queued its own since says nothing of it, since that is at another ComfyUI of the host.
      const queued = [inQueue(10, { ...lost, ...pinned }), sender(15, picture(), byHost)]
      assert.deepStrictEqual(offersForEach(...queued, inQueue(30, pinned)), [[], isNew])
      // A call says nothing of it when it wasn't told either, or went to another address.
      assert.deepStrictEqual(offersForEach(seen, redrawn(15), last), [isDone, isNew])
      assert.deepStrictEqual(offersForEach(seen, unanswered(15, other, elsewhere), last), [isDone, []])
      // Nor when someone found what it had sent, with another number.
      const late = [
        unanswered(10, other, { ended: 60_000 }),
        inQueue(12, lost),
        inQueue(15, { ...lost, queueNumber: 5 })
      ]
      const fifth = inQueue(30, { queueNumber: 5, workflow: picture() })
      assert.deepStrictEqual(offersForEach(...late, fifth), [isDone, []])
    })
  )

  it.effect("isn't one that ComfyUI didn't have any more by then", () =>
    Effect.sync(() => {
      const last = inQueue(30, { workflow: picture() })
      const call = unanswered(15, other, { ended: 1000 })
      // The program gives each the same number, so that doesn't tell them apart.
      const missed = sender(5, picture(), { ...dropped, ended: 1000 })
      const forgotten = [sender(5, picture(), { ended: 1000 }), looked(10, { ended: 3000 })]
      for (const gone of [[missed], forgotten, [...forgotten, inQueue(12, { ...lost, ended: 500 })]]) {
        assert.deepStrictEqual(offersForEach(...gone, call, inQueue(30)), [isNew, isDone])
        // Nobody knows who sent the last one. All that was asked for under this id can be on its way.
        assert.deepStrictEqual(offersForEach(...gone, inQueue(30)), [[], isNew])
      }
      // Nor did a call send it that had given up before someone looked.
      const look = looked(18, { ended: 1000 })
      assert.deepStrictEqual(offersForEach(call, look, last), [isDone, []])
      for (const waited of [3500, 9000]) {
        assert.deepStrictEqual(offersForEach({ ...call, ended: waited }, look, last), [isNew, isDone])
      }
      // One that still waits can have sent it after another with this id was gone.
      const seen = inQueue(16, { ...lost, ended: 500 })
      assert.deepStrictEqual(offersForEach({ ...call, ended: 9000 }, seen, look, inQueue(30)), [isNew, isDone])
      // What came while a run was looking, or is at another address, can still be there.
      const sent = sender(10, picture(), { queued: 500 })
      assert.deepStrictEqual(offersForEach(looked(9, { ended: 1600 }), sent, inQueue(30)), [isDone, isNew])
      assert.deepStrictEqual(offersForEach(sent, looked(18, startedElsewhere), inQueue(30)), [isDone, isNew])
      const there = [sender(3, other, elsewhere), missed]
      assert.deepStrictEqual(offersForEach(...there, inQueue(30, elsewhere)), [[], isDone])
    })
  )

  it.effect("was found when a run got to it, and not when that run began", () =>
    Effect.sync(() => {
      // It waited for ComfyUI, and another program sent the prompt meanwhile.
      const waited = found(8, { workflow: other, ended: 22_000 })
      assert.deepStrictEqual(offersForEach(sender(10), waited), [[["again", id(8)]], isNew])
      // The call that sent it was still waiting for an answer.
      for (const more of [{}, stopped, begun]) {
        const waiting = unanswered(10, picture(), { ended: 30_000, ...more })
        assert.deepStrictEqual(offersForEach(waiting, inQueue(30, { workflow: other })), [isDone, isNew])
      }
    })
  )

  it.effect("isn't known when it can be one of two, so neither is offered", () =>
    Effect.sync(() => {
      const [first, second] = [sender(10), unanswered(15, other)]
      for (const more of [{}, { workflow: other }]) {
        assert.deepStrictEqual(offersForEach(first, second, found(30, more)), [[], []])
      }
      assert.deepStrictEqual(offersForEach(unanswered(10), second, inQueue(30)), [[], []])
      // That it ended says nothing of the two.
      assert.deepStrictEqual(offersForEach(sender(5), unanswered(8, other), found(15)), [[], []])
      const fewer = [sender(10, both), unanswered(15, both, { outputs: ["9"] }), found(30)]
      assert.deepStrictEqual(offersFor(both, ...fewer), [])
      // It is, when both are the same, or when the second had given up before the first was queued.
      assert.deepStrictEqual(offersForEach(first, unanswered(15), found(30)), [isDone, isNew])
      const turned = [sender(10, both, { outputs: ["9", "12"] }), unanswered(15, both, { outputs: ["12", "9"] })]
      assert.deepStrictEqual(offersFor(both, ...turned, found(30)), isDone)
      assert.deepStrictEqual(offersForEach(unanswered(8, other, { ended: 1_000 }), first, found(30)), [isDone, isNew])
      for (const more of [{ ended: 9_000 }, begun]) {
        assert.deepStrictEqual(offersForEach(unanswered(8, other, more), first, found(30)), [[], []])
      }
      // So it is when the first was seen to end in another way, or its ComfyUI was restarted since.
      assert.deepStrictEqual(offersForEach(sender(10, picture(), interrupted), second, found(30)), [isNew, isDone])
      assert.deepStrictEqual(offersForEach(first, unanswered(15, other, restarted), found(30, restarted)), [[], isDone])
      // Or ComfyUI said that it queued the second, so it didn't have the first any more, or that it refused the first.
      const killed = [sender(10, picture(), begun), sender(15, other, { ...begun, queueNumber: 6 })]
      assert.deepStrictEqual(offersForEach(...killed, found(30)), [isNew, isDone])
      const refusal = { ...refused({ code: "invalid_prompt" }), queued: undefined, running: undefined }
      assert.deepStrictEqual(offersForEach(sender(10, picture(), refusal), second, found(30)), [isNew, isDone])
    })
  )

  it.effect("may have been either of two also once both are over", () =>
    Effect.sync(() => {
      const last = sender(40, seeded(picture(), 4), interrupted)
      assert.deepStrictEqual(offersForEach(sender(10), unanswered(15, other), found(30), last), [[], []])
    })
  )

  it.effect("was for nothing that was asked for before when all that can have sent it are for the same", () =>
    Effect.sync(() => {
      const [before, first, second] = [sender(5, other, interrupted), sender(10), unanswered(15)]
      assert.deepStrictEqual(offersForEach(before, first, second, found(30)), [isDone, isNew])
      // A call that nobody knows can have been for that again, and so can one that found it, whatever it was told.
      assert.deepStrictEqual(offersForEach(before, first, second, redrawn(18), found(30)), [[], []])
      const told = inQueue(10, { ...lost, workflow: picture() })
      assert.deepStrictEqual(offersForEach(before, told, second, found(30)), [isDone, []])
    })
  )

  it.effect("isn't the one that was seen to end when it ended in another way", () =>
    Effect.sync(() => {
      const runs = [unanswered(10, picture(), { ended: 60_000 }), found(15)]
      const last = found(30, { ...failed("3"), workflow: other })
      assert.deepStrictEqual(offersForEach(...runs, last), [[["again", id(15)]], isNew])
    })
  )

  it.effect("is still the first when the call without an answer wasn't told what it is, as one that watches", () =>
    Effect.sync(() => {
      const runs = [sender(10, both, { outputs: ["9"] }), unanswered(15, both, { workflow: undefined }), found(30)]
      assert.deepStrictEqual(troubled(...runs), [])
      // It isn't named as the one that made it, though: that call may have sent something else, or for more outputs.
      assert.deepStrictEqual([offersFor(picture(), ...runs), offersFor(both, ...runs)], [[], []])
      // It most likely did, so the same isn't offered as new to one from after it either.
      const [before, during] = [run(2, seeded(picture())), [sender(5), redrawn(8), found(15)]]
      const { fixes, what } = troubleOf(notLetIn(), during)
      assert.deepStrictEqual(
        [RunHistory.What.guards.NotQueued(what) ? what.open : undefined, fixes, offersFor(other, ...during)],
        [id(15), [], isNew]
      )
      assert.deepStrictEqual(offers(run(20, picture(), failed("3")), before, ...during), [])
      // One that found it before that call is, however often others look at it later.
      const seen = [sender(5), inQueue(10), redrawn(15), found(28), found(30)]
      assert.deepStrictEqual(offersForEach(...seen), [[["again", id(10)]], isNew])
      // The first knows what it was for itself.
      const first = sender(10, both, { ...worked, outputs: ["9"], ended: 15_000 })
      const watching = inQueue(12, { ...lost, queueNumber: undefined })
      assert.deepStrictEqual(offersFor(both, first, redrawn(11), watching), isNew)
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

  it.effect("is for what the one that found it was told, unless one before it was told something else", () =>
    Effect.sync(() => {
      const own = found(30, { ...outOfMemory("3"), ...older, workflow: wide })
      const untold: More = { workflow: undefined }
      const first = sender(10, wide, { ...older, ...untold })
      for (const of of [wide, small]) {
        // ComfyUI doesn't say whether it was started again, and so whether it still had the first.
        const since = [sender(10, of, older), redrawn(15, older)]
        // It had either of these, and nobody knows what one of them was for.
        const either = [first, unanswered(15, of, older)]
        for (const runs of [since, either]) {
          assert.deepStrictEqual(offers(own, run(5, small), ...runs), of === wide ? smaller : [])
          assert.deepStrictEqual(offers({ ...own, ...untold }, run(5, small), ...runs), [])
        }
      }
      // Of neither is known what it was for.
      const second = sender(15, wide, { ...elsewhere, ...untold, queueNumber: 6 })
      assert.deepStrictEqual(offers(own, run(5, small), first, second), smaller)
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

  it.effect("is settled by an end from after it had last heard of it, or had given up", () =>
    Effect.sync(() => {
      const early = sender(10, picture(), { queued: undefined, running: undefined, lastEvent: undefined })
      // It gave up at 14 seconds, and can have sent the prompt again until then.
      assert.deepStrictEqual(
        Array.map([8_000, 9_000, 10_000], (ended) => offers(notLetIn(), { ...early, ended: 4_000 }, until(ended))),
        [[], [], isNew]
      )
      // Of one that broke off without a word nobody knows until when.
      assert.deepStrictEqual(offers(notLetIn(), { ...early, ...begun }, until(10_000)), [])
    })
  )

  it.effect("says nothing of what ComfyUI made before it was started again, or may have been", () =>
    Effect.sync(() => {
      const after = (...runs: ReadonlyArray<RunRecord.RunRecord>) =>
        Array.map([{}, restarted, older], (more) =>
          offersFor(picture(), ...runs, sender(25, picture(), { ...interrupted, ...more }))
        )
      assert.deepStrictEqual(after(sender(10)), [isNew, [], []])
      // Of a call that got no answer it is known when others got one before and after it, at the same address.
      const [here, there] = [unanswered(15, picture(), older), unanswered(15, picture(), elsewhere)]
      assert.deepStrictEqual(after(here), [[], [], []])
      assert.deepStrictEqual(after(sender(10), here), [isNew, [], []])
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
      // A host finds the prompt by its id, whichever of its ComfyUIs has it. It can be another one when that run was told
      // something else.
      const hosted = sender(10, picture(), behindHost("gpu-1"))
      for (const first of [hosted, inQueue(10, { ...lost, ...behindHost("gpu-1") })]) {
        assert.deepStrictEqual(troubled(first, found(30, byHost)), [])
        assert.deepStrictEqual(troubled(first, found(30, { ...byHost, workflow: picture() })), [])
      }
      assert.deepStrictEqual(troubled(hosted, found(30, { ...byHost, workflow: other })), isLost)
      assert.deepStrictEqual(troubled(hosted, found(30, behindHost("gpu-2"))), isLost)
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

  it.effect("can be tried again only when nothing did that since the first failed, however late one looks", () =>
    Effect.sync(() => {
      const before = run(5, seeded(picture()))
      const went = failed("3")
      const look = found(30, went)
      const first = sender(10, picture(), went)
      assert.deepStrictEqual(offers(look, before, first), [["again", undefined]])
      assert.deepStrictEqual(offers(look, before, first, run(20, picture(), begun)), [])
      // Whoever sent it after another wanted it anyway. When no record tells who did, it can have failed before that.
      const earlier = run(8, picture(), begun)
      assert.deepStrictEqual(offers(look, before, first, earlier), [["again", undefined]])
      const untold = { ...look, workflow: picture() }
      assert.deepStrictEqual([offers(untold, before), offers(untold, before, earlier)], [[["again", undefined]], []])
      // A call that got no answer can have asked for one that was there before.
      for (const more of [{}, older]) {
        for (const call of [unanswered(15, picture(), more), redrawn(15, more)]) {
          const own = { ...untold, ...more }
          assert.deepStrictEqual(
            [offers(own, before, call), offers(own, before, earlier, call)],
            [[["again", undefined]], []]
          )
        }
      }
      // The same holds when another may have sent it again, but not the one that no record tells of.
      const either = [inQueue(12, { ...stopped, workflow: picture() }), unanswered(15)]
      assert.deepStrictEqual(offers(look, before, ...either), [["again", undefined]])
      assert.deepStrictEqual(offers(look, before, earlier, ...either), [])
      // The first lost contact, and was tried again without an answer. Either can be the one that failed.
      for (const more of [{}, older]) {
        const tries = [sender(10, picture(), more), unanswered(15, picture(), more)]
        assert.deepStrictEqual(offers({ ...look, ...more }, before, ...tries), [["again", undefined]])
      }
      // When it was sent to another address the second time, it can be on its way there.
      const twice = [sender(10, picture(), older), unanswered(15, picture(), elsewhere)]
      assert.deepStrictEqual(offers({ ...look, ...older }, before, ...twice), [])
      // A program that tells no address has one ComfyUI. Whatever it sent there since is over.
      const [here, nowhere] = [nameless("boot-1"), nameless()]
      for (const since of [unanswered(15, picture(), nowhere), redrawn(15, nowhere)]) {
        assert.deepStrictEqual(
          offers({ ...look, ...here }, { ...before, ...here }, sender(10, picture(), { ...lost, ...here }), since),
          [["again", undefined]]
        )
      }
      // The one that nobody knows can have sent it, and then what was asked for after that call is the later try.
      const [silent, between] = [redrawn(5, { ended: 7_000 }), run(8, picture(), lost)]
      assert.deepStrictEqual(offers(look, run(3, seeded(picture())), silent, between, sender(10)), [])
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
