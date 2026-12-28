/**
 * What is offered, held against what really happened: programs that send prompts under a few ids, find those of others,
 * hear late or lose contact, and a ComfyUI that makes them, or is started again.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal, Layer, Option, Predicate, Random, Result } from "effect"
import { RunHistory, RunWords } from "../../src/records/index.ts"
import { ApiWorkflow } from "../../src/workflow/index.ts"
import { id, type More, outOfMemory, plainWith, run, server, type Workflow } from "./pictures.ts"
import { dropped, interrupted, lost, stopped } from "./tries.ts"

/** A prompt that ComfyUI got. */
interface Prompt {
  readonly promptId: string
  readonly of: Workflow
  /** The run that sent it. */
  readonly by: number
  state: "waits" | "made" | "failed" | "interrupted" | "gone"
  /** Whether a run saw that it was made. */
  isSeen: boolean
}

/** A run of a program, and the prompt that it sent or found once it had asked for it. */
interface Follower {
  readonly second: number
  readonly promptId: string
  readonly isWatching: boolean
  of: Workflow
  prompt: Prompt | undefined
  more: More
  state: "begins" | "follows" | "over"
}

const wide = plainWith({}, { seed: 1, width: 1536, height: 1024 })
const wanted = [wide, plainWith({}, { seed: 1 }), plainWith({}, { seed: 1 }), plainWith({}, { seed: 2 })] as const
const promptIds = ["0a0b0c0d-0000-4000-8000-000000000001", "0a0b0c0d-0000-4000-8000-000000000002"] as const

const endOf = ({ state }: Prompt): More =>
  state === "made"
    ? { outcome: { _tag: "Succeeded", files: 1 } }
    : state === "failed"
      ? outOfMemory("3")
      : state === "interrupted"
        ? interrupted
        : dropped

const isLikely = (share: number) => Effect.map(Random.next, (drawn) => drawn < share)

/** Half a minute, in which something happens each second. */
const history = Effect.gen(function* () {
  const prompts = Array.empty<Prompt>()
  const followers = Array.empty<Follower>()
  let known: ReadonlyArray<Prompt> = []
  let starts = 1

  const ask = Effect.fnUntraced(function* (each: Follower, at: number) {
    const its = { ...each.more, server: { ...server, bootId: `boot-${starts}` } }
    const there = Array.findLast(known, ({ promptId, state }) => promptId === each.promptId && state !== "interrupted")
    if (Option.isSome(there)) {
      const { value: prompt } = there
      const isWaiting = prompt.state === "waits"
      const found = isWaiting ? { queued: at, lastEvent: at, found: true } : { ...endOf(prompt), ended: at }
      // Whoever only watches may not know what for. What is offered then is for what the others knew.
      const isUntold = each.isWatching && (yield* isLikely(0.5))
      prompt.isSeen ||= prompt.state === "made"
      each.of = isUntold ? prompt.of : each.of
      each.prompt = prompt
      each.more = { ...its, ...(isUntold ? { workflow: undefined } : {}), ...found }
      each.state = isWaiting ? "follows" : "over"
    } else if (each.isWatching) {
      each.more = { ...its, ...dropped, queued: undefined, ended: at }
      each.state = "over"
    } else {
      const prompt: Prompt = { promptId: each.promptId, of: each.of, by: each.second, state: "waits", isSeen: false }
      prompts.push(prompt)
      known = [...known, prompt]
      each.prompt = prompt
      each.more = its
      each.state = "follows"
    }
  })

  const begin = Effect.fnUntraced(function* (second: number) {
    const [of, promptId] = [yield* Random.choice(wanted), yield* Random.choice(promptIds)]
    const more = {
      promptId,
      queued: undefined,
      running: undefined,
      lastEvent: undefined,
      outcome: undefined,
      ended: undefined,
      nodes: {},
      cached: []
    }
    const isWatching = yield* isLikely(0.3)
    const follower: Follower = { second, promptId, isWatching, of, prompt: undefined, more, state: "begins" }
    followers.push(follower)
    // One that has a picture to upload first asks for its prompt later.
    if (yield* isLikely(0.8)) {
      yield* ask(follower, 100)
    }
  })

  const hear = Effect.fnUntraced(function* (each: Follower, now: number) {
    const at = (now - each.second) * 1000 + 100
    if (yield* isLikely(0.2)) {
      each.more = { ...each.more, ...((yield* isLikely(0.7)) ? lost : stopped), queued: each.more.queued, ended: at }
      each.state = "over"
    } else if (each.prompt === undefined) {
      yield* ask(each, at)
    } else if (each.more.queued === undefined) {
      each.more = { ...each.more, queued: at, lastEvent: at }
    } else if (each.prompt.state !== "waits") {
      each.prompt.isSeen ||= each.prompt.state === "made"
      each.more = { ...each.more, ...endOf(each.prompt), queued: each.more.queued, lastEvent: at, ended: at }
      each.state = "over"
    }
  })

  for (let second = 10; second < 40; second++) {
    const drawn = yield* Random.next
    const open = Array.filter(followers, ({ state }) => state !== "over")
    if (drawn < 0.25 && followers.length < 7) {
      yield* begin(second)
    } else if (drawn < 0.7 && Array.isReadonlyArrayNonEmpty(open)) {
      yield* hear(yield* Random.choice(open), second)
    } else if (drawn < 0.95) {
      const next = Array.findFirst(known, ({ state }) => state === "waits")
      if (Option.isSome(next)) {
        const isMade = yield* isLikely(0.8)
        next.value.state = next.value.of === wide ? "failed" : isMade ? "made" : "interrupted"
      }
    } else {
      for (const each of known) {
        each.state = each.state === "waits" ? "gone" : each.state
      }
      known = []
      starts++
    }
  }
  return { prompts, followers }
})

/** What is offered though it is on its way, or was made with no run there to see it. */
const wronglyOffered = Effect.map(history, ({ followers, prompts }) => {
  const runs = Array.map(followers, ({ more, of, second }) => run(second, of, more))
  const before = run(5, plainWith({}, { seed: 9 }))
  const all = RunHistory.make([before, ...runs])
  return Array.flatMap(followers, ({ of, prompt, second }) =>
    Array.flatMap(Option.toArray(RunHistory.trouble(all, id(second))), ({ fixes, what }) =>
      Array.flatMap(fixes, (fix) => {
        const sent = Result.getOrThrow(ApiWorkflow.patch(of, fix.patch))
        // Whoever asked for the same after another run wanted it anyway.
        const isWantedAnyway = (each: Prompt): boolean =>
          prompt?.by === second &&
          each.by < second &&
          Predicate.isTagged(fix, "Again") &&
          !Predicate.isTagged(what, "NotQueued")
        const isUnseen = Array.some(
          prompts,
          (each) =>
            Equal.equals(each.of, sent) &&
            (each.state === "waits" || (each.state === "made" && !each.isSeen)) &&
            !isWantedAnyway(each)
        )
        return fix.done === undefined && isUnseen ? [RunWords.fix(fix)] : []
      })
    )
  )
})

layer(Layer.empty)("what is offered", (it) => {
  it.effect("is never on its way already, or made with nobody there to see it", () =>
    Effect.gen(function* () {
      for (const seed of Array.range(1, 3_000)) {
        assert.deepStrictEqual(yield* Random.withSeed(wronglyOffered, seed), [], `the history of seed ${seed}`)
      }
    })
  )
})
