/**
 * What the page can ask of its worker, which holds every pixel: the page itself
 * knows only facts about them, and small pictures to show.
 *
 * @since 0.0.0
 */
import type { Effect } from "effect"
import type { Outside } from "../picture/measure.ts"
import type { Gesture, Region, Spot } from "../picture/Picture.ts"

/**
 * The grey, from 0 to 255, of all that is as it was, in a picture that shows only
 * what changed.
 *
 * @since 0.0.0
 * @category constants
 */
export const SAME = 158

/**
 * The photo as it is now, to draw on the page.
 *
 * @since 0.0.0
 * @category models
 */
export interface Opened {
  readonly width: number
  readonly height: number
  readonly view: ImageBitmap
}

/**
 * The part that was pointed at.
 *
 * - `box`: where it is in the photo.
 * - `around`: whether it stays as it is, and everything around it changes.
 * - `share`: how much of the photo it covers, from 0 to 1.
 * - `outline`: its edge as closed lines, each a flat list of x and y in the photo's pixels.
 * - `region`: what the model will get to see.
 * - `softer`: how many times larger the region is than the model can draw it. 1 when it draws every pixel.
 *
 * @since 0.0.0
 * @category models
 */
export interface Pointed {
  readonly box: Region
  readonly around: boolean
  readonly share: number
  readonly outline: ReadonlyArray<ReadonlyArray<number>>
  readonly region: Region
  readonly softer: number
  readonly color: string
}

/**
 * What the model is sent, as PNG files: the region of the photo, and where it
 * may paint.
 *
 * @since 0.0.0
 * @category models
 */
export interface Inputs {
  /** For the names of the files. It is the same for every try at one part, so that ComfyUI reads them only once. */
  readonly name: string
  readonly picture: Uint8Array
  readonly mask: Uint8Array
  readonly width: number
  readonly height: number
}

/**
 * A try laid into the photo, and what it changed.
 *
 * - `patch`: the region of the photo with the part from the try.
 * - `changed`: the same, grey wherever it is the photo's own.
 * - `around`: what became of the pixels that the person neither marked nor let in.
 * - `elsewhere`: places outside the part that the model redrew too. They are not in the photo.
 * - `moved`: places in the part where the surface is not the product's own any more, for a change of colour.
 * - `seam`: where the edge of the part shows, if it does.
 *
 * @since 0.0.0
 * @category models
 */
export interface Laid {
  readonly patch: ImageBitmap
  readonly changed: ImageBitmap
  readonly around: Outside
  readonly elsewhere: ReadonlyArray<Spot>
  readonly same: number
  readonly moved: ReadonlyArray<Spot>
  readonly seam: Spot | null
}

/**
 * How the part of a try goes into the photo: with the photo's own surface, for
 * a change of colour, or as the model drew it.
 *
 * @since 0.0.0
 * @category models
 */
export type Surface = "photo" | "try"

/**
 * The finished file, and what is in it when it is opened again: `own` of its
 * `pixels` are the first photo's, and `different` are not what the page shows, by
 * `most` levels of 255 at the most.
 *
 * @since 0.0.0
 * @category models
 */
export interface Saved {
  readonly file: Blob
  readonly pixels: number
  readonly own: number
  readonly different: number
  readonly most: number
}

/**
 * The worker's side of each question.
 *
 * @since 0.0.0
 * @category models
 */
export interface Bench {
  /** Opens a photo, forgetting any other. `reduced` says whether it has more colours than are kept. */
  readonly open: (file: Blob) => Effect.Effect<Opened & { readonly reduced: boolean }>
  /**
   * The part that some gestures take, or null when they take nothing. With `around`, the part is what stays, and
   * everything around it changes.
   */
  readonly point: (gestures: ReadonlyArray<Gesture>, pixels: number, around: boolean) => Effect.Effect<Pointed | null>
  /**
   * What to send the model for the part pointed at last, for the try `id`. `transparent` puts the mask into the
   * picture's alpha.
   */
  readonly inputs: (id: string, options: { readonly transparent: boolean }) => Effect.Effect<Inputs>
  /** Lays a finished picture into the photo, at the part that its inputs were for. */
  readonly lay: (id: string, picture: Uint8Array, surface: Surface) => Effect.Effect<Laid>
  /** Lays a try in again, another way. */
  readonly again: (id: string, surface: Surface, letIn: ReadonlyArray<Region>) => Effect.Effect<Laid>
  /** Makes a try the photo. */
  readonly keep: (id: string, version: number) => Effect.Effect<Opened>
  /** Shows an earlier version again. */
  readonly show: (version: number) => Effect.Effect<Opened>
  /** Lets go of tries that nobody can come back to. */
  readonly forget: (ids: ReadonlyArray<string>) => Effect.Effect<void>
  /** The photo as it is now as a file, or as it would be with the try `id` in it. */
  readonly save: (type: "image/png" | "image/jpeg", id: string | null) => Effect.Effect<Saved>
}
