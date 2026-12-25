/**
 * Markdown as the editor shows it in a note, laid out here, since an image has
 * no browser to do it. A look says how it is set with a `Sheet`.
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import { Array, Match, Option, Predicate, String } from "effect"
import type * as Markdown from "effect/ui/html/Markdown"
import * as Fonts from "../Fonts.ts"
import type { Box } from "../WorkflowView.ts"
import { largest } from "./lists.ts"
import * as Markup from "./markup.ts"
import { fitting, type Pen, type Type, words, wrapped } from "./pen.ts"

/** How a look sets Markdown. Sizes are in canvas units, and a `line` is the height of one. */
export interface Sheet {
  readonly size: number
  readonly line: number
  readonly color: string
  readonly dialect: Markup.Dialect
  /** The size and the line of each level of heading. */
  readonly headings: ReadonlyArray<readonly [size: number, line: number]>
  readonly paragraph: Margins
  /** `taller` is what a line with code in it is higher by, below its text. */
  readonly code: { readonly fill: string; readonly padding: number; readonly taller: number }
  readonly list: {
    readonly indent: number
    readonly nested: number
    readonly margin: number
    readonly between: number
  }
  /**
   * Whether the words of an item are a paragraph even where the list has no
   * empty lines, and the margins at the ends of lists and quotes are left out.
   * If not, what is below plain words has no margin above it, and the last
   * margin in a list is also the list's own.
   */
  readonly trims: boolean
  /** A block of code. One that does not wrap is cut at its edge. */
  readonly fence: {
    readonly margin: number
    readonly inset: number
    readonly padding: number
    readonly line: number
    readonly radius: number
    readonly fill: string
    readonly dotted: boolean
    readonly wraps: boolean
  }
  readonly quote: {
    readonly margin: number
    readonly indent: number
    readonly padding: number
    readonly bar: string
    readonly opacity: number
  }
  readonly table: {
    readonly padding: number
    readonly color: string
    /**
     * Lines around every cell, with all of them set to the left, or lines only
     * between the rows of a table as wide as the note.
     */
    readonly boxed: boolean
    /** The least width of a column, with the line beside it. */
    readonly least: number
    readonly header: string
    readonly rule: string
    readonly headerRule: string
  }
  readonly rule: { readonly margin: number; readonly color: string }
}

interface Margins {
  readonly above: number
  readonly below: number
}

const both = (margin: number): Margins => ({ above: margin, below: margin })

interface Piece {
  readonly run: Markup.Run
  readonly text: string
  readonly x: number
  readonly width: number
  /** Where its text begins in it. */
  readonly inset: number
}

interface Line {
  readonly pieces: ReadonlyArray<Piece>
  readonly width: number
}

// A word of a run. Code has room beside it, but not where it goes on from one
// line to the next.
interface Word {
  readonly run: Markup.Run
  readonly text: string
  readonly before: number
  readonly after: number
}

// Breaks runs into lines at most `most` wide, between words where it can.
const linesOf = (pen: Pen, runs: ReadonlyArray<Markup.Run>, most: number, padding: number): ReadonlyArray<Line> => {
  const lines: Array<Line> = []
  let pieces: Array<Piece> = []
  let x = 0
  const widthOf = (text: string, run: Markup.Run) => pen.width(text, run.style.type)
  const end = () => {
    lines.push({ pieces, width: x })
    pieces = []
    x = 0
  }
  const put = ({ after, before, run }: Word, text: string) => {
    const last = pieces[pieces.length - 1]
    const joins = last !== undefined && last.run === run
    const [from, inset] = joins ? [last.x, last.inset] : [x, before]
    const whole = joins ? last.text + text : text
    const width = inset + widthOf(whole, run) + after
    if (joins) {
      pieces.pop()
    }
    pieces.push({ run, text: whole, x: from, width, inset })
    x = from + width
  }
  // Words that nothing parts, such as a bold one and the comma after it, go on
  // one line together.
  let glued: Array<Word> = []
  const place = () => {
    const width = Array.reduce(
      glued,
      0,
      (sum, { after, before, run, text }, index) =>
        sum + before + widthOf(index === glued.length - 1 ? String.trimEnd(text) : text, run) + after
    )
    if (x > 0 && x + width > most) {
      end()
    }
    for (const word of glued) {
      const fit = (text: string, before: number) => fitting(text, most - x - before, (part) => widthOf(part, word.run))
      let { before } = word
      let rest = x === 0 ? String.trimStart(word.text) : word.text
      let head = fit(rest, before)
      if (head === "" && x > 0 && String.trim(rest) !== "") {
        end()
        head = fit(rest, before)
      }
      while (head !== "" && head.length < String.trimEnd(rest).length) {
        put({ ...word, before, after: 0 }, head)
        end()
        before = 0
        rest = String.slice(rest, head.length)
        head = fit(rest, before)
      }
      if (rest !== "") {
        put({ ...word, before }, rest)
      }
    }
    glued = []
  }
  for (const run of runs) {
    if (run.text === Markup.lineBreak) {
      place()
      end()
      continue
    }
    const parts = words(run.text)
    const beside = run.style.isCode ? padding : 0
    for (const [index, text] of parts.entries()) {
      const isLast = index === parts.length - 1
      glued.push({ run, text, before: index === 0 ? beside : 0, after: isLast ? beside : 0 })
      if (!isLast || String.endsWith(text, " ")) {
        place()
      }
    }
  }
  place()
  if (pieces.length > 0 || lines.length === 0) {
    end()
  }
  return lines
}

const besideCode = ({ style }: Markup.Run, { code }: Sheet): number => (style.isCode ? 2 * code.padding : 0)

const longestWord = (pen: Pen, run: Markup.Run, sheet: Sheet): number =>
  largest(words(run.text), 0, (word) => pen.width(String.trimEnd(word), run.style.type)) + besideCode(run, sheet)

// How wide runs are on as few lines as they can be.
const unbroken = (pen: Pen, runs: ReadonlyArray<Markup.Run>, sheet: Sheet): number => {
  let widest = 0
  let x = 0
  for (const run of runs) {
    const text = x === 0 ? String.trimStart(run.text) : run.text
    x = run.text === Markup.lineBreak ? 0 : x + pen.width(text, run.style.type) + besideCode(run, sheet)
    widest = Math.max(widest, x)
  }
  return widest
}

// How the columns of a table share its width, as a browser has it: each gets
// at least its longest word, and what is left goes by how much more each would
// need to be whole. A table with room to spare is only as wide as it needs to
// be, or gives the rest by the same measure.
const shareOf = (
  sizes: ReadonlyArray<{ readonly least: number; readonly whole: number }>,
  width: number,
  isSnug: boolean
): ReadonlyArray<number> => {
  const sum = (of: "least" | "whole") => Array.reduce(sizes, 0, (total, size) => total + size[of])
  const [least, whole] = [sum("least"), sum("whole")]
  if (whole <= width) {
    return Array.map(sizes, (size) => (isSnug ? size.whole : (size.whole * width) / whole))
  }
  const share = least >= width ? 0 : (width - least) / (whole - least)
  return Array.map(sizes, (size) => size.least + (size.whole - size.least) * share)
}

// Where the baseline of text `size` tall is in a line `height` high, in Inter.
const baseline = (size: number, height: number): number => height / 2 + size * 0.364

const heightOf = (line: Line, height: number, { code }: Sheet): number =>
  Array.some(line.pieces, ({ run }) => run.style.isCode) ? height + code.taller : height

const stacked = (lines: ReadonlyArray<Line>, height: number, sheet: Sheet): number =>
  Array.reduce(lines, 0, (sum, line) => sum + heightOf(line, height, sheet))

const drawLines = (
  pen: Pen,
  lines: ReadonlyArray<Line>,
  at: { readonly x: number; readonly y: number },
  { floor, height, size }: { readonly size: number; readonly height: number; readonly floor: number },
  sheet: Sheet
): void => {
  let top = at.y
  for (const line of lines) {
    if (top > floor) {
      return
    }
    const y = top + baseline(size, height)
    top += heightOf(line, height, sheet)
    for (const { inset, run, text, width, x } of line.pieces) {
      const { isCode, through, type, under } = run.style
      const left = at.x + x
      if (isCode && sheet.code.padding > 0) {
        pen.box({ x: left, y: y - size * 1.05, width, height: size * 1.5 }, 4, { fill: sheet.code.fill })
      }
      pen.text({ x: left + inset, y }, text, type)
      const across = pen.width(String.trimEnd(text), type)
      const drawLine = (color: Option.Option<string>, below: number) => {
        if (Option.isSome(color)) {
          const stroke = { x: left + inset, y: y + size * below, width: across, height: size * 0.07 }
          pen.box(stroke, 0, { fill: color.value })
        }
      }
      drawLine(under, 0.13)
      drawLine(through, -0.32)
    }
  }
}

// Nor does a note show what is in more lists and quotes than this.
const deepest = 50

/** Where blocks go: how wide they can be, how many lists and how many blocks they are in, and how their text is set. */
interface Column {
  readonly x: number
  readonly width: number
  readonly lists: number
  readonly depth: number
  readonly type: Type
  /** Whether the first of them is words that are not a paragraph, and nothing else. */
  readonly bare: boolean
}

/** Where a block ends, and the margin that it has below. */
interface End {
  readonly y: number
  readonly below: number
}

const at = (y: number): End => ({ y, below: 0 })

const isParagraph = (block: Markdown.Block): boolean => Predicate.isTagged(block, "Paragraph")

/** Draws Markdown in a box, cut off where the box ends, and says where it ends itself, or that it goes on below the box. */
export const draw = (pen: Pen, source: string, box: Box, sheet: Sheet): number => {
  const document = Markup.read(source, sheet.dialect)
  const floor = box.y + box.height
  const headingOf = (level: number) =>
    Option.getOrElse(Array.get(sheet.headings, level - 1), () => [sheet.size, sheet.line] as const)

  const paragraph = (
    content: ReadonlyArray<Markdown.Inline>,
    { type, width, x }: Column,
    y: number,
    height: number
  ): number => {
    const lines = linesOf(pen, Markup.runsOf(content, type, document), width, sheet.code.padding)
    drawLines(pen, lines, { x, y }, { size: type.size, height, floor }, sheet)
    return y + stacked(lines, height, sheet)
  }

  const marginsOf = (block: Markdown.Block): Margins =>
    Match.valueTags(block, {
      Heading: ({ level }) => both(headingOf(level)[0] * 0.67),
      Paragraph: () => sheet.paragraph,
      List: () => both(sheet.list.margin),
      CodeBlock: () => both(sheet.fence.margin),
      Blockquote: () => both(sheet.quote.margin),
      ThematicBreak: () => both(sheet.rule.margin),
      Table: () => both(0),
      Island: () => both(0)
    })

  // Margins meet: between two blocks there is the larger of theirs.
  const stack = (all: ReadonlyArray<Markdown.Block>, column: Column, top: number): End => {
    const blocks = Markup.shownOf(all, document)
    let end = at(top)
    for (const [index, block] of blocks.entries()) {
      if (end.y > floor || column.width <= 0 || column.depth > deepest) {
        return end
      }
      const { above, below } = marginsOf(block)
      const between = index === 0 || (index === 1 && column.bare) ? 0 : Math.max(above, end.below)
      const inside = drawBlock(block, column, end.y + between)
      const isLast = index === blocks.length - 1
      end = { y: inside.y, below: isLast && isParagraph(block) ? 0 : Math.max(below, inside.below) }
    }
    return end
  }

  const drawBlock = (block: Markdown.Block, column: Column, y: number): End => {
    const { depth, type, width, x } = column
    return Match.valueTags(block, {
      Heading: ({ content, level }) => {
        const [size, height] = headingOf(level)
        return at(paragraph(content, { ...column, type: { ...type, size, weight: 700 } }, y, height))
      },
      Paragraph: ({ content }) => at(paragraph(content, column, y, sheet.line)),
      List: (list) => drawList(list, column, y),
      CodeBlock: ({ value }) => {
        const { dotted, fill, inset, line, padding, radius, wraps } = sheet.fence
        const code: Type = { ...type, family: Fonts.mono }
        const typed = Markup.codeOf(value, document)
        // One empty line at the end of a block is not shown by what reads GitHub's Markdown.
        const text = sheet.dialect.github ? String.replace(typed, /\n$/, "") : typed
        const count = Math.ceil(Math.max(0, floor - y) / line) + 1
        const lines = wraps
          ? wrapped(text, width - 2 * (inset + padding), (each) => pen.width(each, code), count)
          : Array.take(String.split(text, "\n"), count)
        const frame: Box = {
          x: x + inset,
          y,
          width: width - 2 * inset,
          height: lines.length * line + 2 * padding
        }
        pen.box(
          dotted ? Geometry.inflate(frame, -0.5) : frame,
          radius,
          dotted ? { fill: "none", stroke: type.color, strokeWidth: 1, dash: [1, 1] } : { fill }
        )
        pen.group({ clip: frame }, () =>
          pen.lines({ x: frame.x + padding, y: y + padding + baseline(code.size, line) }, lines, code, line)
        )
        return at(y + frame.height)
      },
      Blockquote: ({ blocks }) => {
        const { bar, indent, opacity, padding } = sheet.quote
        const inset = indent + 3 + padding
        let end = at(y)
        pen.group({ opacity }, () => {
          const inside = { ...column, x: x + inset, width: width - inset, depth: depth + 1, bare: false }
          end = stack(blocks, inside, y)
          pen.box({ x: x + indent, y, width: 3, height: end.y - y }, 0, { fill: bar })
        })
        return sheet.trims ? at(end.y) : end
      },
      ThematicBreak: () => {
        pen.box({ x, y, width, height: 1 }, 0, { fill: sheet.rule.color })
        return at(y + 1)
      },
      Table: (table) => at(drawTable(table, column, y)),
      Island: ({ blocks }) => stack(blocks, column, y)
    })
  }

  const drawMarker = (list: Markdown.List, index: number, column: Column, y: number): void => {
    const { lists, type, x } = column
    const middle = y + sheet.line / 2
    if (list.isOrdered) {
      const first = Option.getOrElse(list.startNumber, () => 1)
      pen.text({ x: x - 3, y: y + baseline(type.size, sheet.line) }, `${first + index}.`, type, "end")
    } else if (lists === 1) {
      pen.circle({ x: x - 11.5, y: middle + 1.4 }, 1.6, { fill: type.color })
    } else if (lists === 2) {
      pen.circle({ x: x - 11.5, y: middle + 1.4 }, 1.4, { fill: "none", stroke: type.color, strokeWidth: 1 })
    } else {
      pen.box({ x: x - 13, y: middle - 1, width: 3, height: 3 }, 0, { fill: type.color })
    }
  }

  const drawList = (list: Markdown.List, { depth, lists, type, width, x }: Column, y: number): End => {
    const { between, indent, nested } = sheet.list
    const inset = lists === 0 ? indent : nested
    // The parser does not say which lists have empty lines between their items.
    // One that has two paragraphs in an item must have.
    const isLoose = Array.some(list.items, ({ blocks }) => Array.countBy(blocks, (block) => isParagraph(block)) > 1)
    let end = at(y)
    for (const [index, { blocks }] of list.items.entries()) {
      if (end.y > floor) {
        return end
      }
      const [first] = blocks
      const bare = !sheet.trims && !isLoose && first !== undefined && Markup.isWords(first)
      const column = { x: x + inset, width: width - inset, lists: lists + 1, depth: depth + 1, type, bare }
      const top = index === 0 ? y : end.y + Math.max(between, end.below)
      drawMarker(list, index, column, top)
      const inside = stack(blocks, column, top)
      end = sheet.trims ? at(inside.y) : inside
    }
    return end
  }

  const drawTable = (table: Markdown.Table, { type, width, x }: Column, top: number): number => {
    const { boxed, color, header, headerRule, least, padding, rule } = sheet.table
    // Two cells beside each other have the line between them in common.
    const edge = boxed ? 1 : 0
    const around = 2 * padding + edge
    const headerType: Type = { ...type, weight: 700 }
    const cellType: Type = { ...type, color }
    const rows = [table.headerRow, ...table.bodyRows]
    const sizes = Array.map(table.headerRow.cells, (_, column) => {
      const cells = Array.map(rows, (row, index) =>
        Markup.runsOf(
          Option.match(Array.get(row.cells, column), { onNone: () => [], onSome: ({ content }) => content }),
          index === 0 ? headerType : cellType,
          document
        )
      )
      const whole = largest(cells, 0, (runs) => unbroken(pen, runs, sheet)) + around
      const word = largest(cells, 0, (runs) => largest(runs, 0, (run) => longestWord(pen, run, sheet))) + around
      return { least: Math.max(least, Math.min(whole, word)), whole: Math.max(least, whole) }
    })
    const widths = shareOf(sizes, width - edge, boxed)
    const widthOf = (column: number) => Option.getOrElse(Array.get(widths, column), () => 0)
    const across = boxed
      ? width
      : Math.max(
          width,
          Array.reduce(widths, 0, (sum, wide) => sum + wide)
        )
    let y = top
    for (const [index, row] of rows.entries()) {
      if (y > floor) {
        return y
      }
      const isHeader = index === 0
      const cells = Array.map(row.cells, (cell, column) =>
        linesOf(
          pen,
          Markup.runsOf(cell.content, isHeader ? headerType : cellType, document),
          widthOf(column) - around + 0.01,
          sheet.code.padding
        )
      )
      const tallest = largest(cells, sheet.line, (lines) => stacked(lines, sheet.line, sheet))
      const height = tallest + around
      let left = x
      for (const [column, lines] of cells.entries()) {
        const wide = widthOf(column)
        if (boxed) {
          pen.box({ x: left + 0.5, y: y + 0.5, width: wide, height }, 0, {
            fill: isHeader ? header : "none",
            stroke: rule,
            strokeWidth: 1
          })
        }
        const align = Option.getOrElse(Array.get(table.alignments, column), () => "None" as const)
        const spare = wide - around - largest(lines, 0, (line) => line.width)
        const shift =
          boxed || align === "Left" ? 0 : align === "Right" ? spare : align === "Center" || isHeader ? spare / 2 : 0
        const down = (tallest - stacked(lines, sheet.line, sheet)) / 2
        const corner = { x: left + edge + padding + shift, y: y + edge + padding + down }
        drawLines(pen, lines, corner, { size: type.size, height: sheet.line, floor }, sheet)
        left += wide
      }
      y += height
      if (!boxed && index < rows.length - 1) {
        pen.box({ x, y, width: across, height: 1 }, 0, { fill: isHeader ? headerRule : rule })
        y += 1
      }
    }
    return y + edge
  }

  const type: Type = { size: sheet.size, color: sheet.color }
  let end = box.y
  pen.group({ clip: box }, () => {
    end = stack(document.blocks, { x: box.x, width: box.width, lists: 0, depth: 0, type, bare: false }, box.y).y
  })
  return end
}
