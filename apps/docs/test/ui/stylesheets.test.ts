import { assert, describe, it } from "@effect/vitest"
import { Array, pipe, Record, String } from "effect"

const all = import.meta.glob<string>("../../src/**/*.css", { eager: true, import: "default", query: "?raw" })
const stylesheets: Readonly<Record<string, string>> = Record.mapKeys(all, (path) =>
  String.slice(path, "../../src/".length)
)

/** The selectors of every rule, those under a condition too. A comma in brackets belongs to its selector. */
const selectorsOf = (css: string): ReadonlyArray<string> =>
  pipe(
    css,
    String.replaceAll(/\/\*[\s\S]*?\*\//g, ""),
    String.matchAll(/([^{};]+)\{(?=[^{}]*\})/g),
    Array.fromIterable,
    Array.flatMap(([, selectors = ""]) =>
      Array.fromIterable(String.matchAll(selectors, /(?:[^,()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))+/g))
    ),
    Array.map(([selector]) => String.trim(selector))
  )

/** A state is written on any element, such as `is-open`. */
const isState = (name: string) => String.startsWith(name, "is-")

/**
 * The classes that a stylesheet defines: a rule of its own names no other.
 * A rule that names two, such as `.shelf .button`, is about one of them where
 * it is in the other, and that is the other's to say.
 */
const definedIn = (css: string): ReadonlyArray<string> =>
  pipe(
    selectorsOf(css),
    Array.map((selector) =>
      pipe(
        Array.fromIterable(String.matchAll(selector, /\.([a-z][\w-]*)/gi)),
        Array.map(([, name = ""]) => name),
        Array.filter((name) => !isState(name)),
        Array.dedupe
      )
    ),
    Array.flatMap((names) => (names.length === 1 ? names : [])),
    Array.dedupe
  )

const defined = Record.map(stylesheets, (css) => definedIn(css))

describe("The stylesheets", () => {
  it("are read here", () => {
    assert.include(stylesheets["ui/Button.css"], ".button")
  })

  it("each define their own classes", () => {
    const stylesheetsOf = pipe(
      Record.toEntries(defined),
      Array.flatMap(([file, names]) => Array.map(names, (name) => ({ file, name }))),
      Array.groupBy(({ name }) => name),
      Record.map((places) => Array.map(places, ({ file }) => file)),
      Record.filter((files) => files.length > 1)
    )
    // This list should only shrink. Two parts with one class change each other's looks.
    assert.deepStrictEqual(stylesheetsOf, {
      // What a type is hinted for is marked in any code.
      code: ["app/hints.css", "ui/Code.css"],
      // The drawing of a workflow has one stylesheet for the graph, and one for its lines of code.
      linked: ["viewer/statements.css", "viewer/viewer.css"],
      statement: ["viewer/statements.css", "viewer/viewer.css"],
      viewer: ["viewer/statements.css", "viewer/viewer.css"],
      // The page about a pack of nodes has the same drawing, at another size.
      sheet: ["tools/nodes/nodes.css", "viewer/viewer.css"],
      table: ["tools/nodes/nodes.css", "viewer/viewer.css"]
    })
  })

  const parts = pipe(
    Record.toEntries(defined),
    Array.filter(([file]) => String.startsWith(file, "ui/") && !Array.contains(["ui/base.css", "ui/tokens.css"], file)),
    Array.map(([file, names]) => ({ names, part: String.slice(file, "ui/".length, -".css".length) }))
  )

  it("begin the classes of a component with its own word", () => {
    const others = Array.flatMap(parts, ({ names, part }) => {
      const own = String.toLowerCase(part)
      return pipe(
        names,
        Array.filter((name) => {
          const [word] = String.split(name, "-")
          return !String.startsWith(own, word) && !String.startsWith(word, own)
        }),
        Array.map((name) => `${part}: ${name}`)
      )
    })
    assert.deepStrictEqual(
      Array.filter(others, (each) => !String.startsWith(each, "Code: ")),
      // The home of `/workflows` writes it too.
      ["Cable: socket-end"]
    )
  })
})
