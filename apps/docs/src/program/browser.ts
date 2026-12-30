/**
 * What a browser gives the script of a web page, for one that runs here: a few
 * elements, `fetch` over the page's network, and someone who types and presses.
 * Only code from `samples/programs` gets this in place of a browser's own, once
 * the compiler has checked it against that.
 */
/* oxlint-disable effect/noTryCatch, effecttsgo/async-function, effecttsgo/new-promise -- it stands in for a browser, which has promises */
import { Array, Console, Context, Effect, Function, HashMap, Latch, Option, Predicate, Queue, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import type { Visit } from "./forPage.ts"
import { Seen } from "./Output.ts"
import { site } from "./server.ts"

/** Who looks at the page, and uses it. */
export class Visitor extends Context.Service<
  Visitor,
  {
    readonly visit: Visit
    /** What else is pressed while the page is open, by the words on the button. */
    readonly presses: Stream.Stream<string>
    /** Hears of all there is to see, each time that some of it changed. */
    readonly onSee: (elements: ReadonlyArray<Seen>) => Effect.Effect<void>
    /** Where the site has a picture with these bytes. */
    readonly hrefOf: (bytes: Uint8Array) => Option.Option<string>
  }
>()("docs/program/Visitor") {}

/** An element, with those of its properties that scripts here use. */
interface Element {
  readonly tag: string
  value: string | number | undefined
  textContent: string
  src: string
  disabled: boolean
  readonly addEventListener: (type: string, listener: () => unknown) => void
}

const origin = `http://${site.host}:${site.port}`

/** Fails once the signal says so, and never ends otherwise. */
const aborted = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
  })

const nowhere = (): Option.Option<string> => Option.none()

/** One page: what its script finds, and a visit to it as a program. */
export const page = () => {
  const clicks = new Map<Element, ReadonlyArray<() => unknown>>()
  const blobs = new Map<string, Blob>()
  const closed = new AbortController()
  const isQuiet = Latch.makeUnsafe(true)
  let elements: ReadonlyArray<Element> = []
  /** Where the site has each picture that has come, if it is one. */
  let pictures = HashMap.empty<string, Option.Option<string>>()
  /** How much of what the page began isn't done. */
  let open = 0
  // The network and the visitor come with the run, after the script has made its elements.
  let net: typeof globalThis.fetch = () => aborted(closed.signal)
  let onChange: () => void = Function.constVoid
  let onError: (error: unknown) => void = Function.constVoid
  let hrefOf: Visitor["Service"]["hrefOf"] = nowhere

  const during = async (work: () => unknown): Promise<void> => {
    open += 1
    isQuiet.closeUnsafe()
    try {
      await work()
    } catch (error) {
      onError(error)
    }
    open -= 1
    onChange()
    if (open === 0) {
      isQuiet.openUnsafe()
    }
  }

  const fetch = async (input: string | globalThis.URL, init: RequestInit = {}): Promise<Response> => {
    const signal = AbortSignal.any([closed.signal, ...Array.fromNullishOr(init.signal)])
    signal.throwIfAborted()
    const { body, headers, status } = await Promise.race([
      net(new globalThis.URL(input, origin), { ...init, signal }),
      aborted(signal)
    ])
    // Whoever reads it hears of the abort, and whoever sends it does.
    const carried = body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(), { signal })
    return new Response(carried ?? null, { headers, status })
  }

  class PageURL extends globalThis.URL {
    static override createObjectURL(blob: Blob): string {
      const address = `blob:${origin}/${blobs.size + 1}`
      blobs.set(address, blob)
      return address
    }
  }

  const load = async (src: string): Promise<void> => {
    const blob = blobs.get(src)
    const response = blob === undefined ? await fetch(src) : new Response(blob)
    const bytes = new Uint8Array(await response.arrayBuffer())
    pictures = HashMap.set(pictures, src, response.ok ? hrefOf(bytes) : Option.none())
  }

  const document = {
    createElement: (tag: string): Element => {
      const element: Element = new Proxy<Element>(
        {
          tag,
          value: tag === "progress" ? undefined : "",
          textContent: "",
          src: "",
          disabled: false,
          addEventListener: (type, listener) => {
            if (type === "click") {
              clicks.set(element, [...(clicks.get(element) ?? []), listener])
            }
          }
        },
        {
          set: (target, name, value) => {
            const isSet = Reflect.set(target, name, value)
            if (name === "src") {
              void during(() => load(target.src))
            }
            onChange()
            return isSet
          }
        }
      )
      return element
    },
    body: {
      append: (...added: ReadonlyArray<Element>): void => {
        elements = [...elements, ...added]
      }
    }
  }

  const seenOf = ({ disabled, src, tag, textContent, value }: Element): Seen => {
    switch (tag) {
      case "input":
        return Seen.cases.Field.make({ value: `${value ?? ""}` })
      case "button":
        return Seen.cases.Button.make({ text: textContent, ...(disabled && { isOff: true as const }) })
      case "progress":
        return Seen.cases.Bar.make(Predicate.isNumber(value) ? { value } : {})
      case "img":
        return Option.match(HashMap.get(pictures, src), {
          onNone: () => Seen.cases.Picture.make({}),
          onSome: (href) => Seen.cases.Picture.make(Option.isSome(href) ? { href: href.value } : { isBroken: true })
        })
      default:
        return Seen.cases.Words.make({ text: textContent })
    }
  }

  const press = (name: string) =>
    Effect.sync(() => {
      const button = Array.findFirst(
        elements,
        ({ disabled, tag, textContent }) => tag === "button" && textContent === name && !disabled
      )
      for (const listener of Option.isSome(button) ? (clicks.get(button.value) ?? []) : []) {
        void during(listener)
      }
    })

  const main = Effect.gen(function* () {
    const visitor = yield* Visitor
    const console = yield* Console.Console
    const changes = yield* Queue.unbounded<void>()
    const { onSee, presses, visit } = visitor
    net = yield* FetchHttpClient.Fetch
    hrefOf = visitor.hrefOf
    onChange = () => void Queue.offerUnsafe(changes, undefined)
    onError = (error) => console.error("Uncaught (in promise)", error)
    const look = Effect.suspend(() => onSee(Array.map(elements, (each) => seenOf(each))))

    if (visit.pause > 0) {
      yield* look
      yield* Effect.sleep(visit.pause)
    }
    for (const field of Array.filter(elements, ({ tag }) => tag === "input")) {
      field.value = visit.words
    }
    yield* look
    yield* Effect.forkChild(Effect.forever(Effect.andThen(Queue.takeAll(changes), look)))
    yield* Effect.forkChild(Stream.runForEach(presses, (name) => press(name)))
    yield* Effect.sleep(visit.pause)
    for (const { after, button } of visit.presses) {
      yield* Effect.sleep(after)
      yield* press(button)
    }
    yield* isQuiet.await
    yield* look
  }).pipe(
    // Whoever closes the page ends all that it still waits for.
    Effect.ensuring(Effect.sync(() => closed.abort()))
  )

  return { document, fetch, URL: PageURL, main }
}
