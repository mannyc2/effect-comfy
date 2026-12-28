/**
 * Makes the guides: reads `guides/*.md`, puts beside each step the program or
 * the commands that it is about, and writes `data/guides/<id>.json` for
 * `GetGuide`, `data/guides.json` for `GetGuides`, and what the search finds of
 * them. The programs have to be there already, which `scripts/programs.ts`
 * sees to.
 */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Array, Effect, FileSystem, Layer, Option, Predicate, Record, Schema, String } from "effect"
import type { Markdown } from "effect/ui/html"
import type { Code } from "../../src/data/Doc.ts"
import { shellLines } from "../../src/engine/shell.ts"
import { linesOf } from "../../src/engine/tokens.ts"
import { Entries, Exhibit, Guide, type Step } from "../../src/guides/Guide.ts"
import { ids } from "../../src/guides/ids.ts"
import { Index } from "../../src/reference/Data.ts"
import { standing } from "../../src/reference/standing.ts"
import * as Found from "../../src/search/Entry.ts"
import { placeOf } from "../../src/ui/Prose.ts"
import { Output, Program } from "../../src/program/Output.ts"
import { publish, publishData } from "../files.ts"
import * as TypeScript from "../typescript.ts"
import { versionsOf } from "./difference.ts"
import { entriesOf } from "./found.ts"
import { guideText, siteText } from "./markdown.ts"
import { linesOfCode } from "./meant.ts"
import * as Names from "./names.ts"
import * as Sessions from "./sessions.ts"
import { allBlocks, inlineCode, islands, linksIn, readGuide, type Text, withTroubles, WrongGuide } from "./words.ts"

const readProgram = Schema.decodeEffect(Schema.fromJsonString(Program))
const readIndex = Schema.decodeEffect(Schema.fromJsonString(Index))

const isIsland = (block: Markdown.Block, name: keyof typeof islands): block is Markdown.Island =>
  Predicate.isTagged(block, "Island") && block.name === name

/** Whether a block of code says this of itself after its language, such as `wrong` or `beside`. */
const says = ({ meta }: Markdown.CodeBlock, mark: string): boolean =>
  Option.exists(meta, (all) => Array.contains(String.split(all, " "), mark))
/** Code that a guide has beside its words, not among them. */
const isBeside = (block: Markdown.Block): block is Markdown.CodeBlock =>
  Predicate.isTagged(block, "CodeBlock") && says(block, "beside")
/** Commands to run, and to show with what they print. */
const isSession = (block: Markdown.Block): block is Markdown.CodeBlock =>
  isBeside(block) && Option.contains(block.language, "sh")
const isExhibit = (block: Markdown.Block) => isIsland(block, "Program") || isIsland(block, "Result") || isBeside(block)

/** The name of the program that some blocks have beside them. */
const fileOf = (blocks: ReadonlyArray<Markdown.Block>, island: "Program" | "Result"): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(blocks, (block): block is Markdown.Island => isIsland(block, island)),
    ({ attributes }) => Option.map(Schema.decodeUnknownOption(islands[island])(attributes), ({ file }) => file)
  )

/** Each picture that a program wrote, with all that it was on the way. */
const picturesIn = (outputs: ReadonlyArray<Output>) =>
  Array.map(
    Record.toEntries(
      Array.groupBy(
        Array.getSomes(
          Array.map(
            Array.filter(outputs, (each) => Output.guards.Saved(each)),
            (saved) => Option.map(Option.fromUndefinedOr(saved.href), (href) => ({ ...saved, href }))
          )
        ),
        ({ path }) => path
      )
    ),
    ([name, all]) => {
      const { at: start } = Array.headNonEmpty(all)
      const changes = Array.groupWith(all, (one, other) => one.href === other.href)
      return {
        name,
        frames: Array.map(changes, (same) => {
          const { at, href } = Array.headNonEmpty(same)
          return { at: at - start, href }
        })
      }
    }
  )

/** What someone types to run a file: vitest runs one with tests. */
const commandOf = (file: string): string =>
  String.endsWith(file, ".test.ts") ? `npx vitest run ${file}` : `node ${file}`

/** What a run of a program leaves behind, as someone finds it who ran it from a terminal. */
const resultOf = ({ file, id, outputs, page }: Program): Exhibit => {
  const looks = Array.map(
    Array.filter(outputs, (each) => Output.guards.Shown(each)),
    (each) => each.page
  )
  if (page !== undefined && Array.isReadonlyArrayNonEmpty(looks)) {
    return Exhibit.cases.WebPage.make({
      page: { id, ...page, before: Array.headNonEmpty(looks), after: Array.lastNonEmpty(looks) }
    })
  }
  const saved = picturesIn(outputs)
  // One that saves nothing has still had ComfyUI make something.
  const made = Array.dedupe(
    Array.map(
      Array.filter(outputs, (each) => Output.guards.Took(each)),
      ({ picture }) => picture
    )
  )
  return Exhibit.cases.Result.make({
    command: Array.flatten(shellLines(commandOf(file))),
    printed: Array.map(
      Array.filter(outputs, (each) => Output.guards.Printed(each)),
      ({ isError = false, text }) => ({ text, isError })
    ),
    pictures: saved.length > 0 ? saved : Array.map(made, (href) => ({ name: "", frames: [{ at: 0, href }] as const }))
  })
}

const make = Effect.fnUntraced(function* (id: string, text: Text) {
  const fs = yield* FileSystem.FileSystem
  const typescript = yield* TypeScript.TypeScript
  const { run } = yield* Sessions.Sessions
  const { find } = yield* Names.Names

  const programOf = (name: string) =>
    fs.readFileString(`.generated/public/data/programs/guides/${id}/${name}.json`).pipe(
      Effect.mapError(() => new WrongGuide({ id, problem: `there is no program ${name}` })),
      Effect.flatMap((json) => readProgram(json))
    )
  const codeOf = (block: Markdown.CodeBlock) => {
    const { language, value } = block
    const plain = (lines: Code["lines"]) => Effect.succeed<Code>({ source: value, lines })
    return Option.match(language, {
      onNone: () => plain(Array.map(String.split(value, "\n"), (line) => [{ text: line }])),
      onSome: (name) =>
        name === "ts"
          ? typescript.read(`programs/guides/${id}/words.ts`, value, { isWrong: says(block, "wrong") })
          : plain(name === "sh" ? shellLines(value) : linesOf(value, []))
    })
  }

  const names = Array.getSomes(Array.map(text.parts, ({ blocks }) => fileOf(blocks, "Program")))
  const programs = yield* Effect.forEach(names, (name) => Effect.map(programOf(name), (program) => ({ name, program })))
  const opening = yield* Option.match(fileOf(text.intro, "Result"), {
    onNone: () => Effect.succeedNone,
    onSome: (name) => Effect.map(programOf(name), (program) => Option.some(resultOf(program)))
  })
  // Versions of one file follow each other, whatever comes between them.
  const files = Record.values(Array.groupBy(programs, ({ program }) => program.file))
  const exhibits = Record.fromEntries(
    Array.flatMap(files, (versions) =>
      Array.zipWith(
        versions,
        versionsOf(Array.map(versions, ({ program }) => String.split(program.code.source, "\n"))),
        ({ name, program }, { lit, rows }): readonly [string, Exhibit] => [
          name,
          Exhibit.cases.Program.make({ program, rows, lit })
        ]
      )
    )
  )

  const steps = yield* Effect.forEach(text.parts, (part) =>
    Effect.gen(function* () {
      const session = Array.findFirst(part.blocks, (block) => (isSession(block) ? Option.some(block) : Option.none()))
      const beside = Array.filter(part.blocks, (block) => isBeside(block))
      const exhibit: Option.Option<Exhibit> = Option.isSome(session)
        ? Option.some(Exhibit.cases.Terminal.make({ turns: yield* run(id, session.value.value) }))
        : beside.length > 0
          ? Option.some(
              Exhibit.cases.Samples.make({ samples: yield* Effect.forEach(beside, (block) => codeOf(block)) })
            )
          : Option.flatMap(fileOf(part.blocks, "Program"), (name) => Record.get(exhibits, name))
      return { part, exhibit }
    })
  )
  // What the words of a step are about stays beside them until something else comes.
  const shown = Array.scan(steps, Option.none<Exhibit>(), (before: Option.Option<Exhibit>, { exhibit }) =>
    Option.orElse(exhibit, () => before)
  )

  const fences = Array.filter(
    allBlocks([...text.intro, ...Array.flatMap(text.parts, ({ blocks }) => blocks)]),
    (block) => Predicate.isTagged(block, "CodeBlock")
  )
  const code = yield* Effect.forEach(
    Array.filter(fences, (block): boolean => !isBeside(block)),
    (block) => Effect.map(codeOf(block), (each) => [block.value, each] as const)
  )

  const made: Guide = {
    id,
    title: text.title,
    summary: text.summary,
    section: text.section,
    next: text.next,
    intro: {
      blocks: Names.withLinks(
        Array.filter(text.intro, (block) => !isExhibit(block)),
        (each) => find(each, "")
      )
    },
    ...(Option.isSome(opening) && { opening: opening.value }),
    code: Record.fromEntries(code),
    steps: Array.map(steps, ({ exhibit, part }, index): Step => {
      const beside = Option.flatten(Array.get(shown, index + 1))
      const source = Option.match(beside, {
        onNone: () => "",
        onSome: (each) =>
          Exhibit.match(each, {
            Program: ({ program }) => program.code.source,
            Samples: ({ samples }) =>
              Array.join(
                Array.map(samples, (sample) => sample.source),
                "\n"
              ),
            Terminal: () => "",
            WebPage: () => "",
            Result: () => ""
          })
      })
      const linked = Names.withLinks(
        Array.filter(part.blocks, (block) => !isExhibit(block)),
        (each) => find(each, source)
      )
      const { blocks: words, troubles } = withTroubles(linked)
      const meant = Option.match(beside, {
        onNone: () => [],
        onSome: (each) =>
          Exhibit.match(each, {
            Terminal: (): ReadonlyArray<readonly [string, ReadonlyArray<number>]> => [],
            Result: () => [],
            WebPage: () => [],
            Samples: () => [],
            Program: ({ lit, program }) =>
              Array.map(
                inlineCode(words),
                (name) => [name, linesOfCode(String.split(program.code.source, "\n"), lit, name)] as const
              )
          })
      })
      return {
        id: placeOf(part.title),
        title: part.title,
        words: { blocks: words },
        ...(troubles.length > 0 && { troubles }),
        ...(Option.isSome(exhibit) && { exhibit: exhibit.value }),
        meant: Record.fromEntries(Array.filter(meant, ([, lines]) => lines.length > 0))
      }
    })
  }
  return made
})

/** A link that leads nowhere stops the build. */
const checkLinks = Effect.fnUntraced(function* (texts: ReadonlyArray<readonly [id: string, text: Text]>) {
  const { has } = yield* Names.Names
  const own = Array.flatMap(texts, ([id, { parts }]) => [
    `/guides/${id}`,
    ...Array.map(parts, ({ title }) => `/guides/${id}#${placeOf(title)}`)
  ])
  const isDead = (to: string) =>
    String.startsWith(to, "/guides/") ? !Array.contains(own, to) : String.startsWith(to, "/reference") && !has(to)
  yield* Effect.forEach(
    texts,
    ([id, { intro, next, parts }]) => {
      const links = [
        ...linksIn([...intro, ...Array.flatMap(parts, ({ blocks }) => blocks)]),
        ...Array.map(next, (other) => `/guides/${other}`)
      ]
      const dead = Array.filter(links, (to) => isDead(to))
      return dead.length > 0
        ? Effect.fail(new WrongGuide({ id, problem: `there is nothing at ${Array.join(dead, ", ")}` }))
        : Effect.void
    },
    { discard: true }
  )
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const index = yield* Effect.flatMap(fs.readFileString(".generated/public/data/reference/index.json"), (json) =>
    readIndex(json)
  )
  const texts = yield* Effect.forEach(ids, (id) =>
    Effect.map(
      Effect.flatMap(fs.readFileString(`guides/${id}.md`), (source) =>
        // The first guide says this, and it changes with each release.
        readGuide(id, String.replaceAll(source, "{{standing}}", standing(index)))
      ),
      (text) => [id, text] as const
    )
  )
  yield* checkLinks(texts)
  const guides = yield* Effect.forEach(
    texts,
    ([id, text]) => Effect.tap(make(id, text), (guide) => publishData(`guides/${id}`, Guide, guide)),
    { concurrency: 4 }
  )
  yield* Effect.forEach(guides, (guide) => publish(`guides/${guide.id}.md`, guideText(guide, guides)), {
    discard: true
  })
  yield* publish("llms.txt", siteText(guides))
  yield* publishData(
    "guides",
    Entries,
    Array.map(guides, ({ id, section, steps, summary, title }) => ({
      id,
      section,
      summary,
      title,
      steps: Array.map(steps, ({ id: place, title: name }) => ({ id: place, title: name }))
    }))
  )
  yield* publishData(
    "search/guides",
    Found.Entries,
    Array.flatMap(Array.zip(guides, texts), ([guide, [, { search }]]) => entriesOf(guide, search))
  )
})

NodeRuntime.runMain(
  program.pipe(
    Effect.provide(
      Layer.mergeAll(TypeScript.layer, Sessions.layer, Names.layer).pipe(Layer.provideMerge(NodeServices.layer))
    )
  )
)
