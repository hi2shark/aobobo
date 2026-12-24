import { getLandPolygonsData } from './globe-land-polygons.js';

const BASE_TEXTURE_WIDTH = 4096;
const MOBILE_TEXTURE_WIDTH = 2048;
const MIN_TEXTURE_WIDTH = 2048;
export const MAX_RENDERER_PIXEL_RATIO_DESKTOP = 2;
export const MAX_RENDERER_PIXEL_RATIO_MOBILE = 1.5;

let cachedMaxTextureSize = null;
let cachedNoiseCanvas = null;
let cachedOceanMaps = null;

function releaseCanvas(canvas) {
  if (!canvas) {
    return;
  }
  canvas.width = 0;
  canvas.height = 0;
  delete canvas.__textureid__;
}

export const THEME_COLORS = {
  light: {
    // 纯净奶白奶油风：柔和粉雾浅奶蓝海洋 + 无黄调丝滑奶白陆地
    oceanPole: '#c4ddf3',
    oceanMid: '#d1e5f7',
    oceanEquator: '#dcecf9',
    landPole: '#f0f5fb',
    landEquator: '#f7fafe',
    coastline: 'rgba(102, 144, 186, 0.32)',
    coastlineWidth: 0.85,
    mobileCoastline: 'rgba(92, 136, 180, 0.38)',
    mobileCoastlineWidth: 0.68,
    mobileCoastlineHalo: 'rgba(255, 255, 255, 0.45)',
    mobileCoastlineHaloWidth: 1.35,
  },
  dark: {
    oceanPole: '#050e1c',
    oceanMid: '#07182b',
    oceanEquator: '#0a223a',
    landPole: '#5b6b82',
    landEquator: '#6c7d96',
    graticule: 'rgba(136, 192, 255, 0.022)',
    equatorLine: 'rgba(136, 204, 255, 0.045)',
    coastline: 'rgba(140, 182, 212, 0.34)',
    coastlineWidth: 0.88,
    mobileCoastline: 'rgba(162, 204, 232, 0.30)',
    mobileCoastlineWidth: 0.58,
  },
};

function getPowerOfTwoAtMost(value) {
  if (!Number.isFinite(value) || value <= 0) {
    return BASE_TEXTURE_WIDTH;
  }

  return 2 ** Math.floor(Math.log2(value));
}

function getMaxTextureSize() {
  if (cachedMaxTextureSize !== null) {
    return cachedMaxTextureSize;
  }

  if (typeof document === 'undefined') {
    cachedMaxTextureSize = BASE_TEXTURE_WIDTH;
    return cachedMaxTextureSize;
  }

  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');

  if (!gl) {
    cachedMaxTextureSize = BASE_TEXTURE_WIDTH;
  } else {
    cachedMaxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || BASE_TEXTURE_WIDTH;

    const loseContext = gl.getExtension('WEBGL_lose_context');
    if (loseContext) {
      loseContext.loseContext();
    }
  }

  canvas.width = 0;
  canvas.height = 0;
  return cachedMaxTextureSize;
}

export function getGlobeRendererPixelRatio(isMobile = false) {
  if (typeof window === 'undefined') {
    return 1;
  }

  const dpr = Number(window.devicePixelRatio) || 1;
  const maxPixelRatio = isMobile
    ? MAX_RENDERER_PIXEL_RATIO_MOBILE
    : MAX_RENDERER_PIXEL_RATIO_DESKTOP;
  return Math.min(Math.max(dpr, 1), maxPixelRatio);
}

export function getPreferredGlobeTextureSize(options = {}) {
  const {
    isMobile = false,
    maxWidth = isMobile ? MOBILE_TEXTURE_WIDTH : BASE_TEXTURE_WIDTH,
  } = options;
  const maxTextureSize = getPowerOfTwoAtMost(getMaxTextureSize());
  const minimumWidth = Math.min(MIN_TEXTURE_WIDTH, maxTextureSize);
  const requestedWidth = Math.min(BASE_TEXTURE_WIDTH, maxWidth, maxTextureSize);
  const width = Math.max(minimumWidth, requestedWidth);

  return {
    width,
    height: width / 2,
  };
}

function projectGeoToCanvas(lng, lat, width, height) {
  return {
    x: ((lng + 180) / 360) * width,
    y: ((90 - lat) / 180) * height,
  };
}

function drawSeamlessOcean(ctx, theme) {
  const colors = THEME_COLORS[theme] || THEME_COLORS.dark;
  const { width, height } = ctx.canvas;

  // Longitude-invariant latitude gradient: completely seamless across ±180°
  // and evenly shaded from every viewing angle on the sphere.
  const oceanGradient = ctx.createLinearGradient(0, 0, 0, height);
  oceanGradient.addColorStop(0, colors.oceanPole);
  oceanGradient.addColorStop(0.24, colors.oceanMid);
  oceanGradient.addColorStop(0.5, colors.oceanEquator);
  oceanGradient.addColorStop(0.76, colors.oceanMid);
  oceanGradient.addColorStop(1, colors.oceanPole);

  ctx.fillStyle = oceanGradient;
  ctx.fillRect(0, 0, width, height);
}

function getNoiseCanvas() {
  if (cachedNoiseCanvas) {
    return cachedNoiseCanvas;
  }

  const patternSize = 256;
  const noiseCanvas = document.createElement('canvas');
  noiseCanvas.width = patternSize;
  noiseCanvas.height = patternSize;
  const noiseCtx = noiseCanvas.getContext('2d');
  const imageData = noiseCtx.createImageData(patternSize, patternSize);
  const { data } = imageData;

  // Deterministic LCG keeps micro-grain consistent across themes/rebuilds.
  let seed = 1337;
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    const rand = seed / 2147483647;
    const value = Math.round(128 + (rand - 0.5) * 58);
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
    data[i + 3] = 255;
  }

  noiseCtx.putImageData(imageData, 0, 0);
  cachedNoiseCanvas = noiseCanvas;
  return noiseCanvas;
}

function addTextureNoise(ctx, opacity) {
  const noisePattern = ctx.createPattern(getNoiseCanvas(), 'repeat');
  if (!noisePattern) {
    return;
  }

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.globalCompositeOperation = 'overlay';
  ctx.fillStyle = noisePattern;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
}

function drawDarkGraticules(ctx, width, height) {
  const colors = THEME_COLORS.dark;
  const scale = width / 2048;

  ctx.save();
  ctx.strokeStyle = colors.graticule;
  ctx.lineWidth = Math.max(0.8, 0.85 * scale);

  for (let lng = -150; lng <= 150; lng += 30) {
    const { x } = projectGeoToCanvas(lng, 0, width, height);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }

  for (let lat = -60; lat <= 60; lat += 30) {
    const { y } = projectGeoToCanvas(0, lat, width, height);
    ctx.beginPath();
    ctx.strokeStyle = lat === 0 ? colors.equatorLine : colors.graticule;
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  ctx.restore();
}

function traceAllLandPaths(ctx, width, height, polygons) {
  ctx.beginPath();
  polygons.forEach((polygon) => {
    const rings = polygon.geometry.coordinates;
    rings.forEach((ring) => {
      ring.forEach(([lng, lat], index) => {
        const { x, y } = projectGeoToCanvas(lng, lat, width, height);
        if (index === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.closePath();
    });
  });
}

function drawLandMasses(ctx, width, height, theme) {
  const colors = THEME_COLORS[theme] || THEME_COLORS.dark;
  const polygons = getLandPolygonsData();

  const landGradient = ctx.createLinearGradient(0, 0, 0, height);
  landGradient.addColorStop(0, colors.landPole);
  landGradient.addColorStop(0.5, colors.landEquator);
  landGradient.addColorStop(1, colors.landPole);

  ctx.save();
  ctx.fillStyle = landGradient;
  traceAllLandPaths(ctx, width, height, polygons);
  ctx.fill('evenodd');
  ctx.restore();
}

/**
 * 生成海洋 + 陆地的球面纹理（HTMLCanvasElement），可直接作为
 * echarts-gl `baseTexture` 同步上传 GPU，避免 `.toDataURL()` 编码与异步解码开销。
 */
export function createGlobeOceanMap(theme = 'dark', textureSize = getPreferredGlobeTextureSize()) {
  const canvas = document.createElement('canvas');
  canvas.width = textureSize.width;
  canvas.height = textureSize.height;
  const ctx = canvas.getContext('2d');

  drawSeamlessOcean(ctx, theme);
  addTextureNoise(ctx, theme === 'light' ? 0.014 : 0.014);
  if (theme !== 'light') {
    drawDarkGraticules(ctx, canvas.width, canvas.height);
  }
  drawLandMasses(ctx, canvas.width, canvas.height, theme);

  return canvas;
}

/**
 * 模块级纹理缓存：避免组件 remount 或 WebGL 上下文恢复时重复绘制 4096×2048 画布。
 */
export function getCachedGlobeOceanMap(theme = 'dark', options = {}) {
  const { forceRegenerate = false } = options;
  const textureSize = getPreferredGlobeTextureSize(options);
  const cacheKey = `${theme}-${textureSize.width}`;
  if (!cachedOceanMaps || cachedOceanMaps.key !== cacheKey || forceRegenerate) {
    if (cachedOceanMaps) {
      releaseCanvas(cachedOceanMaps.canvas);
    }
    cachedOceanMaps = {
      key: cacheKey,
      canvas: createGlobeOceanMap(theme, textureSize),
    };
  }
  return cachedOceanMaps.canvas;
}

export function clearCachedGlobeOceanMaps() {
  if (cachedOceanMaps) {
    releaseCanvas(cachedOceanMaps.canvas);
    cachedOceanMaps = null;
  }
}

export default getCachedGlobeOceanMap;
