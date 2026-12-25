/** A picture as a sampler leaves it on the way: noise, out of which the large shapes come first and the details last. */

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
type Sheet = HTMLCanvasElement | OffscreenCanvas

/** Rolls numbers from 0 to 1. They start over for each picture, which nobody sees in noise. */
const rolls = (): (() => number) => {
  let state = 1
  return () => {
    state = (state * 16_807) % 2_147_483_647
    return state / 2_147_483_647
  }
}

/** Noise as large as `sheet`, on it. */
export const fillWithNoise = (context: Context, width: number, height: number): void => {
  const grain = context.createImageData(width, height)
  const roll = rolls()
  for (let index = 0; index < grain.data.length; index += 4) {
    for (let channel = 0; channel < 3; channel++) {
      // The sum of a few dice is close enough to the noise that a model starts from.
      const dice = roll() + roll() + roll() + roll()
      grain.data[index + channel] = 128 + (dice - 2) * 118
    }
    grain.data[index + 3] = 255
  }
  context.putImageData(grain, 0, 0)
}

/** Paints `picture` at `share` of its way out of the noise, from 0 to 1. `rough` is a sheet to work on. */
export const paintOnItsWay = (
  context: Context,
  {
    height,
    noise,
    picture,
    rough,
    width
  }: {
    readonly picture: CanvasImageSource
    readonly noise: Sheet
    readonly rough: Sheet
    readonly width: number
    readonly height: number
  },
  share: number
): void => {
  rough.width = Math.max(2, Math.round(width * share ** 1.7))
  rough.height = Math.max(2, Math.round((rough.width * height) / width))
  const small = rough.getContext("2d")
  if (small !== null && "drawImage" in small) {
    small.drawImage(picture, 0, 0, rough.width, rough.height)
  }
  context.imageSmoothingQuality = "high"
  context.globalAlpha = 1
  context.drawImage(rough, 0, 0, width, height)
  context.globalAlpha = (1 - share) ** 1.15
  context.drawImage(noise, 0, 0)
  context.globalAlpha = 1
}
