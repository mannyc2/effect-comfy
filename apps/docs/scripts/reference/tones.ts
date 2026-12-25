/** Gives the name of an error its own look wherever a type or an example has it, so that it is found at a glance. */
import { Array, Predicate, Record } from "effect"
import type { Code, Line } from "../../src/data/Doc.ts"
import type { Call, Channels, Field, Fields } from "../../src/reference/Data.ts"

export const makeTones = (isError: (to: string) => boolean) => {
  const line = (tokens: Line): Line =>
    Array.map(tokens, (token) =>
      token.to !== undefined && isError(token.to) ? { ...token, kind: "e" as const } : token
    )

  const code = (source: Code): Code => ({ ...source, lines: Array.map(source.lines, (each) => line(each)) })

  const channels = (each: Channels): Channels =>
    Predicate.isTagged(each, "Layer") ? each : { ...each, gives: line(each.gives) }

  const field = (each: Field): Field => ({
    ...each,
    type: line(each.type),
    ...(each.channels === undefined ? {} : { channels: channels(each.channels) })
  })

  const fields = (group: Fields): Fields => ({
    ...group,
    ...(group.type === undefined ? {} : { type: line(group.type) }),
    fields: Array.map(group.fields, (each) => field(each))
  })

  const call = ({ answer, code: written, command, destroys, printed, reads, tool }: Call): Call => ({
    code: code(written),
    reads,
    destroys,
    ...Record.map(
      Record.filter({ answer, command, printed, tool }, (each) => each !== undefined),
      (each) => code(each)
    )
  })

  return { line, code, channels, fields, call }
}
export type Tones = ReturnType<typeof makeTones>
