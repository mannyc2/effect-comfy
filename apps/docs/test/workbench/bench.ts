/**
 * A workbench on a page of its own, as someone in front of it has it: with the
 * drawing and the file that the site itself makes of a workflow, and with runs
 * in which happens what a test says.
 */
import { assert, vi } from "@effect/vitest"
import { Array, type Cause, Context, Effect, Exit, Layer, Option, Queue, Record, Schema, Stream, String } from "effect"
import { Digest } from "effect/crypto"
import { HttpClient, HttpClientResponse } from "effect/http"
import { KeyValueStore } from "effect/persistence"
import { AtomRegistry } from "effect/reactivity"
import { RpcTest } from "effect/rpc"
import { TestClock } from "effect/testing"
import { Command, Component, Mount, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay, TestAnimationFrames, TestFiles } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Samples } from "effect-comfy/testing"
import { AskForYours, ChooseGpu, ChooseYours, Connect } from "../../src/app/Machine.ts"
import { GetLacking } from "../../src/comfy/Lacking.ts"
import { Reach } from "../../src/comfy/Reach.ts"
import type { Arrangement, Doc, Level } from "../../src/data/Doc.ts"
import { usual } from "../../src/data/Gpus.ts"
import { PageMissing, Pages } from "../../src/data/Pages.ts"
import type { RecipePage, Take } from "../../src/data/RecipePage.ts"
import { type Changes, none } from "../../src/engine/changes.ts"
import { CannotOpen, Reopen, WarmUp, WriteFile } from "../../src/engine/Engine.ts"
import { Opening } from "../../src/open/Opening.ts"
import { layer as openingLayer } from "../../src/open/opens.ts"
import { DocsRoute } from "../../src/routes.ts"
import type { Heard, Plan, RunBroke } from "../../src/run/Heard.ts"
import { RunWorkflow } from "../../src/run/Runner.ts"
import { jsonOf } from "../../src/value/json.ts"
import { MoveCamera, Seen } from "../../src/viewer/Camera.ts"
import { PointInCode } from "../../src/viewer/PointInCode.ts"
import { WaitForNodes } from "../../src/viewer/Travel.ts"
import { closeUp, find, type Focus, type Frame, frameOf, worldOf } from "../../src/viewer/world.ts"
import { ask, makeWorkbench } from "../../src/workbench/Workbench.ts"

/** The nodes of the workflow: a checkpoint, a prompt and one to avoid, the size, the sampler, and what makes a picture of it. */
export const nodes = {
  sampler: "3",
  checkpoint: "4",
  size: "5",
  prompt: "6",
  avoid: "7",
  decode: "8",
  save: "9"
} as const
/** What the workflow made before anyone ran it here. */
export const itsPicture = "/fox.png"

const pictured = (level: Level): Level =>
  level.result === undefined ? level : { ...level, result: { ...level.result, href: itsPicture } }
const withPicture = (doc: Doc): Doc => {
  const [first, ...rest] = doc.levels
  return { ...doc, levels: [pictured(first), ...Array.map(rest, (each) => pictured(each))] }
}

/** What each node takes. The sampler has most of it, as in a real run, from a quarter of the way to five sixths. */
const takes: ReadonlyArray<Take> = [
  { node: nodes.checkpoint, seconds: 1 },
  { node: nodes.size, seconds: 0.1 },
  { node: nodes.prompt, seconds: 0.7 },
  { node: nodes.avoid, seconds: 0.7 },
  { node: nodes.sampler, seconds: 6, steps: 20 },
  { node: nodes.decode, seconds: 1 },
  { node: nodes.save, seconds: 0.5 }
]

/** The workflow, opened as the site opens one, and drawn again as often as someone asks for that. */
export class Site extends Context.Service<
  Site,
  {
    /** As ComfyUI saved it. */
    readonly saved: RecipePage
    /** In order, as the site shows its own workflows. */
    readonly page: RecipePage
    readonly draw: (changes: Changes, arrangement: Arrangement) => Effect.Effect<Doc>
    readonly write: (changes: Changes, arrangement: Arrangement) => Effect.Effect<unknown>
  }
>()("test/Site") {
  static readonly layer = Layer.effect(
    Site,
    Effect.gen(function* () {
      const { Draw, Open, Write } = yield* RpcTest.makeClient(Opening)
      const bytes = new TextEncoder().encode(jsonOf(Samples.txt2imgEditor))
      const { page } = yield* Open({ name: "fox.json", isOnDisk: true, bytes, at: 0 })
      const { id } = page.recipe
      const draw = (changes: Changes, arrangement: Arrangement) =>
        Effect.map(Effect.orDie(Draw({ id, changes, arrangement })), ({ doc }) => withPicture(doc))
      return Site.of({
        saved: { ...page, takes, doc: withPicture(page.doc) },
        page: { ...page, takes, doc: yield* draw(none, "tidy") },
        draw,
        write: (changes, arrangement) => Effect.orDie(Write({ id, changes, arrangement }))
      })
    })
  ).pipe(
    Layer.provide(openingLayer),
    Layer.provide([
      // The site's own files are not here, and it does without them.
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 404 })))
        )
      ),
      Layer.succeed(
        Pages,
        Pages.of({
          read: (page) =>
            page === "nodes" ? Effect.succeed(Samples.objectInfo) : Effect.fail(new PageMissing({ page }))
        })
      ),
      Digest.layerWebCrypto
    ]),
    Layer.orDie
  )
}

/** Everything that a page needs of a browser. Each test has one of its own. */
export const Browser = Layer.mergeAll(
  TestHost.layer(),
  Router.memory({ routes: DocsRoute, url: "/guides" }),
  TestAnimationFrames.layer,
  TestFiles.layer,
  Layer.effectDiscard(Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals())))
)

/** What the slider hears of a pointer over it. */
const Pointer = Schema.TaggedUnion({
  PressedPointer: { index: Schema.Int, fraction: Schema.Finite, onThumb: Schema.Boolean },
  MovedPointer: { fraction: Schema.Finite },
  ReleasedPointer: {}
})
/** Its own mount by name, to tell it what one does there. */
const TrackPointer = Mount.makeStream("TrackPointer", {}, (): Stream.Stream<typeof Pointer.Type> => Stream.empty)

export const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
export const playhead = HtmlLocator.role("slider", { name: "Where the run is" })
const stage = Locator.className("stage")

interface Options {
  /** It comes as ComfyUI saved it. */
  readonly isSaved?: boolean
  /** It plays a run as soon as it is up. */
  readonly plays?: boolean
  /** A ComfyUI of one's own is connected. */
  readonly isYours?: boolean
  /** No layout can be found for it. */
  readonly refuses?: (arrangement: Arrangement) => boolean
  /** It takes longer to draw it than anyone waits. */
  readonly isSlow?: () => boolean
}

const address = "http://127.0.0.1:8188"

const Message = UiSchema.TaggedEnum({ Changed: { route: DocsRoute } })

/** Someone opens the page. */
export const opened = Effect.fnUntraced(function* ({
  isSaved = false,
  isYours = false,
  plays = false,
  refuses = () => false,
  isSlow = () => false
}: Options = {}) {
  const { draw, page, saved, write } = yield* Site
  const own = isSaved ? saved : page
  const [plans, drawn] = [Array.empty<Plan>(), Array.empty<Arrangement>()]
  let stopped = 0
  let run: Queue.Queue<Heard, RunBroke | Cause.Done> | undefined
  // What the page looks up by itself, outside of its views.
  const [scrolled, focused] = [Array.empty<string>(), Array.empty<string>()]
  const elementAt = (selector: string) => ({
    querySelector: () => null,
    focus: () => focused.push(selector),
    scrollIntoView: () => scrolled.push(selector)
  })
  vi.stubGlobal("document", { querySelector: (selector: string) => elementAt(selector) })
  vi.stubGlobal("matchMedia", () => ({ matches: false }))
  vi.stubGlobal("CSS", { supports: () => false })
  vi.stubGlobal("requestAnimationFrame", (then: () => void) => queueMicrotask(() => then()))
  vi.stubGlobal("cancelAnimationFrame", () => undefined)

  const Bench = makeWorkbench({
    name: "Bench",
    plays,
    tidies: isSaved,
    lead: (h, { mode }) =>
      h.div.children(
        h.button.on("click", ask.run(mode)).children(mode === "live" ? "Stop" : "Run"),
        h.button.on("click", ask.look({ node: nodes.sampler, input: "seed" })).children("Go to the seed"),
        h.button.on("click", ask.look({ node: nodes.prompt })).children("Go to the prompt"),
        h.button.on("click", ask.set({ node: nodes.sampler, key: "seed" }, 42)).children("Set the seed")
      )
  })
  const machine = Layer.mergeAll(ChooseGpu.layer, ChooseYours.layer, Connect.layer, AskForYours.layer).pipe(
    Layer.provide(
      Layer.succeed(
        Reach,
        Reach.of({
          reach: () => Effect.succeed({ address, version: "0.7.0", card: "RTX 4090", memory: 24, like: usual }),
          asksFirst: () => Effect.succeed(false)
        })
      )
    ),
    Layer.provide(KeyValueStore.layerMemory),
    Layer.provideMerge(AtomRegistry.layer)
  )
  const commands = Layer.mergeAll(
    RunWorkflow.toLayer((plan) =>
      Stream.unwrap(
        Effect.map(Queue.unbounded<Heard, RunBroke | Cause.Done>(), (queue) => {
          plans.push(plan)
          run = queue
          return Stream.onExit(Stream.fromQueue(queue), (exit) =>
            Effect.sync(() => (stopped += Exit.hasInterrupts(exit) ? 1 : 0))
          )
        })
      )
    ),
    Reopen.toLayer(({ arrangement, changes }) =>
      Effect.suspend(() => {
        drawn.push(arrangement)
        if (isSlow()) {
          return Effect.never
        }
        return refuses(arrangement)
          ? Effect.fail(new CannotOpen({ cause: "It is too large." }))
          : draw(changes, arrangement)
      })
    ),
    WriteFile.toLayer(({ arrangement, changes }) => write(changes, arrangement)),
    WarmUp.toLayer(() => Effect.void),
    GetLacking.toLayer(() => Effect.succeed({ classes: [], files: [], inputs: [], has: [], findings: [] }))
  )
  // One page of two. On the other one there is nothing.
  const Page = Html.component({ name: "Page", model: Schema.Struct({ route: DocsRoute }), message: Message }).make({
    init: ($) => {
      const step = $.set({ route: DocsRoute.cases.Guides.make({}) })
      return isYours
        ? step.run(
            Connect.make({ address }).pipe(
              Command.match({ onSuccess: () => Component.noop, onFailure: () => Component.noop })
            )
          )
        : step
    },
    update: { Changed: (_, { route }) => ({ route }) },
    subscriptions: ({ model }) => [Router.subscription(DocsRoute, model.route, (route) => Message.Changed({ route }))],
    view: (h, { route }) =>
      h.main.children(
        DocsRoute.guards.Guides(route) ? Bench(h, { key: "bench", props: own }) : h.p.key("other").children("Elsewhere")
      )
  })

  const router = yield* Router.Router
  const play = yield* HtmlPlay.make(Page.pipe(Component.provide(Layer.mergeAll(commands, machine))), {})
  yield* TestHost.settle
  const { root } = play
  // A pane that is about as large as in a small window.
  yield* play.mounted(MoveCamera, Seen.cases.Sized.make({ size: { width: 620, height: 640 } }))

  const worldIn = (arrangement: Arrangement) => Effect.map(draw(none, arrangement), (doc) => worldOf(doc))
  const styleOf = (locator: Locator.Locator): Record<string, string> =>
    Record.fromEntries(
      Array.flatMap(String.split(root.get(locator).attrs?.["style"] ?? "", ";"), (each) => {
        const [name, value = ""] = String.split(each, ":")
        return name === "" ? [] : [[String.trim(name), String.trim(value)] as const]
      })
    )
  return {
    play,
    /** Someone goes to another page, and comes back with the browser's button. */
    leaves: Effect.andThen(router.navigate("/reference"), TestHost.settle),
    returns: Effect.andThen(router.back, TestHost.settle),
    /** What was asked to run so far. */
    plans,
    /** How many of those were ended by someone. */
    stopped: () => stopped,
    /** The layouts that the workflow was drawn in for the page. */
    drawn,
    /** What of the code was brought in sight, and what the keyboard went to, as selectors. */
    scrolled,
    focused,
    has: (locator: Locator.Locator) => root.query(locator) !== undefined,
    /** The run tells of this. */
    tell: Effect.fnUntraced(function* (...events: ReadonlyArray<Heard>) {
      assert.isDefined(run, "Nothing runs.")
      yield* Queue.offerAll(run ?? (yield* Effect.die("Nothing runs.")), events)
      yield* TestHost.settle
    }),
    breaks: Effect.fnUntraced(function* (error: RunBroke) {
      yield* Queue.fail(run ?? (yield* Effect.die("Nothing runs.")), error)
      yield* TestHost.settle
    }),
    /** The page has so much time, and draws a frame every tenth of a second. */
    pass: Effect.fnUntraced(function* (seconds: number) {
      for (let passed = 0; passed < seconds * 10; passed += 1) {
        yield* TestClock.adjust("100 millis")
        yield* TestAnimationFrames.fire(100)
        yield* TestHost.settle
      }
    }),
    /** Someone takes the playhead, to a share of the line, and has it still. */
    drag: Effect.fnUntraced(function* (first: number, ...others: ReadonlyArray<number>) {
      yield* play.mounted(
        TrackPointer,
        Pointer.cases.PressedPointer.make({ index: 0, fraction: first, onThumb: false })
      )
      for (const fraction of others) {
        yield* play.mounted(TrackPointer, Pointer.cases.MovedPointer.make({ fraction }))
      }
    }),
    letGo: play.mounted(TrackPointer, Pointer.cases.ReleasedPointer.make({})),
    /** Someone's pointer is at this in the code. The page can hear of it after something else was chosen. */
    point: (focus: Focus | null, during?: string) =>
      play.mounted(PointInCode, {
        focus,
        during: during ?? root.get(Locator.className("linked")).attrs?.["data-chosen"] ?? ""
      }),
    /** The nodes are where the layout has them. */
    arrive: play.mounted(WaitForNodes, undefined),
    /** What the bar over the graph says. */
    bar: () => ({
      node: Locator.textOf(root.get(Locator.className("strip-node"))),
      time: Locator.textOf(root.get(Locator.className("strip-time"))),
      isAtEnd: root.get(Locator.className("strip")).attrs?.["data-end"] !== undefined
    }),
    /** Where the playhead is, from 0 to 1. */
    at: () => Number(root.get(playhead).attrs?.["aria-valuenow"]),
    /** Where the camera is. */
    camera: () => {
      const style = styleOf(stage)
      return Array.map(["--x", "--y", "--w", "--h"], (name) => Math.round(Number(style[name])))
    },
    wholeOf: (arrangement: Arrangement = own.doc.arrangement) =>
      Effect.map(worldIn(arrangement), ({ levels: [outer] }) => rounded(frameOf(outer))),
    closeTo: (node: string, arrangement: Arrangement = own.doc.arrangement) =>
      Effect.map(worldIn(arrangement), (world) => rounded(closeUp(Option.getOrThrow(find(world, { node })))))
  }
})

const rounded = ({ height, width, x, y }: Frame) => Array.map([x, y, width, height], (each) => Math.round(each))
