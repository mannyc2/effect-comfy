/** A recipe's picture. There are three sizes of each, and the browser takes the one it needs. */
import type { Html } from "effect/ui/html"
import type { Recipe } from "../data/Collection.ts"

const sources = (id: string, longest: number): string =>
  `/collection/${id}-tiny.webp 112w, /collection/${id}.webp 320w, /collection/${id}-large.webp ${longest}w`

export const Shot = <M>(
  h: Html.H<M>,
  { id, picture }: Pick<Recipe, "id" | "picture">,
  options: { readonly sizes: string; readonly alt?: string }
) =>
  h.img.class("shot-picture").attrs({
    src: `/collection/${id}.webp`,
    srcset: sources(id, 960),
    sizes: options.sizes,
    alt: options.alt ?? "",
    width: `${picture.width}`,
    height: `${picture.height}`,
    decoding: "async"
  })
