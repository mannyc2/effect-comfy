/** This repo's own oxlint rules, loaded through `jsPlugins` in `.oxlintrc.json`. Each file in `rules/` explains its rule. */
import { Plugin } from "effect-oxlint"
import { dataFirst } from "./rules/data-first.ts"
import { noInvisibleCharacters } from "./rules/no-invisible-characters.ts"
import { noPointFree } from "./rules/no-point-free.ts"
import { noThrowawayResult } from "./rules/no-throwaway-result.ts"
import { recordGet } from "./rules/record-get.ts"
import { searchParams } from "./rules/search-params.ts"
import { wellFormed } from "./rules/well-formed.ts"

export default Plugin.define({
  name: "effect-comfy",
  rules: {
    "no-point-free": noPointFree,
    "data-first": dataFirst,
    "record-get": recordGet,
    "no-invisible-characters": noInvisibleCharacters,
    "well-formed": wellFormed,
    "search-params": searchParams,
    "no-throwaway-result": noThrowawayResult
  }
})
