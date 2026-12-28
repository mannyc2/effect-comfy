/** A guide as Markdown, for who reads it without a browser. It is at the page's address with `.md` after it. */
import { Array, Option, Predicate, Record, String } from "effect"
import type { Markdown } from "effect/ui/html"
import { Exhibit, type Guide, type Step, Turn } from "../../src/guides/Guide.ts"
import type { Line } from "../../src/data/Doc.ts"
import { Beside, Seen } from "../../src/program/Output.ts"
import { DocsRoute } from "../../src/routes.ts"
import { fenced, hanging, textOf } from "../reference/markdown/document.ts"
import { link } from "../reference/markdown/pages.ts"

const joined = (parts: ReadonlyArray<string>, between = "\n\n"): string =>
  Array.join(
    Array.filter(parts, (part) => String.isNonEmpty(part)),
    between
  )

const plain = (line: Line): string =>
  Array.join(
    Array.map(line, ({ text }) => text),
    ""
  )
const lines = (all: ReadonlyArray<Line>): string =>
  Array.join(
    Array.map(all, (line) => plain(line)),
    "\n"
  )

/** Code under the name of the file that it is in, whose ending says what it is. */
const file = (name: string, source: string): string =>
  `\`${name}\`:\n\n${fenced(String.replace(name, /^.*\./, ""), String.trimEnd(source))}`

const turn = (each: Turn): string =>
  Turn.match(each, {
    Asked: ({ line, output }) =>
      joined([fenced("sh", plain(line)), output.length > 0 ? `It prints:\n\n${fenced("", lines(output))}` : ""]),
    Opened: ({ file: name, lines: all }) => file(name, lines(all))
  })

const beside = Beside.match({
  Code: ({ code, name }) => file(name, code.source),
  Picture: ({ href, name }) => `\`${name}\` is [this picture](${href}).`
})

const seen = Seen.match({
  Field: ({ value }) => `a field with "${value}"`,
  Button: ({ text }) => `a button "${text}"`,
  Bar: ({ value = 0 }) => `a bar at ${Math.round(value * 100)}%`,
  Words: ({ text }) => (text === "" ? "" : `the words "${text}"`),
  Picture: ({ href }) => (href === undefined ? "" : `[the picture](${href})`)
})

const exhibit = (shown: Exhibit, others: ReadonlyArray<Beside>): string =>
  Exhibit.match(shown, {
    Program: ({ program }) =>
      joined([file(program.file, program.code.source), ...Array.map(others, (each) => beside(each))]),
    Terminal: ({ turns }) => joined(Array.map(turns, (each) => turn(each))),
    Samples: ({ samples }) => joined(Array.map(samples, ({ source }) => fenced("ts", String.trimEnd(source)))),
    WebPage: ({ page: { address, after } }) =>
      `In the end the page at \`${address}\` has ${joined(
        Array.map(after, (each) => seen(each)),
        ", "
      )}.`,
    Result: ({ command, pictures, printed }) => {
      const saved = Array.map(
        Array.filter(pictures, ({ name }) => name !== ""),
        ({ name }) => `\`${name}\``
      )
      return joined([
        turn(Turn.cases.Asked.make({ line: command, output: Array.map(printed, ({ text }) => [{ text }]) })),
        saved.length > 0 ? `It saves ${Array.join(saved, ", ")}.` : ""
      ])
    }
  })

/** The files beside each step's program that no step before it showed, or that are no longer as they were there. */
const othersOf = (steps: ReadonlyArray<Step>): ReadonlyArray<ReadonlyArray<Beside>> => {
  const [, all] = Array.mapAccum(steps, Record.empty<string, string>(), (before, { exhibit: shown }) => {
    if (shown === undefined || !Exhibit.guards.Program(shown)) {
      return [before, []]
    }
    const { code, file: name, files = [] } = shown.program
    const now = Record.fromIterableWith(files, (each) => [each.name, beside(each)])
    const others = Array.filter(files, (each) => !Option.contains(Record.get(before, each.name), beside(each)))
    return [{ ...before, ...now, [name]: file(name, code.source) }, others]
  })
  return all
}

/** Words with their code as the page shows it, without what is only there for the compiler. */
const asShown = ({ blocks }: Markdown.Document, code: Guide["code"]): Markdown.Document => ({
  blocks: Array.map(blocks, (block) =>
    Predicate.isTagged(block, "CodeBlock")
      ? {
          ...block,
          value: Option.match(Record.get(code, block.value), {
            onNone: () => block.value,
            onSome: ({ source }) => source
          })
        }
      : block
  )
})

const step = (
  { exhibit: shown, title, troubles = [], words }: Step,
  others: ReadonlyArray<Beside>,
  code: Guide["code"]
): string =>
  joined([
    `## ${title}`,
    textOf(asShown(words, code), { link: (to) => link(to) }),
    joined(
      Array.map(troubles, ({ problem, words: answer }) => {
        const text = textOf(answer, { link: (to) => link(to) })
        return `- **${textOf(problem, { link: (to) => link(to) })}.** ${hanging(text, 2)}`
      }),
      "\n"
    ),
    shown === undefined ? "" : exhibit(shown, others)
  ])

const address = (id: string): string => link(DocsRoute.Guide.href({ params: { id } }))

/** A list of guides, each with what it is for. */
export const guideList = (guides: ReadonlyArray<Pick<Guide, "id" | "title" | "summary">>): string =>
  joined(
    Array.map(guides, ({ id, summary, title }) => `- [${title}](${address(id)}): ${summary}`),
    "\n"
  )

/** One guide, with the others to go on with. */
export const guideText = (
  { code, id, intro, next, opening, steps, summary, title }: Guide,
  all: ReadonlyArray<Guide>
): string => {
  const following = Array.getSomes(Array.map(next, (after) => Array.findFirst(all, (each) => each.id === after)))
  return `${joined([
    `# ${title}`,
    summary,
    // The words are written for the page, so they speak of what one sees there.
    `[The page of this guide](${DocsRoute.Guide.href({ params: { id } })}) runs its programs, and shows a timeline of each run.`,
    textOf(intro, { link: (to) => link(to) }),
    opening === undefined
      ? ""
      : `${Exhibit.guards.WebPage(opening) ? "" : "A run looks like this:\n\n"}${exhibit(opening, [])}`,
    ...Array.zipWith(steps, othersOf(steps), (each, others) => step(each, others, code)),
    following.length > 0 ? `## Go on with\n\n${guideList(following)}` : ""
  ])}\n`
}

/** What there is on the site, for an agent that comes to it first: https://llmstxt.org. */
export const siteText = (guides: ReadonlyArray<Guide>): string =>
  `${joined([
    "# effect-comfy",
    "> A TypeScript client for ComfyUI, built on Effect 4: run saved workflows, write new ones with types, and follow each run to its pictures.",
    "The library is `effect-comfy` on npm, and the command `comfy` comes with `effect-comfy-cli`. It needs Effect 4, whose API is not that of Effect 3. Every page here is Markdown.",
    `## Guides\n\n${guideList(guides)}`,
    `## Reference\n\n${joined(
      [
        `- [All exports](${link(DocsRoute.Reference.href())}): every module by the entry point that it is imported from, with a link to its page.`,
        `- [Errors](${link(DocsRoute.Errors.href())}): what each carries, which calls give it and how to answer it.`,
        `- [Layers](${link(DocsRoute.Layers.href())}): every service, the layers that give it and what those need.`,
        `- [The comfy command](${link(DocsRoute.Commands.href())}): every command with its flags.`
      ],
      "\n"
    )}`
  ])}\n`
