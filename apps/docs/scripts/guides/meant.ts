/** Which lines of a program a piece of code in the words beside it is about. */
import { Array, Option, String } from "effect"

const isWord = (text: string) => /[\w$]/.test(text)

/** A name on its own, not the end or the start of another. */
const isAt = (line: string, code: string, at: number): boolean => {
  const before = String.slice(line, Math.max(at - 1, 0), at)
  const after = String.slice(line, at + code.length, at + code.length + 1)
  return !(isWord(String.takeLeft(code, 1)) && isWord(before)) && !(isWord(String.takeRight(code, 1)) && isWord(after))
}

const has = (line: string, code: string, from = 0): boolean =>
  Option.exists(String.indexOf(line, code, from), (at) => isAt(line, code, at) || has(line, code, at + 1))

/** Those among the new lines, if it is in one of them, or else its first place. */
export const linesOfCode = (
  lines: ReadonlyArray<string>,
  lit: ReadonlyArray<number>,
  code: string
): ReadonlyArray<number> => {
  const all = Array.filter(
    Array.map(lines, (_, index) => index),
    (index) => has(lines[index] ?? "", code)
  )
  const isImport = (index: number) => String.startsWith(lines[index] ?? "", "import ")
  const inLit = Array.filter(all, (index) => Array.contains(lit, index))
  const outside = Array.filter(all, (index) => !isImport(index))
  return inLit.length > 0 ? inLit : Array.take(outside.length > 0 ? outside : all, 1)
}
