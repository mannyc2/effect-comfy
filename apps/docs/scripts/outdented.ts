/** Code that is inside a function which isn't shown, as it would be outside of it. */
import { Array, String } from "effect"
import type { Code, Line } from "../src/data/Doc.ts"

const inner = "  "

export const outdented = ({ lines, source, ...rest }: Code): Code => ({
  ...rest,
  source: Array.join(
    Array.map(String.split(source, "\n"), (line) =>
      String.startsWith(line, inner) ? String.slice(line, inner.length) : line
    ),
    "\n"
  ),
  lines: Array.map(lines, (line): Line => {
    const [first, ...others] = line
    return first !== undefined && String.startsWith(first.text, inner)
      ? [{ ...first, text: String.slice(first.text, inner.length) }, ...others]
      : line
  })
})
