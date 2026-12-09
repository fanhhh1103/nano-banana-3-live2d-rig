/**
 * B27 DeepSeek Live2D — Real-Time WebGL2 Deformable Mesh Live2D Engine
 *
 * Features:
 * - Per-part subdivided triangle meshes (e.g. 24x24 to 44x42)
 * - Hardware WebGL2 Stencil Buffer eye sclera clipping for crisp pupil gaze tracking
 * - Live2D-style 2.5D cylindrical face turn & depth-layered parallax
 * - Real 2nd-order spring-damper physics (bangs, side locks, back hair, ahoge, whale-fin ears, whale tail, chest/apron)
 * - Live deforming triangle wireframe overlay ("Show Mesh")
 * - Smooth 2.5D Exploded Layer Breakdown mode ("Layer Split")
 */

const VS_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;

uniform mat4 u_mvp;
uniform float u_zOffset;
out vec2 v_uv;

void main() {
  v_uv = a_uv;
  gl_Position = u_mvp * vec4(a_pos.x, a_pos.y, u_zOffset, 1.0);
}
`;

const FS_TEX_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_alpha;
uniform vec4 u_tint;
uniform float u_blush;
uniform vec2 u_blushLeft;
uniform vec2 u_blushRight;
uniform vec2 u_blushRadius;
out vec4 outColor;

void main() {
  vec4 c = texture(u_tex, v_uv);
  if (c.a < 0.004) discard;
  vec3 rgb = c.rgb * u_tint.rgb;

  // Optional procedural anime cheek blush directly on face_base UVs
  if (u_blush > 0.001) {
    vec2 dL = (v_uv - u_blushLeft) / u_blushRadius;
    vec2 dR = (v_uv - u_blushRight) / u_blushRadius;
    float gL = exp(-2.3 * dot(dL, dL));
    float gR = exp(-2.3 * dot(dR, dR));
    float bAmt = clamp((gL + gR) * u_blush * 0.52, 0.0, 0.58);
    // Subtle anime diagonal hatch strokes inside cheeks
    float hatchL = smoothstep(0.45, 0.75, gL) * smoothstep(0.65, 0.92, sin((v_uv.x * 165.0 + v_uv.y * 55.0) * 3.14159));
    float hatchR = smoothstep(0.45, 0.75, gR) * smoothstep(0.65, 0.92, sin((v_uv.x * 165.0 + v_uv.y * 55.0) * 3.14159));
    float hatch = (hatchL + hatchR) * u_blush * 0.22;
    vec3 blushColor = vec3(0.98, 0.44, 0.50);
    vec3 hatchColor = vec3(0.92, 0.30, 0.40);
    rgb = mix(rgb, blushColor, bAmt);
    rgb = mix(rgb, hatchColor, hatch);
  }

  float a = c.a * u_alpha * u_tint.a;
  outColor = vec4(rgb * a, a);
}
`;

const FS_WIRE_SRC = `#version 300 es
precision highp float;
uniform vec4 u_color;
out vec4 outColor;
void main() {
  outColor = vec4(u_color.rgb * u_color.a, u_color.a);
}
`;

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(sh));
  }
  return sh;
}

function createProgram(gl, vsSrc, fsSrc) {
  const prog = gl.createProgram();
  gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(prog));
  }
  return prog;
}

function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function mat4Perspective(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

function mat4Translate(x, y, z) {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  m[12] = x; m[13] = y; m[14] = z;
  return m;
}

function mat4RotateY(rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  const m = new Float32Array(16);
  m[0] = c; m[2] = -s; m[5] = 1; m[8] = s; m[10] = c; m[15] = 1;
  return m;
}

function mat4RotateX(rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  const m = new Float32Array(16);
  m[0] = 1; m[5] = c; m[6] = s; m[9] = -s; m[10] = c; m[15] = 1;
  return m;
}

function mat4Scale(sx, sy, sz) {
  const m = new Float32Array(16);
  m[0] = sx; m[5] = sy; m[10] = sz; m[15] = 1;
  return m;
}

export class Spring1D {
  constructor(stiffness = 120, damping = 12) {
    this.k = stiffness;
    this.c = damping;
    this.x = 0;
    this.v = 0;
  }
  step(target, dt, impulse = 0) {
    const h = Math.min(dt, 0.033);
    const a = -this.k * (this.x - target) - this.c * this.v + impulse;
    this.v += a * h;
    this.x += this.v * h;
    return this.x;
  }
}

export class MeshLayer {
  constructor(gl, def, image) {
    this.gl = gl;
    this.id = def.id;
    this.label = def.label;
    this.group = def.group || 'base';
    this.visible = def.visible !== false;
    this.cols = def.cols || 24;
    this.rows = def.rows || 24;
    this.zOrder = def.zOrder ?? 0;
    this.explodeZ = def.explodeZ ?? 0;
    this.bbox = def.bbox; // [x0, y0, x1, y1] normalized in canvas 0..1
    this.fullW = def.canvasW;
    this.fullH = def.canvasH;
    this.image = image;
    this.wireColor = def.wireColor || [0.35, 0.85, 1.0, 0.42];
    this.clipMaskId = def.clipMaskId || null;
    this.isClipMask = !!def.isClipMask;

    // Create texture
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);

    // Build grid geometry in normalized model space:
    // Model space X: -aspect..+aspect (centered at 0), Y: +1 (top) .. -1 (bottom)
    const aspect = this.fullW / this.fullH;
    const vxCount = (this.cols + 1) * (this.rows + 1);
    this.basePos = new Float32Array(vxCount * 2);
    this.uvNorm = new Float32Array(vxCount * 2); // local u,v in 0..1 within bbox
    this.canvasUV = new Float32Array(vxCount * 2); // full canvas u,v in 0..1
    this.vertexData = new Float32Array(vxCount * 4); // [x, y, u, v] interleaved

    const [bx0, by0, bx1, by1] = this.bbox;
    let idx = 0;
    for (let r = 0; r <= this.rows; r++) {
      const lv = r / this.rows;
      const cy = by0 + lv * (by1 - by0); // 0=top, 1=bottom
      const my = 1.0 - cy * 2.0; // +1=top, -1=bottom
      for (let c = 0; c <= this.cols; c++) {
        const lu = c / this.cols;
        const cx = bx0 + lu * (bx1 - bx0); // 0=left, 1=right
        const mx = (cx * 2.0 - 1.0) * aspect;
        this.basePos[idx * 2 + 0] = mx;
        this.basePos[idx * 2 + 1] = my;
        this.uvNorm[idx * 2 + 0] = lu;
        this.uvNorm[idx * 2 + 1] = lv;
        this.canvasUV[idx * 2 + 0] = cx;
        this.canvasUV[idx * 2 + 1] = cy;

        this.vertexData[idx * 4 + 0] = mx;
        this.vertexData[idx * 4 + 1] = my;
        this.vertexData[idx * 4 + 2] = lu;
        this.vertexData[idx * 4 + 3] = lv;
        idx++;
      }
    }

    // Sample PNG alpha channel on offscreen canvas so Show Mesh hugs the real silhouette like Live2D Cubism!
    const tmpC = document.createElement('canvas');
    const sw = Math.min(256, image.naturalWidth || image.width);
    const sh = Math.min(256, image.naturalHeight || image.height);
    tmpC.width = sw; tmpC.height = sh;
    const tctx = tmpC.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(image, 0, 0, sw, sh);
    const pxData = tctx.getImageData(0, 0, sw, sh).data;

    const quadOpaque = (c, r) => {
      const u0 = Math.max(0, Math.floor(((c - 0.35) / this.cols) * sw));
      const u1 = Math.min(sw - 1, Math.ceil(((c + 1.35) / this.cols) * sw));
      const v0 = Math.max(0, Math.floor(((r - 0.35) / this.rows) * sh));
      const v1 = Math.min(sh - 1, Math.ceil(((r + 1.35) / this.rows) * sh));
      for (let y = v0; y <= v1; y += 2) {
        for (let x = u0; x <= u1; x += 2) {
          if (pxData[(y * sw + x) * 4 + 3] > 18) return true;
        }
      }
      return false;
    };

    // Triangle & silhouette-hugging wireframe indices
    const triIdx = [];
    const wireIdx = [];
    const stride = this.cols + 1;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const i0 = r * stride + c;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        triIdx.push(i0, i2, i1, i1, i2, i3);
        if (quadOpaque(c, r)) {
          wireIdx.push(i0, i1, i0, i2, i1, i2, i1, i3, i2, i3);
        }
      }
    }
    this.triCount = triIdx.length;
    this.wireCount = wireIdx.length;

    // Frame border lines (for exploded 2.5D card view)
    const tl = 0;
    const tr = this.cols;
    const bl = this.rows * stride;
    const br = this.rows * stride + this.cols;
    const borderIdx = [tl, tr, tr, br, br, bl, bl, tl];

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.vertexData, gl.DYNAMIC_DRAW);

    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);

    this.eboTri = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.eboTri);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(triIdx), gl.STATIC_DRAW);

    this.eboWire = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.eboWire);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(wireIdx), gl.STATIC_DRAW);

    this.eboBorder = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.eboBorder);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(borderIdx), gl.STATIC_DRAW);

    gl.bindVertexArray(null);
  }

  deform(deformFn) {
    const n = (this.cols + 1) * (this.rows + 1);
    const out = [0, 0];
    for (let i = 0; i < n; i++) {
      const bx = this.basePos[i * 2];
      const by = this.basePos[i * 2 + 1];
      const lu = this.uvNorm[i * 2];
      const lv = this.uvNorm[i * 2 + 1];
      const cx = this.canvasUV[i * 2];
      const cy = this.canvasUV[i * 2 + 1];
      deformFn(bx, by, lu, lv, cx, cy, out);
      this.vertexData[i * 4 + 0] = out[0];
      this.vertexData[i * 4 + 1] = out[1];
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.vertexData);
  }
}

export class Live2DEngine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      stencil: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true
    });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;

    this.progTex = createProgram(gl, VS_SRC, FS_TEX_SRC);
    this.progWire = createProgram(gl, VS_SRC, FS_WIRE_SRC);

    this.locTex = {
      mvp: gl.getUniformLocation(this.progTex, 'u_mvp'),
      zOffset: gl.getUniformLocation(this.progTex, 'u_zOffset'),
      tex: gl.getUniformLocation(this.progTex, 'u_tex'),
      alpha: gl.getUniformLocation(this.progTex, 'u_alpha'),
      tint: gl.getUniformLocation(this.progTex, 'u_tint'),
      blush: gl.getUniformLocation(this.progTex, 'u_blush'),
      blushLeft: gl.getUniformLocation(this.progTex, 'u_blushLeft'),
      blushRight: gl.getUniformLocation(this.progTex, 'u_blushRight'),
      blushRadius: gl.getUniformLocation(this.progTex, 'u_blushRadius'),
    };
    this.locWire = {
      mvp: gl.getUniformLocation(this.progWire, 'u_mvp'),
      zOffset: gl.getUniformLocation(this.progWire, 'u_zOffset'),
      color: gl.getUniformLocation(this.progWire, 'u_color'),
    };

    this.layers = [];
    this.layerMap = new Map();

    // Camera view state
    this.zoom = 1.05;
    this.panX = 0.0;
    this.panY = -0.02;
    this.explodeT = 0.0; // 0 = assembled Live2D, 1 = 2.5D exploded card stack
    this.showMesh = false;
  }

  addLayer(def, img) {
    const layer = new MeshLayer(this.gl, def, img);
    this.layers.push(layer);
    this.layerMap.set(layer.id, layer);
    return layer;
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(this.canvas.clientWidth * dpr);
    const h = Math.round(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  computeMVP() {
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const fov = 34 * Math.PI / 180;
    const dist = 3.28 / this.zoom;
    const proj = mat4Perspective(fov, aspect, 0.1, 40.0);

    // Smooth camera orbit when explodeT > 0 (turns slightly left-isometric so whale tail on viewer-right stays 100% showcased!)
    const et = this.explodeT;
    const yaw = -et * 0.54;      // turns to showcase back-to-front stack AND keeps right whale tail prominent!
    const pitch = et * 0.08;
    const zoomAdjust = 1.0 - et * 0.16;

    let mv = mat4Translate(this.panX - et * 0.04, this.panY, -dist);
    mv = mat4Multiply(mv, mat4RotateX(pitch));
    mv = mat4Multiply(mv, mat4RotateY(yaw));
    mv = mat4Multiply(mv, mat4Scale(zoomAdjust, zoomAdjust, 1.0));
    return mat4Multiply(proj, mv);
  }

  render(drawList, blushCfg = null) {
    const gl = this.gl;
    this.resize();
    gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const mvp = this.computeMVP();
    const et = this.explodeT;

    for (const item of drawList) {
      const layer = this.layerMap.get(item.id);
      if (!layer || !layer.visible || item.alpha <= 0.004) continue;
      const zOff = et * layer.explodeZ * 0.14;

      // Handle stencil mask write (e.g. eye sclera)
      if (item.writeStencil) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilMask(0xFF);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.stencilFunc(gl.ALWAYS, 1, 0xFF);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
      } else if (item.useStencil) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilMask(0x00);
        gl.stencilFunc(gl.EQUAL, 1, 0xFF);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      } else {
        gl.disable(gl.STENCIL_TEST);
      }

      gl.useProgram(this.progTex);
      gl.uniformMatrix4fv(this.locTex.mvp, false, mvp);
      gl.uniform1f(this.locTex.zOffset, zOff);
      gl.uniform1f(this.locTex.alpha, item.alpha);
      const tint = item.tint || [1, 1, 1, 1];
      gl.uniform4f(this.locTex.tint, tint[0], tint[1], tint[2], tint[3]);

      if (item.applyBlush && blushCfg) {
        gl.uniform1f(this.locTex.blush, item.blushAmount || 0);
        gl.uniform2f(this.locTex.blushLeft, blushCfg.left[0], blushCfg.left[1]);
        gl.uniform2f(this.locTex.blushRight, blushCfg.right[0], blushCfg.right[1]);
        gl.uniform2f(this.locTex.blushRadius, blushCfg.radius[0], blushCfg.radius[1]);
      } else {
        gl.uniform1f(this.locTex.blush, 0.0);
      }

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, layer.tex);
      gl.uniform1i(this.locTex.tex, 0);

      gl.bindVertexArray(layer.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, layer.eboTri);
      gl.drawElements(gl.TRIANGLES, layer.triCount, gl.UNSIGNED_SHORT, 0);

      // Exploded view glass card border
      if (et > 0.08 && !item.noBorder) {
        gl.disable(gl.STENCIL_TEST);
        gl.useProgram(this.progWire);
        gl.uniformMatrix4fv(this.locWire.mvp, false, mvp);
        gl.uniform1f(this.locWire.zOffset, zOff + 0.002);
        const bc = layer.wireColor;
        gl.uniform4f(this.locWire.color, bc[0], bc[1], bc[2], et * 0.55);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, layer.eboBorder);
        gl.drawElements(gl.LINES, 8, gl.UNSIGNED_SHORT, 0);
      }
    }

    gl.disable(gl.STENCIL_TEST);

    // Optional live deforming mesh wireframe overlay
    if (this.showMesh) {
      gl.useProgram(this.progWire);
      gl.uniformMatrix4fv(this.locWire.mvp, false, mvp);
      for (const item of drawList) {
        const layer = this.layerMap.get(item.id);
        if (!layer || !layer.visible || item.alpha <= 0.15 || item.hideWire) continue;
        const zOff = et * layer.explodeZ * 0.14 + 0.004;
        gl.uniform1f(this.locWire.zOffset, zOff);
        const wc = layer.wireColor;
        gl.uniform4f(this.locWire.color, wc[0], wc[1], wc[2], wc[3]);
        gl.bindVertexArray(layer.vao);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, layer.eboWire);
        gl.drawElements(gl.LINES, layer.wireCount, gl.UNSIGNED_SHORT, 0);
      }
    }
    gl.bindVertexArray(null);
  }
}
