/** What there is to say of a name when a page uses it: what it is, and for a service what gives it. */
import { Array, Option, Order, Predicate, Record, String } from "effect"
import type { Code } from "../../src/data/Doc.ts"
import type { Known, Named } from "../../src/reference/Data.ts"
import { brief, documentOf, firstSentence } from "./docs.ts"
import type { Entry } from "./exports.ts"
import { reasonsOf } from "./handling.ts"
import type { Module } from "./library.ts"
import { type Names, placeOf } from "./names.ts"
import type { Provider } from "./platforms.ts"

/** How many lines of a declaration a small panel shows. */
const lines = 9

const short = (code: Code): Code =>
  code.lines.length <= lines + 1
    ? code
    : { source: code.source, lines: [...code.lines.slice(0, lines), [{ text: "  \u{2026}", kind: "p" }]] }

// First the one that needs nothing, that is there without a call, and that gives little else.
const simplest = Order.combineAll<Provider>([
  Order.mapInput(Order.Boolean, ({ needs }) => needs.names.length > 0),
  Order.mapInput(Order.Boolean, ({ isCalled }) => isCalled),
  Order.mapInput(Order.Number, ({ gives }) => gives.names.length)
])

/** The layer that most take for a service, where it isn't the one called `layer` beside it. */
const usual: Readonly<Record<string, string>> = {
  DynamicComfyBackends: "ComfyBackends.layerDynamic",
  Fake: "FakeComfy.layerClient",
  Fonts: "Fonts.layer",
  Rasterizer: "WorkflowImage.layer",
  RateLimit: "RpcGuards.layerRateLimit"
}

// First the usual one, and those of the service's own module. One that changes the service needs another to give it.
const nearest = (service: string) => {
  const home = String.replace(service, /#.*$/, "")
  const first = Record.get(usual, String.replace(service, /^.*#/, ""))
  return Order.mapInput(Order.Number, ({ channels, module, name, to }: Entry) =>
    Option.exists(channels, ({ needs }) => Array.contains(needs.names, service))
      ? 4
      : Option.contains(first, `${module.name}.${name}`)
        ? 0
        : String.startsWith(to, `${home}#`)
          ? name === "layer"
            ? 1
            : 2
          : 3
  )
}

const ofModule = ({ comment }: Module) => brief(firstSentence(documentOf(comment.text, () => Option.none())))

export const makeKnown = (options: {
  readonly modules: ReadonlyArray<Module>
  readonly entries: ReadonlyArray<Entry>
  readonly providers: ReadonlyArray<Provider>
  /** Of the library's own source, and of the samples, which use more of Effect. */
  readonly names: Array.NonEmptyReadonlyArray<Names["Service"]>
}) => {
  const { entries, modules, names, providers } = options
  const own = new Map(Array.map(entries, (entry) => [entry.to, entry]))
  const pages = new Map(Array.map(modules, (module) => [placeOf(module), module]))

  const ofEffect = (to: string) => Option.firstSomeOf(Array.map(names, ({ effects }) => effects(to)))

  const nameOf = (to: string): string =>
    own.has(to)
      ? names[0].titleOf(to)
      : (pages.get(to)?.name ??
        Option.getOrElse(
          Option.map(ofEffect(to), ({ name }) => name),
          () => to
        ))

  const named = (to: string): Named => ({ name: nameOf(to), to })

  const layers = Array.filter(entries, ({ kind }) => kind === "layer")
  const giving = (service: string): ReadonlyArray<string> => [
    ...Array.map(
      Array.sort(
        Array.filter(layers, ({ channels }) =>
          Option.exists(
            channels,
            (each) => Predicate.isTagged(each, "Layer") && Array.contains(each.gives.names, service)
          )
        ),
        nearest(service)
      ),
      ({ to }) => to
    ),
    ...Array.map(
      Array.sort(
        Array.filter(providers, ({ gives }) => Array.contains(gives.names, service)),
        simplest
      ),
      ({ to }) => to
    )
  ]

  const list = (key: "provided" | "reasons", places: ReadonlyArray<string>): Partial<Known> =>
    Array.isReadonlyArrayEmpty(places) ? {} : { [key]: Array.map(places, (to) => named(to)) }

  const known = (to: string): Option.Option<Known> => {
    const entry = own.get(to)
    if (entry !== undefined) {
      const says = brief(firstSentence(entry.docs))
      return Option.some({
        name: nameOf(to),
        from: entry.module.from,
        kind: entry.kind,
        // One that is called as its module often leaves the words to it.
        says: says.length === 0 && entry.name === entry.module.name ? ofModule(entry.module) : says,
        ...Record.getSomes({ shape: Option.map(entry.shape, (shape) => short(shape)) }),
        ...list("provided", giving(to)),
        ...list("reasons", reasonsOf(entry))
      })
    }
    const module = pages.get(to)
    return module === undefined
      ? Option.map(ofEffect(to), (each) => ({ ...each, ...list("provided", giving(to)) }))
      : Option.some({
          name: module.name,
          from: module.from,
          says: ofModule(module)
        })
  }
  return { known, named, giving }
}
export type KnownNames = ReturnType<typeof makeKnown>
