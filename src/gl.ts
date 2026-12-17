// Minimal WebGL2 helpers.

export class ShaderError extends Error {}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s) ?? "";
    const numbered = source.split("\n").map((l, i) => `${String(i + 1).padStart(4)} ${l}`).join("\n");
    gl.deleteShader(s);
    console.error(numbered);
    throw new ShaderError(log);
  }
  return s;
}

export class Program {
  readonly program: WebGLProgram;
  private locations = new Map<string, WebGLUniformLocation | null>();

  constructor(private gl: WebGL2RenderingContext, [vs, fs]: readonly [string, string]) {
    const p = gl.createProgram()!;
    const v = compile(gl, gl.VERTEX_SHADER, vs), f = compile(gl, gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    gl.linkProgram(p);
    gl.deleteShader(v);
    gl.deleteShader(f);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new ShaderError(gl.getProgramInfoLog(p) ?? "link failed");
    this.program = p;
  }

  use() { this.gl.useProgram(this.program); return this; }
  dispose() { this.gl.deleteProgram(this.program); }

  private loc(name: string) {
    if (!this.locations.has(name)) this.locations.set(name, this.gl.getUniformLocation(this.program, name));
    return this.locations.get(name)!;
  }

  /** Set uniforms; numbers are floats unless listed in `ints`. Unused names are ignored. */
  set(values: Record<string, number | ArrayLike<number> | boolean>, ints: readonly string[] = []) {
    const gl = this.gl;
    for (const [name, v] of Object.entries(values)) {
      const l = this.loc(name);
      if (l === null) continue;
      if (typeof v === "boolean" || ints.includes(name)) { gl.uniform1i(l, Number(v)); continue; }
      if (typeof v === "number") { gl.uniform1f(l, v); continue; }
      if (name.endsWith("[0]")) { gl.uniform3fv(l, v as Float32List); continue; }   // a vec3 array, such as a palette
      switch (v.length) {
        case 2: gl.uniform2fv(l, v as Float32List); break;
        case 3: gl.uniform3fv(l, v as Float32List); break;
        case 4: gl.uniform4fv(l, v as Float32List); break;
        case 9: gl.uniformMatrix3fv(l, false, v as Float32List); break;
        case 16: gl.uniformMatrix4fv(l, false, v as Float32List); break;
        default: throw new Error(`uniform ${name} has unsupported length ${v.length}`);
      }
    }
    return this;
  }
}

export function dataTexture(
  gl: WebGL2RenderingContext, width: number, height: number, data: Float32Array | Uint32Array,
): WebGLTexture {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  if (data instanceof Float32Array) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, width, height, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, data);
  return t;
}

/**
 * The scene targets: an opaque layer (background and clusters) with a depth
 * buffer, and two float colour attachments for weighted blended OIT that share
 * that depth buffer, so walls and filaments are hidden behind clusters.
 */
export class OitTarget {
  fbo: WebGLFramebuffer;
  accum: WebGLTexture;
  reveal: WebGLTexture;
  opaqueFbo: WebGLFramebuffer;
  opaque: WebGLTexture;
  depth: WebGLRenderbuffer;
  width = 0;
  height = 0;

  constructor(private gl: WebGL2RenderingContext, private format: number) {
    this.fbo = gl.createFramebuffer()!;
    this.accum = gl.createTexture()!;
    this.reveal = gl.createTexture()!;
    this.opaqueFbo = gl.createFramebuffer()!;
    this.opaque = gl.createTexture()!;
    this.depth = gl.createRenderbuffer()!;
  }

  resize(width: number, height: number) {
    if (width === this.width && height === this.height) return;
    const gl = this.gl;
    this.width = width;
    this.height = height;
    for (const t of [this.accum, this.reveal]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const type = this.format === gl.RGBA32F ? gl.FLOAT : gl.HALF_FLOAT;
      gl.texImage2D(gl.TEXTURE_2D, 0, this.format, width, height, 0, gl.RGBA, type, null);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.opaque);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.opaqueFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.opaque, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depth);
    const opaqueStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.accum, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.reveal, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depth);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE || opaqueStatus !== gl.FRAMEBUFFER_COMPLETE)
      throw new Error(`scene framebuffer incomplete (${status}, ${opaqueStatus})`);
  }

}
