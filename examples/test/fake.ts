/**
 * The fake ComfyUI the examples' tests run against.
 *
 * TEMPORARY: until `effect-comfy/testing` lands, this re-exports the
 * library's own test fake. The tests import the fake from here only, so
 * moving to `effect-comfy/testing` changes this file alone.
 */
export * as FakeComfy from "../../packages/effect-comfy/test/FakeComfy.ts"
export * as Png from "../../packages/effect-comfy/test/fixtures/png.ts"
export * as Workflows from "../../packages/effect-comfy/test/fixtures/workflows.ts"
