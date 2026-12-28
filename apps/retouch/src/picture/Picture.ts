/**
 * The pictures the app works on, as plain arrays of pixels, so that the same
 * code runs in a page, in a worker and in a test.
 *
 * @since 0.0.0
 */

/**
 * 8-bit RGBA, row by row, as a canvas's `ImageData` holds it.
 *
 * @since 0.0.0
 * @category models
 */
export interface Picture {
  readonly width: number
  readonly height: number
  readonly data: Uint8ClampedArray
}

/**
 * How much of each pixel belongs to the part: 0 outside it, 255 inside, and
 * between at its edge.
 *
 * @since 0.0.0
 * @category models
 */
export interface Matte {
  readonly width: number
  readonly height: number
  readonly data: Uint8Array
}

/**
 * A rectangle of whole pixels in a picture.
 *
 * @since 0.0.0
 * @category models
 */
export interface Region {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * What a person did with the pointer, in the pixels of the picture they
 * pointed at.
 *
 * - `tap`: "this thing".
 * - `rub`: "what I rub over", with a brush wider than thin things such as laces.
 * - `loop`: "what is inside this line".
 *
 * `take` is false when it takes something away from the part again.
 *
 * @since 0.0.0
 * @category models
 */
export interface Gesture {
  readonly kind: "tap" | "rub" | "loop"
  readonly take: boolean
  readonly points: ReadonlyArray<readonly [x: number, y: number]>
  readonly radius: number
}

/**
 * A place in a picture where something differs: its bounds, how many pixels
 * differ there, and by how much on average (0 to 255).
 *
 * @since 0.0.0
 * @category models
 */
export interface Spot extends Region {
  readonly pixels: number
  readonly strength: number
}
