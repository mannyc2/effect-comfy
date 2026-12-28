import type { Matte, Picture } from "../../src/picture/Picture.ts"

// Small made-up pictures: a function says what colour each pixel has.

export type Colour = readonly [red: number, green: number, blue: number]

export const picture = (width: number, height: number, colour: (x: number, y: number) => Colour): Picture => {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let at = 0; at < width * height; at++) {
    data.set([...colour(at % width, Math.floor(at / width)), 255], at * 4)
  }
  return { width, height, data }
}

export const matte = (width: number, height: number, share: (x: number, y: number) => number): Matte => {
  const data = new Uint8Array(width * height)
  for (let at = 0; at < data.length; at++) {
    data[at] = Math.round(255 * Math.max(0, Math.min(1, share(at % width, Math.floor(at / width)))))
  }
  return { width, height, data }
}

// The same noise at the same place each time, from -1 to 1.
export const noise = (x: number, y: number, seed = 0): number => {
  const wave = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43_758.5453
  return 2 * (wave - Math.floor(wave)) - 1
}

export const plus = (colour: Colour, more: number): Colour => [colour[0] + more, colour[1] + more, colour[2] + more]
