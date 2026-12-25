/** What another workflow is set to instead, in as few rows as there is room for. */
import { Array, Option, Record } from "effect"
import type { Difference } from "../../data/Collection.ts"

export interface Row {
  readonly name: string
  readonly from: string
  readonly to: string
}

const names: Record.ReadonlyRecord<string, string> = {
  model: "model",
  steps: "steps",
  guidance: "cfg",
  sampler: "sampler_name",
  scheduler: "scheduler",
  frames: "frames"
}

const most = 4

const sizeOf = (width: Difference["from"], height: Difference["from"]): Difference["from"] =>
  width === undefined || height === undefined ? undefined : `${width} \u{d7} ${height}`

/** The two sides of a picture are one row. */
export const rowsOf = (differences: ReadonlyArray<Difference>): ReadonlyArray<Row> => {
  const of = (setting: string) => Array.findFirst(differences, (each) => each.setting === setting)
  const row = (name: string, from: Difference["from"], to: Difference["to"]): Row => ({
    name,
    from: `${from ?? "none"}`,
    to: `${to ?? "none"}`
  })
  const single = Array.getSomes(
    Array.map(Record.toEntries(names), ([setting, name]) => Option.map(of(setting), ({ from, to }) => row(name, from, to)))
  )
  const size = Option.map(Option.all([of("width"), of("height")]), ([width, height]) =>
    row("size", sizeOf(width.from, height.from), sizeOf(width.to, height.to))
  )
  return Array.take([...single, ...Array.fromOption(size)], most)
}
