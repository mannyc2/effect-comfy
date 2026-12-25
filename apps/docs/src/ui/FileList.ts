/** Files that someone needs, under the folders they go in. */
import { Array, pipe, String } from "effect"
import type { Html } from "effect/ui/html"

export interface ListedFile {
  readonly name: string
  /** Where it goes, such as `models/checkpoints`. */
  readonly folder?: string | undefined
  /** Where to get it. */
  readonly href?: string | undefined
  /** How large it is, or another fact that fits beside its name. */
  readonly note?: string | undefined
  /** What it is for, or how it is, in a sentence. */
  readonly says?: string | undefined
  /** Colors that sentence: `good` where the file is there, `wrong` where it is missing. */
  readonly tone?: "good" | "wrong" | undefined
}

/** A name without room breaks after a dot, a dash or a low line, as long as that is enough. */
const Name = <M>(h: Html.H<M>, name: string) =>
  Array.flatMap(String.split(name, /(?<=[._/-])/), (piece, index) => (index === 0 ? [piece] : [h.wbr, piece]))

export const FileList = <M>(h: Html.H<M>, files: ReadonlyArray<ListedFile>) =>
  h.div.class("filelist").children(
    Array.map(
      // The folders in the order in which the files name them.
      pipe(
        files,
        Array.map(({ folder }) => folder ?? ""),
        Array.dedupe
      ),
      (folder) =>
        h.section.key(folder).children(
          folder !== "" && h.h3.class("filelist-folder").children(folder),
          h.ul.children(
            Array.map(
              Array.filter(files, (file) => (file.folder ?? "") === folder),
              ({ href, name, note, says, tone }) =>
                h.li
                  .key(name)
                  .class("filelist-file")
                  .children(
                    href === undefined
                      ? h.span.class("filelist-name").children(...Name(h, name))
                      : // Without a label, Chromium reads a space at each place where the name may break.
                        h.a
                          .class("filelist-name")
                          .attrs({ href, "aria-label": name })
                          .children(...Name(h, name)),
                    note !== undefined && h.span.class("filelist-note").children(note),
                    says !== undefined &&
                      h.span.class("filelist-says", tone !== undefined && `is-${tone}`).children(says)
                  )
            )
          )
        )
    )
  )
