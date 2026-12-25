/** A guide as Markdown, for who reads it without a browser. It is at the page's address with `.md` after it. */
import { Array, String } from "effect"
import { Exhibit, type Guide, type Step, Turn } from "../../src/guides/Guide.ts"
import type { Line } from "../../src/data/Doc.ts"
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

/** Code under the name of the file that it is in. */
const file = (name: string, source: string): string =>
  `\`${name}\`:\n\n${fenced(String.endsWith(name, ".json") ? "json" : "ts", String.trimEnd(source))}`

const turn = (each: Turn): string =>
  Turn.match(each, {
    Asked: ({ line, output }) =>
      joined([fenced("sh", plain(line)), output.length > 0 ? `It prints:\n\n${fenced("", lines(output))}` : ""]),
    Opened: ({ file: name, lines: all }) => file(name, lines(all))
  })

const exhibit = (shown: Exhibit): string =>
  Exhibit.match(shown, {
    Program: ({ program }) => file(program.file, program.code.source),
    Terminal: ({ turns }) => joined(Array.map(turns, (each) => turn(each))),
    Samples: ({ samples }) => joined(Array.map(samples, ({ source }) => fenced("ts", String.trimEnd(source)))),
    // Pictures, for the most part, and the step that made them has the program.
    Result: () => "",
    WebPage: () => ""
  })

const step = ({ exhibit: shown, title, troubles = [], words }: Step): string =>
  joined([
    `## ${title}`,
    textOf(words, { link: (to) => link(to) }),
    joined(
      Array.map(troubles, ({ problem, words: answer }) => {
        const text = textOf(answer, { link: (to) => link(to) })
        return `- **${textOf(problem, { link: (to) => link(to) })}.** ${hanging(text, 2)}`
      }),
      "\n"
    ),
    shown === undefined ? "" : exhibit(shown)
  ])

const address = (id: string): string => link(DocsRoute.Guide.href({ params: { id } }))

/** A list of guides, each with what it is for. */
export const guideList = (guides: ReadonlyArray<Pick<Guide, "id" | "title" | "summary">>): string =>
  joined(
    Array.map(guides, ({ id, summary, title }) => `- [${title}](${address(id)}): ${summary}`),
    "\n"
  )

/** One guide, with the others to go on with. */
export const guideText = ({ intro, next, steps, summary, title }: Guide, all: ReadonlyArray<Guide>): string => {
  const following = Array.getSomes(Array.map(next, (id) => Array.findFirst(all, (each) => each.id === id)))
  return `${joined([
    `# ${title}`,
    summary,
    textOf(intro, { link: (to) => link(to) }),
    ...Array.map(steps, (each) => step(each)),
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
