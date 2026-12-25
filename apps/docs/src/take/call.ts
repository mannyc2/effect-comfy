/** How a program calls the function of a workflow, and all of a program that does nothing else. */
import { Array, Predicate, String } from "effect"
import type { Code } from "../data/Doc.ts"
import { linesOf } from "../engine/tokens.ts"
import { literal, type Picked } from "./fn.ts"
import { kebabCase } from "./names.ts"
import type { Media, Offer } from "./offers.ts"
import { callCode, concat, type Piece, plain } from "./print.ts"
import { type Entry, Layout } from "./program.ts"

const width = 76

const endings: Readonly<Record<Media, string>> = { image: "png", video: "mp4", audio: "mp3", model: "glb" }

/** What a file of someone's own could be called, for an example. */
export const fileFor = ({ name, offer }: Picked): string => {
  const media = offer.media ?? "image"
  return name === media || name === "mesh" ? `me.${endings[media]}` : `${kebabCase(name)}.${endings[media]}`
}

const text = (value: string) => Layout.Atom({ text: value, kind: "name", about: {} })
const entry = (name: string, value: Layout): Entry => ({ name, input: undefined, value })

const kindOf = ({ value }: Offer) =>
  Predicate.isString(value) ? "text" : Predicate.isBoolean(value) ? "boolean" : "number"

/** A statement that calls something with one object. */
const statement = (start: string, fields: ReadonlyArray<Entry>, indent: number): Piece => {
  const line = `${String.repeat(" ", indent)}${start}`
  return callCode(
    { piece: plain(line), column: line.length, indent },
    fields.length === 0 ? [] : [Layout.Entries({ entries: fields })],
    width
  )
}

const upload = (pick: Picked, indent: number): Piece => {
  const file = literal(fileFor(pick))
  const line = `${String.repeat(" ", indent)}const ${pick.name} = yield* comfy`
  return callCode(
    { piece: plain(line), column: line.length, indent },
    [
      text('"UploadImage"'),
      Layout.Entries({
        entries: [
          entry("image", text(`yield* fs.readFile(${file})`)),
          entry("filename", text(file)),
          // ComfyUI looks for them there.
          ...(pick.offer.media === "model" ? [entry("subfolder", text('"3d"'))] : [])
        ]
      })
    ],
    width
  )
}

const call = (name: string, picked: ReadonlyArray<Picked>, indent: number): Piece =>
  statement(
    `const { workflow } = ${name}`,
    Array.map(picked, ({ name: called, offer }) =>
      entry(
        called,
        offer.media === undefined
          ? Layout.Atom({ text: literal(offer.value), kind: kindOf(offer), about: { input: offer.id } })
          : Layout.Atom({ text: `ComfySchema.filePath(${called})`, kind: "name", about: { input: offer.id } })
      )
    ),
    indent
  )

const lined = (pieces: ReadonlyArray<Piece>): Piece => concat(Array.flatMap(pieces, (piece) => [piece, plain("\n")]))

const steps = (name: string, picked: ReadonlyArray<Picked>, indent: number) => [
  ...Array.map(
    Array.filter(picked, ({ offer }) => offer.media !== undefined),
    (pick) => upload(pick, indent)
  ),
  call(name, picked, indent)
]

const codeOf = ({ marks, text: source }: Piece): Code => ({ source, lines: linesOf(source, marks) })

/** The call, with the workflow's own values in it. A file is sent first. */
export const callOf = (name: string, picked: ReadonlyArray<Picked>): Code => {
  const { marks, text: source } = lined(steps(name, picked, 0))
  return codeOf({ marks, text: String.trimEnd(source) })
}

/** A program that calls it, runs the workflow and saves what that makes. */
export const programOf = (name: string, picked: ReadonlyArray<Picked>): Code =>
  codeOf(
    concat([
      plain(`import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Effect, FileSystem, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { ${name} } from "./${name}.ts"

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem

`),
      lined(steps(name, picked, 2)),
      plain(`  const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow }))
  for (const file of ComfySchema.filesOf(outputs, { type: "output" })) {
    yield* fs.writeFile(file.filename, yield* comfy("GetImage", file))
  }
})

const Comfy = ComfyClient.layer({
  baseUrl: new URL("http://127.0.0.1:8188")
}).pipe(
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ])
)

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)`)
    ])
  )
