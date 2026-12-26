/** The small picture on each size. */
import type { Html } from "effect/ui/html"
import type { SizeName } from "./Settings.ts"

const shapes: Readonly<Record<SizeName, readonly [width: number, height: number]>> = {
  fit: [28, 18],
  og: [38, 20],
  square: [22, 22],
  landscape: [39, 22],
  vertical: [13, 23]
}

export const SizeArt = <M>(h: Html.H<M>, value: SizeName) => {
  const [width, height] = shapes[value]
  return h.svg.attrs({ viewBox: "0 0 44 26", width: "44", height: "26" }).children(
    h.rect.class("art-shape", value === "fit" && "art-loose").attrs({
      x: `${(44 - width) / 2}`,
      y: `${(26 - height) / 2}`,
      width: `${width}`,
      height: `${height}`,
      rx: "2"
    })
  )
}
