/**
 * Putting a try back into the photo, so that only the part changes.
 *
 * @since 0.0.0
 */
import type { Matte, Picture } from "./Picture.ts"
import { evened } from "./shift.ts"
import { recoloured } from "./surface.ts"

/**
 * A try to lay into the photo. All three are of one size: the region the model
 * saw, at the photo's own size.
 *
 * @since 0.0.0
 * @category models
 */
export interface Laying {
  readonly photo: Picture
  readonly tried: Picture
  readonly matte: Matte
  /**
   * Whose surface the part gets. `"photo"` is for a change of colour alone: grain
   * and stitching stay the photo's own, and only colour and shading come from the
   * try. `"try"` takes the part as the model drew it.
   */
  readonly surface: "photo" | "try"
  /** Whether to take off the shift in colour that the model left everywhere. */
  readonly match: boolean
}

/**
 * The photo with the part taken from the try. Where the matte is 0 every byte is the
 * photo's own.
 *
 * @since 0.0.0
 * @category pictures
 */
export const lay = ({ match, matte, photo, surface, tried }: Laying): Picture => {
  const part = match ? evened(photo, tried, matte) : tried
  return surface === "photo" ? recoloured(photo, part, matte) : pasted(photo, part, matte)
}

// How much sooner the try takes over than the matte says. A pixel at the edge that is
// half the part's shows half of the old colour in the photo, and half of the new one in
// the try, which is what it should be. Mixing the two evenly would leave a rim of the
// old colour, so the photo only comes back where next to nothing of the part is left.
const SOONER = 3

const pasted = (photo: Picture, part: Picture, matte: Matte): Picture => {
  const data = new Uint8ClampedArray(photo.data)
  for (let at = 0; at < matte.data.length; at++) {
    const share = Math.min(1, (SOONER * matte.data[at]!) / 255)
    if (share > 0) {
      // Where the photo is transparent it has no colour to give: a cut-out gets all of its new surroundings.
      const own = photo.data[at * 4 + 3]! * (1 - share)
      const drawn = part.data[at * 4 + 3]! * share
      const alpha = own + drawn
      if (alpha > 0) {
        for (let to = at * 4; to < at * 4 + 3; to++) {
          data[to] = (photo.data[to]! * own + part.data[to]! * drawn) / alpha
        }
      }
      data[at * 4 + 3] = alpha
    }
  }
  return { width: photo.width, height: photo.height, data }
}
