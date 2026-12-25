/** Text as a terminal shows it, without the codes that color it there. */
import { String } from "effect"

// oxlint-disable-next-line no-control-regex -- each of these codes starts with a control character
const colors = /\u{1b}\[[\d;]*m/gu

export const plain = (text: string): string => String.replaceAll(text, colors, "")
