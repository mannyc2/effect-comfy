# The documentation site

An [Effect UI](https://effect.website) app, written to static files. No code runs at the edge: what a
page needs is in the page, or in a file beside it.

```sh
bun install
cd apps/docs
bun run dev                                   # everything, at http://localhost:5173
DOCS_PAGES=/,/guides bun run build            # these pages alone, and all under /guides, into dist/
DOCS_DATA=kept bun run build                  # with the data of the last build
bun run test apps/docs                        # from the root
```

A whole build writes about 1,500 pages. It needs the network: it fetches ComfyUI's template gallery, at
the commit in `scripts/gallery.ts`. The first one runs every program of the guides, which takes more than
seven minutes on three cores. A later one keeps what has not changed, and takes about three.

| Setting        | What it does                                                                  |
| -------------- | ----------------------------------------------------------------------------- |
| `DOCS_PAGES`   | Writes only these pages, with commas between them                             |
| `DOCS_ONLY`    | Writes the data of only these workflows, by their ids                         |
| `DOCS_DATA`    | `kept` builds from the data that is there                                     |
| `DOCS_JOBS`    | How many processes write the data at a time. 3 without it, each of up to 2 GB |
| `DOCS_GALLERY` | A folder with the gallery's templates, instead of GitHub's                    |
| `DOCS_OUT`     | Where the pages go, instead of `dist`                                         |
| `DOCS_REF`     | The commit or tag that the reference links to. `GITHUB_SHA`, or `main`        |

## Where things are

- `guides/*.md` are the words of the guides, and `samples/programs/guides` their programs. The build runs
  each program and each command against a fake ComfyUI, and the page shows what they really print. A
  program that fails stops the build, unless it has a line `// @fails`, and so does a link that leads
  nowhere.
- `workflows` has our own workflows. All others come from the gallery.
- `scripts` writes what the pages show into `.generated`: the reference from the library's types and
  comments, each workflow as code and as a drawing, the search, and all of it as Markdown for agents.
- `src/ui` is the kit. A component is a file, its styles, and a `.demo.ts` that `/design` shows it with.
  Look there before you make a new one.
- `src/viewer` shows code and graph side by side, `src/program` runs a program in the page, and
  `src/comfy` talks to the reader's own ComfyUI.

## Which times are measured

`workflows/measured.json` has the time and the memory of 23 workflows, measured on a rented RTX 4090 on 25
December 2026, and of four of them on six other cards. `scripts/collection/measured.ts` says how.

The rest is estimated, and the pages say so:

- How long any other workflow takes and how much memory it uses (`scripts/collection/costs.ts`). For the
  23, these estimates were off by a factor of 2.3 on average. Loading counts 1.2 GB of files a second,
  the middle of the 23, and was off by a factor of 1.4 on average.
- What a card makes of it (`src/data/Gpus.ts`), and what another setting does to it (`src/estimate/cost.ts`).

The times of the programs in the guides, the labs and the examples of the commands are made up, since a
fake ComfyUI answers there (`src/program/comfy.ts`, `src/lab/pool/order.ts`, `src/lab/agent/lab.ts`,
`samples/cut/pace.ts`). Say so where a page shows one.

A measured workflow that changes in the gallery, so that it has other nodes, stops the build.
