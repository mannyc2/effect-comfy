/** Files for a repository that has workflows in it: its build draws each of them, set as the picture here is. */
import { Array, String } from "effect"
import { lookOf, program } from "./flags.ts"
import { type Shot, stem } from "./shot.ts"

const indent = "              "

/** A job for GitHub Actions. What is of one workflow alone, such as its title and its result, stays out of it. */
export const actionOf = ({ settings }: Shot): string => {
  const flags = Array.map(lookOf(settings, true), ([, written]) => written)
  const options = Array.join(["--object-info object_info.json", ...flags, `--out "\${file%.json}.png"`], ` \\\n${indent}`)
  return Array.join(
    [
      "name: Draw the workflows",
      "on:",
      "  push:",
      `    paths: ["workflows/*.json"]`,
      "permissions:",
      "  contents: write",
      "jobs:",
      "  draw:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v7",
      "      - uses: actions/setup-node@v7",
      "        with:",
      "          node-version: 24",
      "      - run: |",
      "          for file in workflows/*.json; do",
      `            ${program} "$file" \\`,
      `${indent}${options}`,
      "          done",
      "      - run: |",
      `          git config user.name "github-actions[bot]"`,
      `          git config user.email "github-actions[bot]@users.noreply.github.com"`,
      "          git add workflows",
      `          git diff --cached --quiet || git commit -m "Draw the workflows"`,
      "          git push"
    ],
    "\n"
  )
}

/** A bracket would end the words that a picture has in a README. */
const plain = (title: string): string => String.replace(title, /[\\[\]]/g, "\\$&")

/** What a README says to show one. */
export const readmeOf = ({ file, settings: { title } }: Shot): string =>
  `![${title === "" ? "The workflow" : plain(title)}, as nodes](workflows/${encodeURIComponent(stem(file))}.png)`
