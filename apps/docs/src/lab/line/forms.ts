/**
 * A record is drawn at one of two widths. The devices over it stand where its
 * participants would, and are as wide. `heads` is how far down those reach.
 */
export const forms = {
  wide: { width: 760, device: 212, margin: 32, heads: 72 },
  narrow: { width: 356, device: 150, margin: 16, heads: 56 }
} as const
export type Form = keyof typeof forms
