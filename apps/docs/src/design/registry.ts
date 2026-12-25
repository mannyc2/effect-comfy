/** Every component of the kit, by what someone does with it. */
import { Array, Record } from "effect"
import { AsTextDemo } from "../ui/AsText.demo.ts"
import { BarsDemo } from "../ui/Bars.demo.ts"
import { BusyDemo } from "../ui/Busy.demo.ts"
import { ButtonDemo } from "../ui/Button.demo.ts"
import { CableDemo } from "../ui/Cable.demo.ts"
import { ChoiceDemo } from "../ui/Choice.demo.ts"
import { CopyButtonDemo } from "../ui/CopyButton.demo.ts"
import { FileListDemo } from "../ui/FileList.demo.ts"
import { FoldDemo } from "../ui/Fold.demo.ts"
import { GoesDemo } from "../ui/Goes.demo.ts"
import { HeadingDemo } from "../ui/Heading.demo.ts"
import { IconDemo } from "../ui/Icon.demo.ts"
import { IconButtonDemo } from "../ui/IconButton.demo.ts"
import { NothingDemo } from "../ui/Nothing.demo.ts"
import { NoticeDemo } from "../ui/Notice.demo.ts"
import { NumberBoxDemo } from "../ui/NumberBox.demo.ts"
import { OnOffDemo } from "../ui/OnOff.demo.ts"
import { PeekDemo } from "../ui/Peek.demo.ts"
import { PickDemo } from "../ui/Pick.demo.ts"
import { ProseDemo } from "../ui/Prose.demo.ts"
import { RowDemo } from "../ui/Row.demo.ts"
import { SampleDemo } from "../ui/Sample.demo.ts"
import { SearchFieldDemo } from "../ui/SearchField.demo.ts"
import { SegmentsDemo } from "../ui/Segments.demo.ts"
import { SheetDemo } from "../ui/Sheet.demo.ts"
import { TabsDemo } from "../ui/Tabs.demo.ts"
import { TextBoxDemo } from "../ui/TextBox.demo.ts"
import { TextFieldDemo } from "../ui/TextField.demo.ts"
import { TipsDemo } from "../ui/Tips.demo.ts"
import { WaysDemo } from "../ui/Ways.demo.ts"
import { type Demo, idOf } from "./demo.ts"

export interface Family {
  /** What someone does with its components. */
  readonly title: string
  /** Which of them to take when. */
  readonly which: ReadonlyArray<readonly [when: string, take: string]>
  readonly demos: ReadonlyArray<Demo>
}

export const families: ReadonlyArray<Family> = [
  {
    title: "Press",
    which: [
      ["It is what the view is for", "One `Button`, solid"],
      ["It is one of the other things to do", "`Button`, outline or quiet"],
      ["It leads to another page", "A link, or a `ButtonLink` where it is what the view is for"],
      ["All of a card leads there", "`Goes`, after its name"],
      ["There is room for an icon only", "`IconButton`"],
      ["It puts text on the clipboard", "`CopyButton`"],
      ["It hands the whole page to an agent", "`AsText`"]
    ],
    demos: [ButtonDemo, GoesDemo, IconButtonDemo, CopyButtonDemo, AsTextDemo]
  },
  {
    title: "Choose",
    which: [
      ["Two to four ways to see the same thing", "`Segments`"],
      ["Up to a dozen, seen when someone asks", "`Choice`"],
      ["Many, found by name", "`Pick`"],
      ["Two to five that need a line each to weigh", "`Ways`"],
      ["Something is so, or it isn’t", "`OnOff`"],
      ["A value that others have used", "`Bars`"]
    ],
    demos: [SegmentsDemo, ChoiceDemo, PickDemo, WaysDemo, OnOffDemo, BarsDemo]
  },
  {
    title: "Type",
    which: [
      ["A name, an address, a key", "`TextField`"],
      ["A prompt, or a few lines", "`TextBox`"],
      ["A number", "`NumberBox`"],
      ["A part of a name, to find it", "`SearchField`"]
    ],
    demos: [TextFieldDemo, TextBoxDemo, NumberBoxDemo, SearchFieldDemo]
  },
  {
    title: "Open",
    which: [
      ["One of a few things at a time, in the page", "`Tabs`"],
      ["Something most can do without, in the page", "`Fold`"],
      ["What a word stands for, over the page", "`Peek`"],
      ["Something to do, with all the attention", "`Sheet`"],
      ["The name of an icon", "`Tips`"]
    ],
    demos: [TabsDemo, FoldDemo, PeekDemo, SheetDemo, TipsDemo]
  },
  {
    title: "Show",
    which: [
      ["Code to take along", "`Sample`"],
      ["What someone wrote", "`Prose`"],
      ["Things that each have a page", "`Rows`"],
      ["Files, and where they go", "`FileList`"],
      ["Something to know before going on", "`Notice`"],
      ["A place that is empty", "`Nothing`"],
      ["Something on its way", "`Busy`"],
      ["A part of a page that others link to", "`Heading`"],
      ["What many programs have a sign for", "`Icon`"],
      ["What just changed, for those who hear the page", "`Aloud`, which nobody sees"]
    ],
    demos: [SampleDemo, ProseDemo, RowDemo, FileListDemo, NoticeDemo, NothingDemo, BusyDemo, HeadingDemo, IconDemo]
  },
  {
    title: "Connect",
    which: [["Words are about a thing that is in sight", "`Cable`"]],
    demos: [CableDemo]
  }
]

const all = Array.flatMap(families, ({ demos }) => demos)

/** The demos by their place on the page. */
export const demos: Readonly<Record<string, Demo>> = Record.fromIterableWith(all, (each) => [idOf(each), each])

/** The names that have a place on the page. */
export const names: ReadonlyArray<string> = Array.map(all, ({ name }) => name)
