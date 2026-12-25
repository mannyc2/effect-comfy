/** Strings and names as TypeScript has them, quoted as its formatter does. */
import { Option, Schema, String } from "effect"
import { jsonOf } from "../value/json.ts"

const decodeText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))

/** What a string in the code says. */
export const textIn = (code: string): string => {
  const inner = String.slice(code, 1, -1)
  const json = String.startsWith(code, '"')
    ? code
    : `"${String.replaceAll(String.replaceAll(inner, "\\'", "'"), '"', '\\"')}"`
  return Option.getOrElse(decodeText(json), () => inner)
}

/** In double quotes, unless it has more of those than single ones. */
export const quotedText = (text: string): string => {
  const json = jsonOf(text)
  const count = (quote: string) => String.split(text, quote).length - 1
  if (count('"') <= count("'")) {
    return json
  }
  const inner = String.replaceAll(String.replaceAll(String.slice(json, 1, -1), "'", "\\'"), '\\"', '"')
  return `'${inner}'`
}

/** Whether it can follow a dot, or stand before a colon without quotes. */
export const isPropertyName = (name: string): boolean => /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(name)

export const keyCode = (name: string): string => (isPropertyName(name) ? name : quotedText(name))

export const memberCode = (name: string): string => (isPropertyName(name) ? `.${name}` : `[${quotedText(name)}]`)
