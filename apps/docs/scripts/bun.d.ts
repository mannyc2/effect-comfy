/** What the build uses of Bun. Its types are in `@types/bun`, which the repo doesn't have. */
declare namespace Bun {
  /** Changes modules as they load. */
  const plugin: (plugin: {
    readonly name: string
    readonly setup: (build: {
      readonly onLoad: (
        which: { readonly filter: RegExp },
        load: (module: { readonly path: string }) => { readonly contents: string; readonly loader: "ts" }
      ) => void
    }) => void
  }) => void
  class Image {
    constructor(bytes: Uint8Array)
    metadata(): Promise<{ readonly width: number; readonly height: number }>
    resize(
      width: number,
      height: number,
      options: { readonly fit: "inside"; readonly withoutEnlargement: boolean }
    ): Image
    webp(options: { readonly quality: number }): Image
    bytes(): Promise<Uint8Array>
  }
}
