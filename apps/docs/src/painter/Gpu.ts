/**
 * The little of WebGL2 that the painter needs: programs that compile without
 * holding up the page, textures to draw into, and work in portions, so that a
 * slow GPU can draw the page between them.
 */
import { Array, Duration, Effect, type Record } from "effect"
import { PainterUnavailable } from "./PainterUnavailable.ts"

/** A texture to draw into and read from. */
export interface Sheet {
  readonly framebuffer: WebGLFramebuffer
  readonly texture: WebGLTexture
  readonly width: number
  readonly height: number
}

/** A place to draw with smooth edges and depth. It is copied to a sheet to be read. */
export interface Easel {
  readonly framebuffer: WebGLFramebuffer
  readonly color: WebGLRenderbuffer
  readonly depth: WebGLRenderbuffer
  readonly width: number
  readonly height: number
}

export interface Recipe {
  readonly vertex: string
  readonly fragment: string
  /** The textures it reads, in the order that `use` takes them. */
  readonly textures: ReadonlyArray<string>
}

/** Work for the GPU: how much it is, and how to draw the part of it between two shares from 0 to 1. */
export interface Stroke {
  readonly cost: number
  readonly draw: (from: number, to: number) => void
}

/** Work that cannot be parted. */
export const whole = (cost: number, draw: () => void): Stroke => ({
  cost,
  draw: (_, to) => {
    if (to === 1) draw()
  }
})

const unsupported = (detail: string) => new PainterUnavailable({ reason: "unsupported", detail })

/** How long a portion of work should keep the GPU, in milliseconds. */
const portion = 16

export const makeGpu = Effect.fnUntraced(function* <Name extends string>(
  canvas: OffscreenCanvas,
  recipes: Record.ReadonlyRecord<Name, Recipe>
) {
  const context = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false })
  if (context === null) return yield* unsupported("this browser has no WebGL2.")
  const gl = context
  yield* Effect.addFinalizer(() => Effect.sync(() => gl.getExtension("WEBGL_lose_context")?.loseContext()))
  const floats = gl.getExtension("EXT_color_buffer_float") ?? gl.getExtension("EXT_color_buffer_half_float")
  if (floats === null) return yield* unsupported("this GPU cannot draw into textures of floating point numbers.")

  /** Fails once the browser has taken the GPU away. */
  const present = Effect.suspend(() =>
    gl.isContextLost()
      ? new PainterUnavailable({ reason: "lost", detail: "the browser took the GPU away." })
      : Effect.void
  )

  // ---- Programs.

  const parallel = gl.getExtension("KHR_parallel_shader_compile")
  const programs = new Map<
    Name,
    { readonly program: WebGLProgram; readonly places: Map<string, WebGLUniformLocation | null> }
  >()

  const compile = ({ fragment, vertex }: Recipe): WebGLProgram => {
    const program = gl.createProgram()
    Array.forEach([vertex, fragment], (source, i) => {
      const shader = gl.createShader(i === 0 ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER)
      if (shader === null) return
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
    })
    gl.linkProgram(program)
    return program
  }

  const complaints = (program: WebGLProgram) =>
    Array.join(
      [
        gl.getProgramInfoLog(program) ?? "",
        ...Array.map(gl.getAttachedShaders(program) ?? [], (shader) => gl.getShaderInfoLog(shader) ?? "")
      ],
      " "
    )

  /** Waits for a program that is being compiled. Asking for more than how far it is would hold the page up until it is done. */
  const linked = Effect.fnUntraced(function* (name: Name, program: WebGLProgram) {
    if (parallel === null) yield* Effect.sleep("1 millis")
    else {
      yield* Effect.sleep("4 millis").pipe(
        Effect.repeat({ until: () => gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR) !== false })
      )
    }
    yield* present
    yield* gl.getProgramParameter(program, gl.LINK_STATUS) === true
      ? Effect.void
      : unsupported(`this GPU refuses the shader "${name}": ${complaints(program)}`)
  })

  /** Compiles those that have not been yet, all at the same time. */
  const ready = Effect.fnUntraced(function* (names: ReadonlyArray<Name>) {
    const missing = Array.filter(names, (name) => !programs.has(name))
    const started = Array.map(missing, (name) => [name, compile(recipes[name])] as const)
    for (const [name, program] of started) {
      yield* linked(name, program)
      gl.useProgram(program)
      gl.uniformBlockBinding(program, gl.getUniformBlockIndex(program, "Layout"), 0)
      Array.forEach(recipes[name].textures, (texture, unit) => {
        gl.uniform1i(gl.getUniformLocation(program, texture), unit)
      })
      programs.set(name, { program, places: new Map() })
    }
  })

  /** Takes a program up, with its textures. It has to be `ready`. Returns where its uniforms are. */
  const use = (name: Name, ...textures: ReadonlyArray<WebGLTexture>) => {
    const found = programs.get(name)
    gl.useProgram(found?.program ?? null)
    Array.forEach(textures, (texture, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, texture)
    })
    return (uniform: string): WebGLUniformLocation | null => {
      if (found === undefined) return null
      const known = found.places.get(uniform)
      if (known !== undefined) return known
      const place = gl.getUniformLocation(found.program, uniform)
      found.places.set(uniform, place)
      return place
    }
  }

  // ---- Places to draw.

  const sheet = (width: number, height: number, format: "bytes" | "floats", levels = 1): Sheet => {
    const texture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texStorage2D(gl.TEXTURE_2D, levels, format === "bytes" ? gl.RGBA8 : gl.RGBA16F, width, height)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    const framebuffer = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    return { framebuffer, texture, width, height }
  }

  const samples = Math.min(4, Number(gl.getParameter(gl.MAX_SAMPLES)))
  const easel = (width: number, height: number): Easel => {
    const framebuffer = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    const attach = (format: number, attachment: number) => {
      const buffer = gl.createRenderbuffer()
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer)
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer)
      return buffer
    }
    return {
      framebuffer,
      color: attach(gl.RGBA8, gl.COLOR_ATTACHMENT0),
      depth: attach(gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT),
      width,
      height
    }
  }

  const discardSheet = ({ framebuffer, texture }: Sheet) => {
    gl.deleteFramebuffer(framebuffer)
    gl.deleteTexture(texture)
  }
  const discardEasel = ({ color, depth, framebuffer }: Easel) => {
    gl.deleteFramebuffer(framebuffer)
    gl.deleteRenderbuffer(color)
    gl.deleteRenderbuffer(depth)
  }

  const into = (target: Sheet | Easel) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer)
    gl.viewport(0, 0, target.width, target.height)
  }

  /** Copies an easel to a sheet of its size, and makes the smaller versions that the sheet has room for. */
  const copy = (from: Easel, to: Sheet, smaller: boolean) => {
    const { height, width } = from
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.framebuffer)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to.framebuffer)
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    if (!smaller) return
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, to.texture)
    gl.generateMipmap(gl.TEXTURE_2D)
  }

  // ---- Work in portions.

  /** Waits until the GPU has done all it was given. What a fence says changes only between two turns of the event loop. */
  const settled = Effect.gen(function* () {
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    gl.flush()
    if (fence !== null) {
      yield* Effect.sleep("1 millis").pipe(
        Effect.repeat({ until: () => gl.clientWaitSync(fence, 0, 0) !== gl.TIMEOUT_EXPIRED })
      )
      gl.deleteSync(fence)
    }
    yield* present
  })

  /** How much work fits a portion. It starts low, and follows what portions take. */
  let fits = 6
  const work = Effect.fnUntraced(function* (strokes: ReadonlyArray<Stroke>) {
    let given = 0
    for (const { cost, draw } of strokes) {
      let done = 0
      while (done < 1) {
        const next = cost > 0 ? Math.min(1, done + Math.max(0.1, (fits - given) / cost)) : 1
        draw(done, next)
        given += cost * (next - done)
        done = next
        if (given < fits) continue
        const [taken] = yield* Effect.timed(settled)
        fits = Math.max(2, (fits + (given * portion) / Math.max(1, Duration.toMillis(taken))) / 2)
        given = 0
      }
    }
    if (given > 0) yield* settled
  })

  return { gl, ready, use, sheet, easel, discardSheet, discardEasel, into, copy, work }
})
