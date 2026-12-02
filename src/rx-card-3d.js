// Optimized real-time WebGL 3D plastic card renderer for the Electronic Prescriptions module.
// - Crisp mipmapped albedo (1024x1024 POT, 4x anisotropy) + lightweight 512x256 pre-baked emboss/normal map
// - Only 4 texture taps per pixel & cached GL locations for smooth 60fps on integrated laptop GPUs
// - Satin-matte laminated card body with genuinely glossy 3D embossed lettering & live directional shadows

const CARD_ASPECT = 1503 / 923;
const CARD_THICKNESS = 0.024;
const CORNER_RADIUS = 0.056;

const VERT_SRC = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec2 aUv;
attribute float aPart;

uniform mat4 uProj;
uniform mat4 uModel;
uniform mat3 uNormalMat;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying float vPart;

void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(uNormalMat * aNormal);
  vUv = aUv;
  vPart = aPart;
  gl_Position = uProj * wp;
}
`;

const FRAG_SRC = `
precision mediump float;

uniform sampler2D uAlbedo;
uniform sampler2D uEmboss; // R = letter mask, G = soft bevel height, B = normalX, A = normalY
uniform vec3 uCameraPos;
uniform vec3 uLightDir;
uniform vec3 uLocalLightDir;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying float vPart;

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(uCameraPos - vWorldPos);
  vec3 L = normalize(uLightDir);

  // Rounded plastic card edge
  if (vPart > 0.5 && vPart < 1.5) {
    float ndl = max(dot(N, L), 0.0);
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 32.0);
    vec3 col = vec3(0.24, 0.52, 0.84) * (0.54 + 0.48 * ndl) + vec3(0.85, 0.94, 1.0) * spec * 0.25;
    gl_FragColor = vec4(col, 1.0);
    return;
  }

  // Back face
  if (vPart >= 1.5) {
    float ndl = max(dot(N, L), 0.0);
    gl_FragColor = vec4(vec3(0.20, 0.45, 0.78) * (0.55 + 0.45 * ndl), 1.0);
    return;
  }

  // Front face: 1 albedo tap + 1 pre-baked emboss/normal tap
  vec3 albedo = texture2D(uAlbedo, vUv).rgb;
  vec4 emb = texture2D(uEmboss, vUv);
  float letterMask = emb.r;
  float bevelHeight = emb.g;

  // 1. Dynamic directional drop shadow cast by the embossed letters (2 soft taps)
  vec2 shadowDir = vec2(uLocalLightDir.x, -uLocalLightDir.y);
  vec2 shadowStep = shadowDir * vec2(0.0075, 0.012);
  float sh = texture2D(uEmboss, vUv + shadowStep * 0.75).g * 0.52
           + texture2D(uEmboss, vUv + shadowStep * 1.35).g * 0.48;
  float castShadow = clamp(sh * (1.0 - smoothstep(0.16, 0.62, letterMask)), 0.0, 1.0);

  // 2. Reconstruct pre-baked 3D embossed letter bevel normal
  vec2 bxy = (emb.ba * 2.0 - 1.0);
  vec3 T = normalize(cross(vec3(0.0, 1.0, 0.0), N));
  vec3 B = normalize(cross(N, T));
  vec3 Nbump = normalize(N + (T * bxy.x + B * bxy.y) * 0.72);

  // 3. Satin-matte card body diffuse + sculptural embossed letter shading
  float ndlCard = max(dot(N, L), 0.0);
  float ndlBump = max(dot(Nbump, L), 0.0);
  float embZone = smoothstep(0.14, 0.55, bevelHeight);
  float diffuse = mix(0.88 + 0.14 * ndlCard, 0.74 + 0.34 * ndlBump, embZone);

  vec3 shadowTint = mix(vec3(1.0), vec3(0.45, 0.59, 0.78), castShadow * 0.74);
  vec3 color = albedo * diffuse * shadowTint;

  // 4. Lighting split:
  //    - Card body: soft satin-matte diagonal light sweep synced 1:1 with the live 3D sway
  //    - Embossed letters: tasteful glossy sheen & crisp bevel glint without halo bleed
  vec3 H = normalize(L + V);
  float ndhCard = max(dot(N, H), 0.0);
  float ndhBump = max(dot(Nbump, H), 0.0);

  // Diagonal reflection sweep physically locked to live card-local light vector
  float diagPos = (vUv.x - 0.5) * 0.82 + (vUv.y - 0.5) * 0.58;
  float sweepCenter = -uLocalLightDir.x * 1.25 + (uLocalLightDir.y - 0.42) * 0.85;
  float dSweep = diagPos - sweepCenter;

  // Soft diffused sheen gliding smoothly across the matte blue plastic
  float matteSweep = exp(-dSweep * dSweep * 10.5) * 0.135;
  float satinSheen = pow(ndhCard, 10.0) * 0.055;
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2) * 0.06;
  float edgeDist = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
  float rimGlow = (1.0 - smoothstep(0.0, 0.015, edgeDist)) * (0.06 + 0.08 * ndlCard);

  // Tasteful glossy glint strictly on the raised embossed letters & bevels
  float letterSparkle = exp(-dSweep * dSweep * 42.0) * (letterMask * 0.18 + embZone * 0.09);
  float embBroadGloss = pow(ndhBump, 26.0) * embZone * 0.11;
  float embSharpGlint = pow(ndhBump, 84.0) * embZone * 0.22;

  vec3 glossColor = vec3(0.96, 0.99, 1.0);
  color += glossColor * (matteSweep + satinSheen + fresnel + rimGlow + letterSparkle + embBroadGloss + embSharpGlint);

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

function mulMat3TransposeVec(m, v) {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function buildCardGeometry() {
  const hw = CARD_ASPECT * 0.5;
  const hh = 0.5;
  const r = CORNER_RADIUS;
  const hz = CARD_THICKNESS * 0.5;
  const segsPerCorner = 16;

  const corners = [
    { cx: hw - r, cy: hh - r, a0: 0, a1: Math.PI * 0.5 },
    { cx: -hw + r, cy: hh - r, a0: Math.PI * 0.5, a1: Math.PI },
    { cx: -hw + r, cy: -hh + r, a0: Math.PI, a1: Math.PI * 1.5 },
    { cx: hw - r, cy: -hh + r, a0: Math.PI * 1.5, a1: Math.PI * 2 },
  ];

  const ring = [];
  for (const c of corners) {
    for (let i = 0; i <= segsPerCorner; i++) {
      const a = c.a0 + (c.a1 - c.a0) * (i / segsPerCorner);
      const nx = Math.cos(a);
      const ny = Math.sin(a);
      const x = c.cx + nx * r;
      const y = c.cy + ny * r;
      const u = (x + hw) / (2 * hw);
      const v = 1 - (y + hh) / (2 * hh);
      ring.push({ x, y, nx, ny, u, v });
    }
  }

  const verts = [];
  const push = (x, y, z, nx, ny, nz, u, v, part) => {
    verts.push(x, y, z, nx, ny, nz, u, v, part);
  };

  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    push(0, 0, hz, 0, 0, 1, 0.5, 0.5, 0);
    push(a.x, a.y, hz, 0, 0, 1, a.u, a.v, 0);
    push(b.x, b.y, hz, 0, 0, 1, b.u, b.v, 0);
  }

  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    push(a.x, a.y, hz, a.nx, a.ny, 0, a.u, a.v, 1);
    push(a.x, a.y, -hz, a.nx, a.ny, 0, a.u, a.v, 1);
    push(b.x, b.y, hz, b.nx, b.ny, 0, b.u, b.v, 1);

    push(b.x, b.y, hz, b.nx, b.ny, 0, b.u, b.v, 1);
    push(a.x, a.y, -hz, a.nx, a.ny, 0, a.u, a.v, 1);
    push(b.x, b.y, -hz, b.nx, b.ny, 0, b.u, b.v, 1);
  }

  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    push(0, 0, -hz, 0, 0, -1, 0.5, 0.5, 2);
    push(b.x, b.y, -hz, 0, 0, -1, b.u, b.v, 2);
    push(a.x, a.y, -hz, 0, 0, -1, a.u, a.v, 2);
  }

  return new Float32Array(verts);
}

// Fast one-time preprocessing:
// 1. Crisp 1024x1024 POT albedo with static baked shadow behind embossed title neutralized
// 2. Compact 512x256 emboss+normal map (R=mask, G=soft bevel height, B=normalX, A=normalY)
function buildCardTextures(img) {
  const aw = 1024, ah = 1024;
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = aw;
  albedoCanvas.height = ah;
  const actx = albedoCanvas.getContext('2d', { willReadFrequently: true });
  // Pre-fill with matching card blue so transparent PNG corners never produce dark/black fringes
  actx.fillStyle = '#528ed8';
  actx.fillRect(0, 0, aw, ah);
  actx.imageSmoothingEnabled = true;
  actx.imageSmoothingQuality = 'high';
  actx.drawImage(img, 0, 0, aw, ah);

  // Clean static baked shadow only inside the central embossed title band
  const ax0 = Math.floor(aw * 0.21);
  const ax1 = Math.ceil(aw * 0.79);
  const ay0 = Math.floor(ah * 0.35);
  const ay1 = Math.ceil(ah * 0.59);
  const bandW = ax1 - ax0;
  const bandH = ay1 - ay0;
  const pad = 20;

  const bandImg = actx.getImageData(ax0 - pad, ay0, bandW + pad * 2, bandH);
  const bdata = bandImg.data;
  const strideW = bandW + pad * 2;

  for (let y = 0; y < bandH; y++) {
    let sr = 0, sg = 0, sb = 0, cnt = 0;
    for (let x = 0; x < pad - 2; x += 2) {
      const i1 = (y * strideW + x) * 4;
      const i2 = (y * strideW + (strideW - 1 - x)) * 4;
      sr += bdata[i1] + bdata[i2];
      sg += bdata[i1 + 1] + bdata[i2 + 1];
      sb += bdata[i1 + 2] + bdata[i2 + 2];
      cnt += 2;
    }
    const bgR = sr / cnt, bgG = sg / cnt, bgB = sb / cnt;
    const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

    for (let x = pad; x < pad + bandW; x++) {
      const idx = (y * strideW + x) * 4;
      const r = bdata[idx], g = bdata[idx + 1], b = bdata[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < bgLum - 7) {
        const blend = Math.min(0.92, ((bgLum - lum) / 40) * 1.15);
        bdata[idx] = Math.round(r + (bgR - r) * blend);
        bdata[idx + 1] = Math.round(g + (bgG - g) * blend);
        bdata[idx + 2] = Math.round(b + (bgB - b) * blend);
      }
    }
  }
  actx.putImageData(bandImg, ax0 - pad, ay0);

  // Build compact 512x256 emboss height + pre-baked normal map
  const ew = 512, eh = 256;
  const tmpCanvas = document.createElement('canvas');
  tmpCanvas.width = ew;
  tmpCanvas.height = eh;
  const tctx = tmpCanvas.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(img, 0, 0, ew, eh);
  const src = tctx.getImageData(0, 0, ew, eh).data;

  const mask = new Float32Array(ew * eh);
  const ex0 = Math.floor(ew * 0.21), ex1 = Math.ceil(ew * 0.79);
  const ey0 = Math.floor(eh * 0.35), ey1 = Math.ceil(eh * 0.59);

  for (let y = ey0; y < ey1; y++) {
    let sr = 0, sg = 0, sb = 0, cnt = 0;
    for (let x = ex0 - 12; x < ex0 - 2; x++) {
      const idx = (y * ew + x) * 4;
      sr += src[idx]; sg += src[idx + 1]; sb += src[idx + 2]; cnt++;
    }
    const bgLum = (0.299 * sr + 0.587 * sg + 0.114 * sb) / cnt;
    for (let x = ex0; x < ex1; x++) {
      const idx = (y * ew + x) * 4;
      const r = src[idx], g = src[idx + 1], b = src[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > bgLum + 16 && sat < 95) {
        mask[y * ew + x] = Math.min(1, (lum - (bgLum + 15)) / 50);
      }
    }
  }

  // Fast 3x3 separable box blur (2 passes) for smooth bevel heightfield
  const blurA = new Float32Array(ew * eh);
  const blurB = new Float32Array(ew * eh);
  const blurPass = (inp, out) => {
    for (let y = ey0 - 3; y < ey1 + 3; y++) {
      for (let x = ex0 - 3; x < ex1 + 3; x++) {
        out[y * ew + x] = (
          inp[y * ew + (x - 1)] +
          inp[y * ew + x] * 2 +
          inp[y * ew + (x + 1)]
        ) * 0.25;
      }
    }
    for (let y = ey0 - 3; y < ey1 + 3; y++) {
      for (let x = ex0 - 3; x < ex1 + 3; x++) {
        inp[y * ew + x] = (
          out[(y - 1) * ew + x] +
          out[y * ew + x] * 2 +
          out[(y + 1) * ew + x]
        ) * 0.25;
      }
    }
  };
  blurA.set(mask);
  blurPass(blurA, blurB);
  blurPass(blurA, blurB);

  // Pack RGBA: R = crisp letter mask, G = smooth bevel height, B = normalX, A = normalY
  const embCanvas = document.createElement('canvas');
  embCanvas.width = ew;
  embCanvas.height = eh;
  const ectx = embCanvas.getContext('2d');
  const embImg = ectx.createImageData(ew, eh);
  const edata = embImg.data;

  for (let i = 0; i < edata.length; i += 4) {
    edata[i] = 0;
    edata[i + 1] = 0;
    edata[i + 2] = 128;
    edata[i + 3] = 128;
  }

  for (let y = ey0 - 3; y < ey1 + 3; y++) {
    for (let x = ex0 - 3; x < ex1 + 3; x++) {
      const p = y * ew + x;
      const gx = (blurA[p - 1] - blurA[p + 1]) * 3.2;
      const gy = (blurA[p + ew] - blurA[p - ew]) * 3.2;
      const nx = Math.max(-1, Math.min(1, gx));
      const ny = Math.max(-1, Math.min(1, gy));
      const idx = p * 4;
      edata[idx] = Math.round(mask[p] * 255);
      edata[idx + 1] = Math.round(blurA[p] * 255);
      edata[idx + 2] = Math.round((nx * 0.5 + 0.5) * 255);
      edata[idx + 3] = Math.round((ny * 0.5 + 0.5) * 255);
    }
  }
  ectx.putImageData(embImg, 0, 0);

  return { albedoCanvas, embossCanvas: embCanvas };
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

export class RxCard3D {
  #container;
  #canvas;
  #gl = null;
  #program = null;
  #vbo = null;
  #vertCount = 0;
  #albedoTex = null;
  #embossTex = null;
  #loc = null;
  #ready = false;

  #raf = null;
  #startTime = performance.now();
  #resizeObserver = null;
  #destroyed = false;

  constructor(container, imageUrl = './assets/art/rx-card.png') {
    this.#container = container;
    this.#canvas = document.createElement('canvas');
    this.#canvas.className = 'rx-card-gl-canvas';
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
      img.className = 'rx-card-fallback';
      img.src = imageUrl;
      img.alt = 'Карта медицинского обслуживания';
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
      if (this.#embossTex) gl.deleteTexture(this.#embossTex);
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

    const verts = buildCardGeometry();
    this.#vertCount = verts.length / 9;
    this.#vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

    // Cache attribute & uniform locations once (zero per-frame lookup overhead)
    const p = this.#program;
    this.#loc = {
      aPos: gl.getAttribLocation(p, 'aPos'),
      aNormal: gl.getAttribLocation(p, 'aNormal'),
      aUv: gl.getAttribLocation(p, 'aUv'),
      aPart: gl.getAttribLocation(p, 'aPart'),
      uProj: gl.getUniformLocation(p, 'uProj'),
      uModel: gl.getUniformLocation(p, 'uModel'),
      uNormalMat: gl.getUniformLocation(p, 'uNormalMat'),
      uCameraPos: gl.getUniformLocation(p, 'uCameraPos'),
      uLightDir: gl.getUniformLocation(p, 'uLightDir'),
      uLocalLightDir: gl.getUniformLocation(p, 'uLocalLightDir'),
      uAlbedo: gl.getUniformLocation(p, 'uAlbedo'),
      uEmboss: gl.getUniformLocation(p, 'uEmboss'),
    };

    gl.useProgram(p);
    const stride = 9 * 4;
    gl.enableVertexAttribArray(this.#loc.aPos);
    gl.vertexAttribPointer(this.#loc.aPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(this.#loc.aNormal);
    gl.vertexAttribPointer(this.#loc.aNormal, 3, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(this.#loc.aUv);
    gl.vertexAttribPointer(this.#loc.aUv, 2, gl.FLOAT, false, stride, 6 * 4);
    gl.enableVertexAttribArray(this.#loc.aPart);
    gl.vertexAttribPointer(this.#loc.aPart, 1, gl.FLOAT, false, stride, 8 * 4);
    gl.uniform1i(this.#loc.uAlbedo, 0);
    gl.uniform1i(this.#loc.uEmboss, 1);

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.clearColor(0, 0, 0, 0);
    return true;
  }

  #uploadTexture(sourceCanvas, withMipmap) {
    const gl = this.#gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);

    if (withMipmap) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      const aniso = gl.getExtension('EXT_texture_filter_anisotropic')
        || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
      if (aniso) {
        const maxAniso = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
        gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, maxAniso));
      }
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    }

    return tex;
  }

  #loadTexture(url) {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (this.#destroyed || !this.#gl) return;
      const { albedoCanvas, embossCanvas } = buildCardTextures(img);
      this.#albedoTex = this.#uploadTexture(albedoCanvas, true);
      this.#embossTex = this.#uploadTexture(embossCanvas, false);
      this.#ready = true;
    };
    img.src = url;
  }

  #resize() {
    if (!this.#gl) return;
    const rect = this.#container.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width || 520));
    const h = Math.max(180, Math.round(w / 1.38));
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

    const ry = Math.sin(t * 0.72) * 0.21 + Math.sin(t * 0.31) * 0.04;
    const rx = Math.cos(t * 0.56) * 0.11 + Math.sin(t * 0.27) * 0.025;
    const rz = Math.sin(t * 0.44) * 0.015;
    const floatY = Math.sin(t * 1.05) * 0.02;

    const camZ = 2.68;
    const proj = mat4Perspective(32 * Math.PI / 180, aspect, 0.1, 20);
    const model = mat4Model(rx, ry, rz, 0, floatY, -camZ);
    const normalMat = mat3FromMat4(model);

    const lx = 0.30, ly = 0.44, lz = 0.85;
    const lLen = Math.hypot(lx, ly, lz);
    const worldLight = [lx / lLen, ly / lLen, lz / lLen];
    const localLight = mulMat3TransposeVec(normalMat, worldLight);

    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.#program);

    gl.uniformMatrix4fv(loc.uProj, false, proj);
    gl.uniformMatrix4fv(loc.uModel, false, model);
    gl.uniformMatrix3fv(loc.uNormalMat, false, normalMat);
    gl.uniform3f(loc.uCameraPos, 0, 0, 0);
    gl.uniform3f(loc.uLightDir, worldLight[0], worldLight[1], worldLight[2]);
    gl.uniform3f(loc.uLocalLightDir, localLight[0], localLight[1], localLight[2]);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.#albedoTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.#embossTex);

    gl.drawArrays(gl.TRIANGLES, 0, this.#vertCount);
  }
}
