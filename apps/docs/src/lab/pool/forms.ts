/**
 * The figure is drawn in one of two forms. Time runs to the right over three
 * lanes, or down three columns where the page is narrow. The page puts names
 * and buttons over the drawing, in the room it leaves for them.
 */
export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
export interface Shape {
  readonly form: string
  readonly width: number
  readonly height: number
  readonly isAcross: boolean
  readonly program: Box
  /** The program's pictures: so many side by side. */
  readonly slots: {
    readonly x: number
    readonly y: number
    readonly columns: number
    readonly width: number
    readonly height: number
    readonly gap: number
  }
  /** Where time runs. */
  readonly time: { readonly start: number; readonly size: number }
  /** Each server's band, from its name to its last picture, and how many of its pixels across a picture takes. */
  readonly bands: { readonly start: number; readonly size: number; readonly gap: number; readonly from: number }
  readonly picture: number
  readonly text: number
}

export const forms = {
  wide: {
    form: "wide",
    width: 1240,
    height: 392,
    isAcross: true,
    program: { x: 0, y: 0, width: 1240, height: 70 },
    slots: { x: 200, y: 6, columns: 12, width: 78, height: 58, gap: 8.9 },
    time: { start: 200, size: 1034 },
    bands: { start: 100, size: 82, gap: 8, from: 48 },
    picture: 54,
    text: 13
  },
  narrow: {
    form: "narrow",
    width: 350,
    height: 754,
    isAcross: false,
    program: { x: 0, y: 0, width: 350, height: 128 },
    slots: { x: 7, y: 28, columns: 6, width: 50, height: 43, gap: 7.2 },
    time: { start: 258, size: 482 },
    bands: { start: 26, size: 102, gap: 9, from: 164 },
    picture: 52,
    text: 11.5
  }
} as const satisfies Record<string, Shape>
export type Form = keyof typeof forms

/** The room for a server's name and its button. */
export const headOf = ({ bands: { from, gap, size, start }, isAcross, time }: Shape, server: number): Box => {
  const across = start + server * (size + gap)
  return isAcross
    ? { x: from, y: across, width: time.start - from, height: size }
    : { x: across, y: from, width: size, height: time.start - from }
}
