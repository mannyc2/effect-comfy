# Drawing workflows

`effect-comfy/draw`, and `comfy draw` on top of it, make a picture of a workflow as ComfyUI's editor
shows it, without a browser. The READMEs say how to use them. This note is for changing them: how a
file becomes a picture, how it is laid out, where the looks come from, how to check them against a newer ComfyUI, and
what they leave out on purpose.

## From a file to a picture

1. **What the editor makes of a file** is for `effect-comfy/workflow` to say, since a run needs it
   too. `EditorWorkflow.normalize` settles what the file leaves open or says in an older way, and
   `EditorWorkflow.widgets` finds the names of the values it saved. `toApi` starts from both, so a
   picture shows what would run.
2. **What there is to see** is a `WorkflowView`: nodes with their sockets and widgets, links and
   groups, where the file has them, without a look. `WorkflowView.make` reads it, with `saved.ts`,
   `slots.ts`, `kinds.ts` and `nodeWidgets.ts` in `src/draw/internal/`. Whatever else a caller can ask
   for (some nodes only, the inside of a subgraph, a picture on a node, a highlight) is a function
   that gives another view, so no look has to know of it.
3. **A `Layout`** can give the nodes other places first (below). What it gives is a view as well.
4. **A look** finds the place of each socket and widget of a node (`arrange`), and then paints the
   node (`drawNode`). `nodes2.ts` and `nodes2Widgets.ts` are Nodes 2.0, `classic.ts` and
   `litegraph.ts` the classic look. `overview.ts` is a look of our own, for a large workflow: a tile for
   each node, with the value that `gist.ts` picks. All share the links (`wires.ts`, `labels.ts`), the
   groups (`bodies.ts`) and the panels beside what is in a subgraph. The editor's two also share the notes
   (`markup.ts` reads one, `prose.ts` lays it out), result pictures, sound players and 3D views
   (`previews.ts`), the widgets that only Nodes 2.0 has an editor for (`editors.ts`) and the icons.
5. **A pen** (`pen.ts`) is what they paint with: it puts down effect-diagram marks in canvas units,
   and measures, cuts and wraps text.
6. **`compose.ts`** paints the canvas and all that is on it, in the editor's order. A `Frame` says
   where that goes in the picture and what is around it, and a `Backdrop` what a window stands on.
7. **`WorkflowImage`** gives that scene, the SVG that effect-diagram writes of it, or the PNG that
   resvg (as WebAssembly) makes of the SVG, with the workflow where ComfyUI looks for it in a file.
   Blurs are what takes resvg longest, seconds for `Backdrop.picture` at full size, so for a PNG `soften.ts`
   first draws what is blurred behind the window at half the size. An SVG leaves the blur to whoever shows
   it, and holds that picture twice.

A **`Card`** is a frame too, for a picture that a workflow made rather than for the workflow. It has the
pictures and the words itself, and the workflow is a small sketch: `Card.outline` takes all words off the
view, and the overview draws what is left. The words come from `Recipe` (`effect-comfy/workflow`), which goes
from the node that saved the picture back to the sampler that made it from noise, and leaves out what it is
not certain of, since a wrong prompt under a picture is worse than none. `Recipe.makersOf` finds the node
by the name of the picture's file, and where several may have saved it, the card has what they agree on. What it finds in each template of
the gallery is in `test/recorded/__snapshots__/recipes-<version>.txt`. On a tall card for a phone, the text
stays out of the top 11% and the bottom 22%, which the apps cover.

`stage.ts` is where a picture starts: it takes the layout, the look and the frame together, up to the
place of every socket and of the whole in its picture. **`WorkflowGeometry`** starts there too and gives
those places as data instead of drawing them, for a page that points at parts of the picture.

## Laying a workflow out

An author arranges a workflow to work in, on a canvas without an edge. In a picture of 1200 by 630
pixels, half of the workflows we tried have labels smaller than 5.2 pixels, and for every ten links
there are more than four places where one runs behind a node. So `Layout.tidy` finds other places,
in `src/draw/internal/layout/`:

1. `fit.ts` (beside that folder) makes each node as large as what it says: a preview without a picture
   and an empty prompt shrink, and a long text ends after nine lines.
2. `view.ts` turns the view into parts and wires (`graph.ts`), with the nodes in their groups, and what
   is found back into a view.
3. `groups.ts` lays out each group on its own, the innermost first, and then takes it for one large node.
4. `flow.ts` does that for the parts of one group: `columns.ts` puts each to the right of what feeds it,
   in columns of a bounded height; `place.ts` orders each column and moves its parts to where their
   wires run level, with a lane for a wire that passes; `stacks.ts` puts nodes and groups below what feeds them,
   `rows.ts` cuts the whole into rows, with the wires between them side by side (`turns.ts`), and
   `cards.ts` leaves the wires out. What no wire joins, as two workflows in one file, `lots.ts` lays out
   on its own, and puts below or beside the rest, wherever all of it is largest, in the order that the
   author has it.
5. `search.ts` does all of this for some dozens of shapes (heights of a column, rows, stacks), and keeps
   the one that `cost.ts` finds the easiest to read in the picture that was asked for.
6. `anneal.ts` goes on from there. What `flow.ts` gives has an arrangement: which rows a group has, the
   columns in each, and what is stacked in those. `moves.ts` makes one small change to it, picked at
   random: a node or a group goes to another column, or below or above one that it has a wire to, or a
   row ends elsewhere. Now and then a group gets another shape instead. No change makes a wire run back.
   `flow.ts` then lays out what changed and leaves the other groups as they were. A drawing that costs
   less is kept, and at first also one that costs a little more, since the way to a better one often
   leads past worse ones (simulated annealing). The random numbers are the same each time, so a workflow
   always looks the same.

A workflow gets up to 100 tries for each node and group, and fewer the larger it is, so that all of it
takes about a second for one with 50 nodes. What is good in one row is far from what is good in two. So
half of the tries start from the best of each number of rows, where several are close, and the rest go on
from the best that those found.

The frame helps too: where labels would be smaller than 9 pixels, `Frame` gives up to half of the room
around the workflow to it.

**The cost** adds up what makes a picture hard to read. Labels of half the size count for 1, from 9
pixels down; above that they gain half as much, and past 13.6 pixels a fifth. Then, on average for each
link, a node that it runs behind counts for 1, a crossing for 0.3, running back to the left for 0.8, its
length for up to 0.6, and one that does not run level for up to 0.15. Two nodes of one class with a node
in common, as the prompts of a sampler or the previews of one image, count for 0.8 when they are not in
line.

The weights are a judgement, so change them by looking at pictures and not at the number alone. That
goes for the search too: a better one finds what the cost does not see. The first that made small changes
at random tangled three plain chains, since nothing counted for a level link, nor for a label past 13.6
pixels.

It was tuned on 862 workflows, from ComfyUI's gallery, the subgraphs in it, and some 20 public
repositories of custom nodes, and then scored on 557 that were kept apart, by family, so that no
variant of one was in both. The nodes were those of Nodes 2.0, without notes:

| Picture        | Cost as saved | Cost with `tidy` | Labels under 9 px, as saved | With `tidy` |
| -------------- | ------------- | ---------------- | --------------------------- | ----------- |
| `og`, 1200x630 | 1.69          | 0.47             | 82%                         | 44%         |
| `square`       | 1.68          | 0.39             | 83%                         | 29%         |
| `vertical`     | 1.72          | 0.35             | 85%                         | 21%         |

The workflows are other people's, so they are not in this repo.

### Large workflows

A workflow of more than about 30 nodes stays too small to read at these sizes in any of the layouts, since
its widgets take up the room. `Look.overview` leaves them out. The layout knows nothing of it: it only gets
smaller boxes. These are 73 workflows of ComfyUI's gallery with 10 nodes or more, at 1200x630 with `tidy`:

| Nodes    | Workflows | Labels in Nodes 2.0, median | In the overview | Under 7 px in Nodes 2.0 | In the overview |
| -------- | --------- | --------------------------- | --------------- | ----------------------- | --------------- |
| 10 to 17 | 47        | 8.0 px                      | 12.9 px         | 25%                     | 0%              |
| 18 to 30 | 17        | 6.2 px                      | 9.0 px          | 88%                     | 0%              |
| 31 to 63 | 9         | 4.5 px                      | 7.4 px          | 100%                    | 44%             |

A tile has the title of its node, as the author has it, and one value. `gist.ts` takes the first of
these that the node has and no link feeds: a model's file, the words of a prompt or a note, steps and CFG, a
width and height, and then the first widget that is not the same in nearly every workflow. A number or a
switch has its label with it. A node of a class that nobody told of here gets something sensible that
way, and nothing when there is only a seed or a file name to tell.

`comfy draw` draws the overview by itself when text would be smaller than 7 pixels at the size asked for,
and says so. It doesn't when a look was asked for, nor when tiles would have no larger text: with `--layout
saved`, and in a workflow too large to lay out, they are as far apart as the whole nodes were. At 1200x630
that is one in nine workflows of the gallery. The library draws the look it is given, and Nodes 2.0 without
one.

## Where the looks come from

ComfyUI's editor is GPL and this library is MIT, so none of its code or artwork is copied. Sizes,
places and colors were measured in the running editor (ComfyUI 0.48.0, ComfyUI_frontend 1.61.13), by
laying photos of a workflow there over our drawing of it, and `test/draw/` pins them. So does
`test/recorded/Sheets.test.ts`, which draws sheets of ComfyUI's own nodes in every state they have and
keeps a line for each thing painted. The source was
read for rules that no photo shows, such as what becomes of a link into a widget that is gone. The
numbers of the classic look are LiteGraph's, a part of the editor that is under MIT itself. The icons
are drawn for this library (`icons.ts`).

Text is in the editor's typeface, Inter, in the build that Google Fonts serves, because only that one
writes `1024x1024` with a multiplication sign. The editor sets prompts in the browser's own monospace
face; here they are in DejaVu Sans Mono, whose letters are as wide as those of a Mac's. Chrome on a
Linux machine without a screen puts every letter on a whole pixel, so a photo from there wraps a long
text a letter earlier or later, which is no difference to look into. `fonts/make.sh`
makes the files, and `coverage.ts` lists what one face has and the other lacks.

## Checking a newer ComfyUI

1. **Record it** ([fixtures.md](fixtures.md)). `test/recorded/GalleryDrawing.test.ts` then draws every
   template of its gallery in both looks, and what is inside each subgraph. It fails when something is
   left out or outside the picture, and its report, `__snapshots__/gallery-drawing-<version>.txt`,
   lists the widgets that have only a label in the place of what the editor draws. A new line there is
   a widget the drawing does not know yet.
2. **Compare the two.** Open the same file in a clean ComfyUI (`scripts/comfyui/`) at a zoom of 100%,
   and draw it with `comfy draw <file> --bare --scale 1`, in both looks: Settings › Nodes 2.0 is the
   editor's switch. These templates have every kind of node, socket and widget between them:
   `template_image_speech_to_video`, `3d_triposplat_image_to_gaussian_splat`,
   `image_minimax_h3_image_character_swap`, `video_minimax_h3_fun_controlnet_union`,
   `api_ideogram_p_image_t2i`, `api_nano_banana_pro_3_t2i`, `api_sync_so_talking_image`,
   `api_bria_eraser`, `api_bytedance_seedream_5_0_layer_separation`, `templates-character_sheet`,
   `basic_image_color_adjustment` and `3d_pixal3d_multi_views`.
   The sheets of `test/recorded/sheets/` are workflows too, and hold what templates seldom have: the
   states and shapes of a node, reroutes, every kind of socket, widgets on a node of their own, and
   notes with all that Markdown can do.
3. **Pin what changed** in `test/draw/`, with the numbers as the editor has them, and name the new
   version of the editor where a comment names the old one. `bun run test -u` accepts the new reports
   of the sheets, once each line that changed is one you meant.
4. **Draw the READMEs' pictures again.** They hold their own workflow; the classic one takes
   `--look classic` too, and both a running ComfyUI or `--object-info`:

   ```sh
   bun run comfy draw docs/images/draw.png --picture 7=docs/images/bottle.jpg \
     --title "Galaxy in a bottle" --size og --scale 1.5 --out docs/images/draw.png
   ```

## Not as in the editor, on purpose

- **What is not of the workflow** but of a server or an account: prices, BETA badges, warnings about
  missing models, "Image failed to load". Nor are links that end in the air drawn.
- **Editors within a node** are drawn as they are before the first run, with nothing in them, and what
  a file keeps for one, such as the points of a curve, is not drawn. Those for a curve, a range,
  bounding boxes and a painting are a picture with their name. All but the first two give way to a
  picture given for the node. A camera's view is an empty floor, without the editor's sphere.
- **A 3D view in a node too small for it** is cut off where its box ends, as in the classic look. In
  Nodes 2.0 the editor lets it stick out over the widgets below.
- **A link into a widget that the class hides** has a labeled row of its own in the classic look. The
  editor puts it on top of the first input, where nobody can tell what it feeds.
- **What the editor gets wrong** is drawn as it was meant: a number that its class wants as a knob is a
  number field, since the editor's knob does not work, and a group without a title is called "Group",
  where the editor says "undefined".
- **A collapsed Reroute** is drawn as an open one.
- **Pictures in a note** show as their descriptions in Nodes 2.0, and not at all in the classic look,
  whose editor leaves them out too. Drawing never uses the network.
- **HTML in a note** is read for what it says and for how its words are set (`b`, `i`, `u`, `s`, `code`,
  a link, a line break). The words in any other tag, such as `kbd`, `mark`, `sub`, `sup` or a colored
  `font`, are drawn plain. Nothing is centered, a list written in HTML has no bullets, and `<details>`
  is open.
- **There are no scroll bars.** A text too long for its box ends where the box does.

## Limits

A file can come from anyone. No list from one is spread into a call (`Math.max(...all)` fails from
about 120,000 on), and what could take long is cut:

- A PNG has at most 24 million pixels and is at most 8,000 long, so that it can still be posted and
  opened. A larger workflow has fewer pixels for each of its own.
- A workflow is laid out in fewer shapes past 400 nodes and links, and past 1,000 it stays as it was
  saved, except in `cards`. A node in groups around each other counts once more for each group but one,
  since each is laid out.
- A note's Markdown is read up to 16,384 characters. The time that Effect's parser takes grows with
  the square of the longest word.
- A theme's picture behind the canvas repeats when it is square, at most 1,024 pixels wide, and made
  of at most 32 colors and 5,000 boxes. Any other gives the canvas one color.
- A color palette draws at most 256 swatches.
