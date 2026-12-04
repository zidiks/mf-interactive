// Real-time WebGL 3D slightly crumpled paper prescription renderer (Left Layer of Electronic Prescriptions).
// - Subdivided 3D paper mesh with natural pocket fold, diagonal corner creases, subtle organic crumples & curled corners
// - Finite-difference surface normals + curvature-based crease ambient occlusion for tactile matte paper shading
// - Crisp mipmapped POT texture with 4x anisotropy & graceful <img> fallback

const PAPER_ASPECT = 2588 / 3765; // ~0.6874 portrait prescription sheet
const PAPER_HEIGHT = 1.24;
const PAPER_WIDTH = PAPER_HEIGHT * PAPER_ASPECT;
const PAPER_THICKNESS = 0.004;

const VERT_SRC = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec2 aUv;
attribute float aAo;
attribute float aPart;

uniform mat4 uProj;
uniform mat4 uModel;
uniform mat3 uNormalMat;
uniform float uTime;
uniform vec2 uFlex;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying float vAo;
varying float vPart;

void main() {
  // Subtle real-paper flexing in motion: outer edges & corners lag behind sway like flexible paper in air
  float cx = aUv.x - 0.5;
  float cy = aUv.y - 0.5;
  float edgeX = cx * cx * 4.0; // 0 at center, 1 at left/right edges
  float edgeY = cy * cy * 4.0; // 0 at center, 1 at top/bottom edges
  float cornerWeight = clamp((edgeX + edgeY) * 0.55, 0.0, 1.0);

  // Air-drag bend along horizontal & vertical sway + gentle corner breathing flutter + soft middle-fold hinge
  float wave = sin(uTime * 1.35 + aUv.x * 2.6 + aUv.y * 2.1);
  float bendZ =
    uFlex.x * cx * edgeX * 0.095 +
    uFlex.y * cy * edgeY * 0.075 +
    sin(uTime * 0.95) * abs(cy) * 0.032 +
    wave * cornerWeight * 0.022;

  // Analytical partial derivatives of bendZ for live shifting paper normals
  float dBendDx =
    uFlex.x * (3.0 * cx * cx * 4.0) * 0.095 +
    (cos(uTime * 1.35 + aUv.x * 2.6 + aUv.y * 2.1) * 2.6 * cornerWeight + wave * cx * 4.4) * 0.022;
  float dBendDy =
    -(uFlex.y * (3.0 * cy * cy * 4.0) * 0.075 +
    sin(uTime * 0.95) * sign(cy) * 0.032 +
    (cos(uTime * 1.35 + aUv.x * 2.6 + aUv.y * 2.1) * 2.1 * cornerWeight + wave * cy * 4.4) * 0.022);

  vec3 pos = aPos + vec3(0.0, 0.0, bendZ);
  float sideSign = aPart >= 0.5 ? -1.0 : 1.0;
  vec3 flexedNormal = normalize(aNormal + vec3(-dBendDx, -dBendDy, 0.0) * sideSign * 0.55);

  vec4 wp = uModel * vec4(pos, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(uNormalMat * flexedNormal);
  vUv = aUv;
  vAo = aAo;
  vPart = aPart;
  gl_Position = uProj * wp;
}
`;

const FRAG_SRC = `
precision mediump float;

uniform sampler2D uAlbedo;
uniform vec3 uCameraPos;
uniform vec3 uLightDir;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying float vAo;
varying float vPart;

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(uCameraPos - vWorldPos);
  vec3 L = normalize(uLightDir);
  vec3 Lfill = normalize(vec3(-0.55, -0.25, 0.78));

  // Back of paper sheet (warm archival off-white)
  if (vPart >= 0.5) {
    float ndl = max(dot(N, L), 0.0);
    vec3 backCol = vec3(0.95, 0.91, 0.83) * (0.74 + 0.32 * ndl) * vAo;
    gl_FragColor = vec4(clamp(backCol, 0.0, 1.0), 1.0);
    return;
  }

  vec3 albedo = texture2D(uAlbedo, vUv).rgb;
  // Gentle warm archival paper lift & exposure boost while keeping ink crisp
  albedo = pow(albedo, vec3(0.93)) * vec3(1.06, 1.025, 0.955);

  // Matte paper diffuse: warm key light with soft wrap + warm ambient fill
  float ndlRaw = dot(N, L);
  float wrapDiffuse = clamp((ndlRaw + 0.34) / 1.34, 0.0, 1.0);
  float fillDiffuse = max(dot(N, Lfill), 0.0);

  // Subtle grazing paper fiber sheen (soft matte, non-glossy)
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.6) * 0.04;

  // Subtle aged paper edge darkening
  float edgeDist = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
  float edgeWear = mix(0.94, 1.0, smoothstep(0.0, 0.04, edgeDist));

  // Higher exposure + warm tone while preserving 3D fold & crease depth
  vec3 keyLight = vec3(1.13, 1.08, 0.99) * (0.58 + 0.58 * wrapDiffuse);
  vec3 fillLight = vec3(1.04, 1.00, 0.93) * (fillDiffuse * 0.14);
  vec3 color = albedo * (keyLight + fillLight) * mix(0.84, 1.0, vAo) * edgeWear + vec3(1.0, 0.97, 0.91) * fresnel;

  // Soft shoulder roll-off so highlights stay creamy paper-white instead of harsh clipping
  color = color / (1.0 + max(color - vec3(0.90), vec3(0.0)) * 0.55);

  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

function mat4Perspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY * 0.5);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function mat4Model(rx, ry, rz, tx, ty, tz) {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  const m00 = cy * cz + sy * sx * sz;
  const m01 = -cy * sz + sy * sx * cz;
  const m02 = sy * cx;

  const m10 = cx * sz;
  const m11 = cx * cz;
  const m12 = -sx;

  const m20 = -sy * cz + cy * sx * sz;
  const m21 = sy * sz + cy * sx * cz;
  const m22 = cy * cx;

  return new Float32Array([
    m00, m10, m20, 0,
    m01, m11, m21, 0,
    m02, m12, m22, 0,
    tx, ty, tz, 1,
  ]);
}

function mat3FromMat4(m) {
  return new Float32Array([
    m[0], m[1], m[2],
    m[4], m[5], m[6],
    m[8], m[9], m[10],
  ]);
}

// Smooth V-shaped paper crease profile (ridge/valley with crisp yet non-aliasing bend)
function creaseRidge(dist, sharpness = 0.035) {
  return Math.hypot(dist, sharpness) - sharpness;
}

// Deterministic slightly-crumpled paper heightfield z(u, v) in model space
function paperHeight(u, v) {
  const x = u - 0.5;
  const y = v - 0.5;

  // 1. Subtle natural sheet bow & lifted corners (reads immediately in 3D silhouette)
  let z =
    -0.022 * (x * x * 2.2) +
    0.016 * Math.sin((u - 0.2) * Math.PI * 1.15) * Math.cos((v - 0.5) * Math.PI * 0.9);

  // Lifted top-right & bottom-left corners
  const tr = Math.max(0, (u - 0.62) + (0.36 - v));
  const bl = Math.max(0, (0.36 - u) + (v - 0.64));
  const tl = Math.max(0, (0.32 - u) + (0.30 - v));
  z += tr * tr * 0.16;
  z += bl * bl * 0.14;
  z -= tl * tl * 0.08;

  // 2. Soft horizontal pocket fold across middle (like a prescription folded in half once)
  const foldY = v - (0.51 + 0.022 * Math.sin(u * 4.2));
  z -= creaseRidge(foldY, 0.028) * 0.075;

  // 3. Secondary gentle diagonal crease across lower-right & upper-left
  const diag1 = (u * 0.72 + v * 0.69) - 0.96;
  const diag1Mask = Math.exp(-Math.pow((u - 0.74) * 2.1, 2) - Math.pow((v - 0.68) * 1.9, 2));
  z += (0.045 - creaseRidge(diag1, 0.024) * 0.11) * diag1Mask * 0.65;

  const diag2 = (u * 0.64 - v * 0.77) + 0.08;
  const diag2Mask = Math.exp(-Math.pow((u - 0.28) * 2.0, 2) - Math.pow((v - 0.32) * 1.8, 2));
  z -= (0.04 - creaseRidge(diag2, 0.026) * 0.09) * diag2Mask * 0.55;

  // 4. Organic multi-scale paper crumples (tactile, readable, never over-distorted)
  const c1 = Math.sin(u * 9.5 + v * 5.8 + 0.4) * Math.cos(u * 4.3 - v * 8.2 + 1.1);
  const c2 = Math.sin(u * 15.2 - v * 12.4 + 2.3) * Math.sin(u * 7.6 + v * 14.1 + 0.7);
  const c3 = Math.abs(Math.sin(u * 6.8 + v * 9.2 + 0.9)) - 0.5;
  const c4 = Math.abs(Math.cos(u * 11.4 - v * 6.5 + 1.7)) - 0.5;

  z += c1 * 0.0145 + c2 * 0.0065 + c3 * 0.011 + c4 * 0.0075;

  return z;
}

function buildPaperGeometry() {
  const cols = 42;
  const rows = 60;
  const hw = PAPER_WIDTH * 0.5;
  const hh = PAPER_HEIGHT * 0.5;

  const grid = Array.from({ length: rows + 1 }, () => new Array(cols + 1));

  // Sample positions
  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    const y = (0.5 - v) * PAPER_HEIGHT;
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      const x = (u - 0.5) * PAPER_WIDTH;
      const z = paperHeight(u, v);
      grid[r][c] = { x, y, z, u, v, nx: 0, ny: 0, nz: 1, ao: 1 };
    }
  }

  // Compute smooth normals & curvature-based crease AO
  const du = 1 / cols;
  const dv = 1 / rows;
  const dxStep = PAPER_WIDTH * du;
  const dyStep = PAPER_HEIGHT * dv;

  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const cL = Math.max(0, c - 1);
      const cR = Math.min(cols, c + 1);
      const rU = Math.max(0, r - 1);
      const rD = Math.min(rows, r + 1);

      const dzdx = (grid[r][cR].z - grid[r][cL].z) / ((cR - cL) * dxStep);
      const dzdy = (grid[rU][c].z - grid[rD][c].z) / ((rD - rU) * dyStep);

      // Normal of z = f(x, y) is (-dz/dx, -dz/dy, 1)
      let nx = -dzdx;
      let ny = -dzdy;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;

      // Local concavity -> subtle darkening inside crease valleys
      const avgZ = (grid[r][cL].z + grid[r][cR].z + grid[rU][c].z + grid[rD][c].z) * 0.25;
      const concavity = Math.max(0, avgZ - grid[r][c].z);
      const ao = Math.max(0.78, Math.min(1.0, 1.0 - concavity * 28.0));

      grid[r][c].nx = nx;
      grid[r][c].ny = ny;
      grid[r][c].nz = nz;
      grid[r][c].ao = ao;
    }
  }

  const verts = [];
  const push = (p, zOff, flipNormal, part) => {
    const s = flipNormal ? -1 : 1;
    verts.push(
      p.x, p.y, p.z + zOff,
      p.nx * s, p.ny * s, p.nz * s,
      p.u, p.v,
      p.ao,
      part
    );
  };

  // Front face (CCW)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = grid[r][c];
      const b = grid[r + 1][c];
      const d = grid[r][c + 1];
      const e = grid[r + 1][c + 1];
      push(a, 0, false, 0);
      push(b, 0, false, 0);
      push(d, 0, false, 0);

      push(d, 0, false, 0);
      push(b, 0, false, 0);
      push(e, 0, false, 0);
    }
  }

  // Back face (reversed winding, slight thickness offset)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = grid[r][c];
      const b = grid[r + 1][c];
      const d = grid[r][c + 1];
      const e = grid[r + 1][c + 1];
      push(a, -PAPER_THICKNESS, true, 1);
      push(d, -PAPER_THICKNESS, true, 1);
      push(b, -PAPER_THICKNESS, true, 1);

      push(d, -PAPER_THICKNESS, true, 1);
      push(e, -PAPER_THICKNESS, true, 1);
      push(b, -PAPER_THICKNESS, true, 1);
    }
  }

  return new Float32Array(verts);
}

function buildPaperTextureCanvas(img) {
  const w = 1024;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#dddad2';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  return canvas;
}

function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const err = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error('Shader compile failed: ' + err);
  }
  return s;
}

export class RxPaper3D {
  #container;
  #canvas;
  #gl = null;
  #program = null;
  #vbo = null;
  #vertCount = 0;
  #albedoTex = null;
  #loc = null;
  #ready = false;

  #raf = null;
  #startTime = performance.now();
  #resizeObserver = null;
  #destroyed = false;

  constructor(container, imageUrl = './assets/art/rx-paper.jpg') {
    this.#container = container;
    this.#canvas = document.createElement('canvas');
    this.#canvas.className = 'rx-paper-gl-canvas';
    container.append(this.#canvas);

    if (this.#initGL()) {
      this.#resize();
      this.#resizeObserver = new ResizeObserver(() => this.#resize());
      this.#resizeObserver.observe(container);
      this.#loadTexture(imageUrl);
      this.#startLoop();
    } else {
      this.#canvas.remove();
      const img = document.createElement('img');
      img.className = 'rx-paper-fallback';
      img.src = imageUrl;
      img.alt = 'Бумажный рецепт врача';
      container.prepend(img);
    }
  }

  destroy() {
    this.#destroyed = true;
    if (this.#raf !== null) {
      cancelAnimationFrame(this.#raf);
      this.#raf = null;
    }
    this.#resizeObserver?.disconnect();
    const gl = this.#gl;
    if (gl) {
      if (this.#albedoTex) gl.deleteTexture(this.#albedoTex);
      if (this.#vbo) gl.deleteBuffer(this.#vbo);
      if (this.#program) gl.deleteProgram(this.#program);
    }
  }

  #initGL() {
    const gl = this.#canvas.getContext('webgl', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
    });
    if (!gl) return false;
    this.#gl = gl;

    try {
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog);
        return false;
      }
      this.#program = prog;
    } catch {
      return false;
    }

    const verts = buildPaperGeometry();
    this.#vertCount = verts.length / 10;
    this.#vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

    const p = this.#program;
    this.#loc = {
      aPos: gl.getAttribLocation(p, 'aPos'),
      aNormal: gl.getAttribLocation(p, 'aNormal'),
      aUv: gl.getAttribLocation(p, 'aUv'),
      aAo: gl.getAttribLocation(p, 'aAo'),
      aPart: gl.getAttribLocation(p, 'aPart'),
      uProj: gl.getUniformLocation(p, 'uProj'),
      uModel: gl.getUniformLocation(p, 'uModel'),
      uNormalMat: gl.getUniformLocation(p, 'uNormalMat'),
      uTime: gl.getUniformLocation(p, 'uTime'),
      uFlex: gl.getUniformLocation(p, 'uFlex'),
      uCameraPos: gl.getUniformLocation(p, 'uCameraPos'),
      uLightDir: gl.getUniformLocation(p, 'uLightDir'),
      uAlbedo: gl.getUniformLocation(p, 'uAlbedo'),
    };

    gl.useProgram(p);
    const stride = 10 * 4;
    gl.enableVertexAttribArray(this.#loc.aPos);
    gl.vertexAttribPointer(this.#loc.aPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(this.#loc.aNormal);
    gl.vertexAttribPointer(this.#loc.aNormal, 3, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(this.#loc.aUv);
    gl.vertexAttribPointer(this.#loc.aUv, 2, gl.FLOAT, false, stride, 6 * 4);
    gl.enableVertexAttribArray(this.#loc.aAo);
    gl.vertexAttribPointer(this.#loc.aAo, 1, gl.FLOAT, false, stride, 8 * 4);
    gl.enableVertexAttribArray(this.#loc.aPart);
    gl.vertexAttribPointer(this.#loc.aPart, 1, gl.FLOAT, false, stride, 9 * 4);
    gl.uniform1i(this.#loc.uAlbedo, 0);

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.clearColor(0, 0, 0, 0);
    return true;
  }

  #uploadTexture(sourceCanvas) {
    const gl = this.#gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const aniso = gl.getExtension('EXT_texture_filter_anisotropic')
      || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    if (aniso) {
      const maxAniso = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, maxAniso));
    }
    return tex;
  }

  #loadTexture(url) {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (this.#destroyed || !this.#gl) return;
      const canvas = buildPaperTextureCanvas(img);
      this.#albedoTex = this.#uploadTexture(canvas);
      this.#ready = true;
    };
    img.src = url;
  }

  #resize() {
    if (!this.#gl) return;
    const rect = this.#container.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width || 460));
    const h = Math.max(320, Math.round(w * 1.18));
    const dpr = Math.min(window.devicePixelRatio || 1, 1.35);
    this.#canvas.width = Math.round(w * dpr);
    this.#canvas.height = Math.round(h * dpr);
    this.#canvas.style.width = w + 'px';
    this.#canvas.style.height = h + 'px';
    this.#gl.viewport(0, 0, this.#canvas.width, this.#canvas.height);
  }

  #startLoop() {
    const tick = now => {
      if (this.#destroyed) return;
      this.#raf = requestAnimationFrame(tick);
      if (!this.#ready) return;
      this.#render((now - this.#startTime) * 0.001);
    };
    this.#raf = requestAnimationFrame(tick);
  }

  #render(t) {
    const gl = this.#gl;
    const loc = this.#loc;
    const aspect = this.#canvas.width / Math.max(1, this.#canvas.height);

    // Gentle organic 3D sway & float + coupled air-drag paper flex
    const ry = Math.sin(t * 0.64 + 1.1) * 0.22 + Math.sin(t * 0.29) * 0.04;
    const rx = Math.cos(t * 0.51 + 0.5) * 0.10 + Math.sin(t * 0.24) * 0.025;
    const rz = -0.04 + Math.sin(t * 0.39) * 0.02;
    const floatY = Math.sin(t * 0.96 + 0.8) * 0.022;

    // Angular velocity derivatives drive realistic flexible paper lag at edges/corners
    const dry = Math.cos(t * 0.64 + 1.1) * 0.22 * 0.64 + Math.cos(t * 0.29) * 0.04 * 0.29;
    const drx = -Math.sin(t * 0.51 + 0.5) * 0.10 * 0.51 + Math.cos(t * 0.24) * 0.025 * 0.24;
    const flexX = -dry * 3.8;
    const flexY = drx * 4.2;

    const camZ = 2.58;
    const proj = mat4Perspective(32 * Math.PI / 180, aspect, 0.1, 20);
    const model = mat4Model(rx, ry, rz, 0, floatY, -camZ);
    const normalMat = mat3FromMat4(model);

    // Warm angled directional light so creases & folds cast crisp highlights and shadows
    const lx = 0.48, ly = 0.52, lz = 0.71;
    const lLen = Math.hypot(lx, ly, lz);

    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.#program);

    gl.uniformMatrix4fv(loc.uProj, false, proj);
    gl.uniformMatrix4fv(loc.uModel, false, model);
    gl.uniformMatrix3fv(loc.uNormalMat, false, normalMat);
    gl.uniform1f(loc.uTime, t);
    gl.uniform2f(loc.uFlex, flexX, flexY);
    gl.uniform3f(loc.uCameraPos, 0, 0, 0);
    gl.uniform3f(loc.uLightDir, lx / lLen, ly / lLen, lz / lLen);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.#albedoTex);

    gl.drawArrays(gl.TRIANGLES, 0, this.#vertCount);
  }
}
