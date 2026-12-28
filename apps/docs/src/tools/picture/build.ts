/** Files for a repository that has workflows in it: GitHub draws each of them, set as the picture here is. */
import { Array, String } from "effect"
import { fileFlagsOf, lookOf, program } from "./flags.ts"
import { type Shot, stem } from "./shot.ts"

const indent = "              "

/** Where the job is in a repository. */
export const actionFile = "draw-workflows.yml"

/** What a drawing is called. A result of the workflow can be there as well, by the name of its file. */
const ending = ".workflow.png"

/** A job for GitHub Actions. What is of one workflow alone, such as its title and its result, stays out of it. */
export const actionOf = (shot: Shot): string => {
  const options = Array.join(
    [
      "--object-info object_info.json",
      ...lookOf(shot.settings, true),
      ...fileFlagsOf(shot),
      `--out "\${file%.json}${ending}"`
    ],
    ` \\\n${indent}`
  )
  return Array.join(
    [
      "name: Draw the workflows",
      "on:",
      "  push:",
      "    branches: [main]",
      "    paths:",
      "      - workflows/*.json",
      "      - object_info.json",
      `      - .github/workflows/${actionFile}`,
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
  `![${title === "" ? "The workflow" : plain(title)}, as nodes](workflows/${encodeURIComponent(stem(file))}${ending})`
