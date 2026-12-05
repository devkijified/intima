'use client';

/**
 * The Soft glow picture pass (Phase 2, item 2.6), client only.
 *
 * Phase 1 gated the old glow on CanvasRenderingContext2D.filter,
 * which iOS Safari does not have, so the control hid on the very
 * phones it was for. This replaces the 2D canvas filter with a
 * WebGL fragment shader pass, which iOS 16 Safari does support:
 * the camera video becomes a texture, one fragment shader grades
 * it (brightness, contrast, warmth) and optionally softens it by
 * mixing in a light 4-tap blur. The graded canvas is what
 * captureStream publishes. Softening is a blur mix only, 0 to
 * 0.6: it never warps, reshapes, or moves a single pixel, so
 * faces and bodies keep their true shape, always.
 */

const VERT = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_soften;

vec3 grade(vec3 c) {
  c = vec3(c.r * 1.04, c.g, c.b * 0.97);
  c = (c - 0.5) * 1.03 + 0.5;
  c *= 1.07;
  return c;
}

void main() {
  vec4 sharp = texture2D(u_tex, v_uv);
  vec3 col = grade(sharp.rgb);
  if (u_soften > 0.001) {
    vec3 blur = texture2D(u_tex, v_uv + vec2(u_texel.x * 1.5, 0.0)).rgb
      + texture2D(u_tex, v_uv - vec2(u_texel.x * 1.5, 0.0)).rgb
      + texture2D(u_tex, v_uv + vec2(0.0, u_texel.y * 1.5)).rgb
      + texture2D(u_tex, v_uv - vec2(0.0, u_texel.y * 1.5)).rgb;
    blur = grade(blur * 0.25);
    col = mix(col, blur, u_soften);
  }
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), sharp.a);
}
`;

export interface GlowProcessor {
  /** Draw the current video frame through the shader. */
  draw: (video: HTMLVideoElement) => void;
  /** Skin softening amount, 0 to 0.6. */
  setSoften: (v: number) => void;
  dispose: () => void;
}

/**
 * The gate that replaces the old canvas-filter test: the glow
 * control shows only where captureStream exists AND a WebGL
 * context can actually be created.
 */
export function webglGlowSupported(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    if (typeof HTMLCanvasElement === 'undefined') return false;
    if (!('captureStream' in HTMLCanvasElement.prototype)) return false;
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return false;
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch {
    return false;
  }
}

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

/**
 * Build the processor on a canvas sized to the camera frame.
 * Returns null where WebGL or the shader is unavailable; the
 * caller then falls back to the plain camera, as before.
 */
export function createGlowProcessor(
  canvas: HTMLCanvasElement
): GlowProcessor | null {
  try {
    const gl = (canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: false,
    }) ||
      canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return null;

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return null;
    const program = gl.createProgram();
    if (!program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    const loc = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const uTexel = gl.getUniformLocation(program, 'u_texel');
    const uSoften = gl.getUniformLocation(program, 'u_soften');
    gl.uniform1f(uSoften, 0);
    gl.viewport(0, 0, canvas.width, canvas.height);

    let soften = 0;
    let disposed = false;

    return {
      draw(video: HTMLVideoElement) {
        if (disposed) return;
        if (video.readyState < 2 || video.videoWidth === 0) return;
        try {
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            video
          );
          gl.uniform2f(uTexel, 1 / video.videoWidth, 1 / video.videoHeight);
          gl.uniform1f(uSoften, soften);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        } catch {
          /* a dropped frame is fine */
        }
      },
      setSoften(v: number) {
        soften = Math.min(0.6, Math.max(0, v));
      },
      dispose() {
        disposed = true;
        try {
          gl.deleteTexture(tex);
          gl.deleteBuffer(buffer);
          gl.deleteProgram(program);
          const lose = gl.getExtension('WEBGL_lose_context');
          if (lose) lose.loseContext();
        } catch {
          /* already gone */
        }
      },
    };
  } catch {
    return null;
  }
}
