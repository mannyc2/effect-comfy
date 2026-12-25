/** The lab as the page has it: its pictures are the site's. */
import { bytesAt } from "../bytesAt.ts"
import * as Lab from "./lab.ts"

export const make = Lab.make((file) => bytesAt(file))
