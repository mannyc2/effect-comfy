/** The parts of the site at work. Few visit it, so it loads with the first visit. */
import { Component } from "effect/ui"

export const Design = Component.lazy("Design", () => import("../design/DesignPage.ts").then((module) => module.Design))
