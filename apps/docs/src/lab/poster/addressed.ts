/** A drawing holds the bytes of the pictures in it. Here they are the page's own again, by their address. */
import { Array, Predicate, String } from "effect"
import { Scene } from "effect-diagram"

/** The picture of a file that someone opened stays as it is: a drawing takes no `blob:` address. */
export const addressed = (scene: Scene.Scene, href: string): Scene.Scene =>
  String.startsWith(href, "blob:")
    ? scene
    : Scene.modify(scene, ({ marks }) => ({
        marks: Array.map(marks, (mark) =>
          Predicate.isTagged(mark, "Image") && String.startsWith(mark.href, "data:image/") ? { ...mark, href } : mark
        )
      }))
