// Helpers to detect WebGL context loss on echarts-gl globes.
//
// echarts-gl renders to a canvas whose WebGL context lives at
// chart → globe coordinate system → viewGL → layer → renderer (the GlobeView
// itself does not expose viewGL in 2.1.0). Mobile
// browsers drop that context after backgrounding / under memory pressure, and
// the only reliable recovery is to recreate the echarts instance (a plain
// setOption cannot re-upload textures on a dead context).
//
// These helpers centralise the internal-path traversal so both the main globe
// and the server-detail mini globe can share it. Everything is guarded so a
// future echarts-gl internals change degrades to a safe no-op instead of
// throwing.

/**
 * Resolve the actual echarts-gl LayerGL. In echarts-gl 2.1.0 GlobeView does
 * not expose `viewGL`; the coordinate system owns it instead. The remaining
 * paths cover alternate zrender/claygl layouts and future internal changes.
 * @param {object | null | undefined} chart echarts instance
 * @returns {object | null} LayerGL instance
 */
export function getGlobeGLLayer(chart) {
  if (!chart) {
    return null;
  }

  const hasRenderer = (layer) => Boolean(layer?.renderer);

  try {
    const coordinateLayer = chart.getModel?.()?.getComponent?.('globe')
      ?.coordinateSystem?.viewGL?.layer;
    if (hasRenderer(coordinateLayer)) {
      return coordinateLayer;
    }

    const internalLayers = chart.getZr?.()?.__egl?._layers;
    const layerValues = internalLayers instanceof Map
      ? Array.from(internalLayers.values())
      : Object.values(internalLayers || {});
    const internalLayer = layerValues.find(hasRenderer);
    if (internalLayer) {
      return internalLayer;
    }

    let painterLayer = null;
    chart.getZr?.()?.painter?.eachOtherLayer?.((layer) => {
      if (!painterLayer && hasRenderer(layer)) {
        painterLayer = layer;
      }
    });
    if (painterLayer) {
      return painterLayer;
    }

    const views = chart._componentsViews;
    if (Array.isArray(views)) {
      const componentLayer = views
        .map((view) => view?._control?.viewGL?.layer || view?.viewGL?.layer)
        .find(hasRenderer);
      if (componentLayer) {
        return componentLayer;
      }
    }
  } catch {
    // Internal APIs may change; callers treat an unresolved layer as unhealthy.
  }

  return null;
}

/** @param {object | null | undefined} chart echarts instance */
export function getGlobeRenderer(chart) {
  return getGlobeGLLayer(chart)?.renderer || null;
}

/**
 * Resolve the WebGL rendering context behind an echarts-gl chart instance.
 * @param {object | null | undefined} chart echarts instance
 * @returns {WebGLRenderingContext | WebGL2RenderingContext | null}
 */
export function getGlobeGLContext(chart) {
  return getGlobeRenderer(chart)?.gl || null;
}

/**
 * Resolve the offscreen GL canvas of an echarts-gl chart instance (used to
 * attach webglcontextlost / webglcontextrestored listeners).
 * @param {object | null | undefined} chart echarts instance
 * @returns {HTMLCanvasElement | null}
 */
export function getGlobeGLCanvas(chart) {
  return getGlobeRenderer(chart)?.canvas || null;
}

/**
 * Whether the globe's WebGL context has been lost. Missing renderer/context
 * is reported separately by inspectGlobeGLHealth.
 * @param {object | null | undefined} chart echarts instance
 * @returns {boolean}
 */
export function isGlobeGLContextLost(chart) {
  const gl = getGlobeGLContext(chart);
  return Boolean(gl && typeof gl.isContextLost === 'function' && gl.isContextLost());
}

/**
 * Inspect renderer, framebuffer and earth texture health without mutating
 * claygl's texture cache. A restored context can still contain invalid cached
 * GPU handles even though isContextLost() already returns false.
 * @param {object | null | undefined} chart echarts instance
 * @param {{ requireTexture?: boolean }} [options]
 * @returns {{ ok: boolean, reason: string | null }}
 */
export function inspectGlobeGLHealth(chart, { requireTexture = true } = {}) {
  if (!chart) {
    return { ok: false, reason: 'no-chart' };
  }

  try {
    const renderer = getGlobeRenderer(chart);
    const gl = renderer?.gl;
    if (!renderer || !gl) {
      return { ok: false, reason: 'no-renderer' };
    }
    if (typeof gl.isContextLost === 'function' && gl.isContextLost()) {
      return { ok: false, reason: 'context-lost' };
    }

    const { canvas } = renderer;
    if (!canvas || !canvas.isConnected || canvas.width <= 0 || canvas.height <= 0) {
      return { ok: false, reason: 'canvas-invalid' };
    }

    if (requireTexture) {
      const globeModel = chart.getModel?.()?.getComponent?.('globe');
      const globeView = globeModel && chart.getViewOfComponentModel?.(globeModel);
      const diffuseMap = globeView?._earthMesh?.material?.get?.('diffuseMap');
      if (!diffuseMap || !diffuseMap.isRenderable?.()) {
        return { ok: false, reason: 'texture-missing' };
      }

      // Read-only lookup: cache.use() would switch the active GPU cache.
      const webglTex = diffuseMap._cache?._caches?.[renderer.__uid__]?.webgl_texture;
      if (webglTex && typeof gl.isTexture === 'function' && !gl.isTexture(webglTex)) {
        return { ok: false, reason: 'texture-invalid' };
      }
    }

    return { ok: true, reason: null };
  } catch {
    return { ok: false, reason: 'inspection-failed' };
  }
}

/**
 * Dispose while the GL context is still alive so claygl can delete GPU
 * resources, then explicitly release the context slot and framebuffer memory.
 * @param {object | null | undefined} chart echarts instance
 */
export function disposeGlobeGLResources(chart) {
  if (!chart) {
    return;
  }

  let renderer = null;
  let gl = null;
  let canvas = null;
  try {
    renderer = getGlobeRenderer(chart);
    gl = renderer?.gl || null;
    canvas = renderer?.canvas || null;
  } catch {
    // Continue with chart.dispose() even when internal discovery fails.
  }

  try {
    chart.dispose();
  } catch {
    // Disposal must remain best-effort during teardown/recovery.
  }

  try {
    if (gl && !gl.isContextLost?.()) {
      gl.getExtension?.('WEBGL_lose_context')?.loseContext?.();
    }
  } catch {
    // Context release is best-effort.
  }

  try {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    // A detached/already disposed canvas may reject dimension changes.
  }
}

/**
 * Work around an echarts-gl 2.1.0 bug in `graphicGL.loadTexture`:
 * when `baseTexture` is an HTMLCanvasElement / HTMLImageElement and hits
 * `api.__textureCache` on subsequent `setOption` / `resize` renders,
 * `loadTexture` skips invoking its callback, leaving `material.disableTexture`
 * active so the globe renders as a solid white sphere.
 * @param {object} graphicGL
 */
export function patchGlobeCanvasTextureCache(graphicGL) {
  if (
    !graphicGL
    || graphicGL.__canvasTextureCbPatched
    || typeof graphicGL.loadTexture !== 'function'
  ) {
    return;
  }

  const originalLoadTexture = graphicGL.loadTexture;
  graphicGL.loadTexture = function patchedLoadTexture(imgValue, api, textureOpts, cb) {
    const callback = typeof textureOpts === 'function' ? textureOpts : cb;
    const isCanvasOrImg = Boolean(graphicGL.isImage?.(imgValue));
    const hadTextureId = Boolean(isCanvasOrImg && imgValue?.__textureid__);
    const texture = originalLoadTexture.call(this, imgValue, api, textureOpts, cb);

    if (isCanvasOrImg && hadTextureId && texture && typeof callback === 'function') {
      callback(texture);
    }

    return texture;
  };

  graphicGL.__canvasTextureCbPatched = true;
}

const WHEEL_DEADZONE_PX = 2.5;
const TRACKPAD_PINCH_DEADZONE_PX = 0.4;
const PINCH_SCALE_DEADZONE = 0.012;
const WHEEL_PIXEL_SCALE_LINE = 33;
const WHEEL_PIXEL_SCALE_PAGE = 360;

/**
 * Patch an echarts-gl OrbitControl instance to eliminate sudden zoom jumps
 * during/around dragging on trackpads, Magic Mouse, high-res wheels, and
 * touchscreens:
 * - Replaces binary sign-only wheel zoom with proportional, clamped deltaY zoom.
 * - Filters out horizontal-dominant swipes and tiny 1-2px micro-jitter.
 * - Guards against post-drag trackpad inertia via `isZoomBlocked`.
 * - Fixes echarts-gl pinch bug where `pinchScale === 1` on second-finger touch
 *   triggers a full-speed zoom-out impulse, replacing it with smooth 1:1
 *   deadzone-guarded logarithmic pinch scaling.
 * @param {object | null | undefined} control OrbitControl instance
 * @param {{ isZoomBlocked?: () => boolean, onZoom?: () => void }} [hooks]
 */
export function patchGlobeOrbitZoomControl(control, hooks = {}) {
  if (!control || !control.zr) {
    return;
  }

  control.__zoomControlHooks = hooks;
  if (control.__zoomControlPatched) {
    return;
  }

  const { zr } = control;
  const oldWheelHandler = control._mouseWheelHandler;
  const oldPinchHandler = control._pinchHandler;

  if (oldWheelHandler) {
    zr.off('mousewheel', oldWheelHandler);
  }
  if (oldPinchHandler) {
    zr.off('pinch', oldPinchHandler);
  }

  control._mouseWheelHandler = function patchedMouseWheelHandler(e) {
    if (control._isAnimating()) {
      return;
    }

    const nativeEvent = e?.event;
    if (!nativeEvent) {
      return;
    }

    const activeHooks = control.__zoomControlHooks || {};
    if (activeHooks.isZoomBlocked?.()) {
      control._zoomSpeed = 0;
      nativeEvent.preventDefault?.();
      return;
    }

    let modeScale = 1;
    if (nativeEvent.deltaMode === 1) {
      modeScale = WHEEL_PIXEL_SCALE_LINE;
    } else if (nativeEvent.deltaMode === 2) {
      modeScale = WHEEL_PIXEL_SCALE_PAGE;
    }

    let dx = Number(nativeEvent.deltaX) || 0;
    let dy = Number(nativeEvent.deltaY) || 0;

    if (dx === 0 && dy === 0) {
      const legacy = nativeEvent.wheelDelta || -(nativeEvent.detail || 0) * 40;
      dy = -legacy;
    } else {
      dx *= modeScale;
      dy *= modeScale;
    }

    const isTrackpadPinch = Boolean(nativeEvent.ctrlKey);

    // Ignore horizontal-dominant trackpad/Magic Mouse swipes.
    if (!isTrackpadPinch && Math.abs(dx) > Math.abs(dy) * 1.15) {
      nativeEvent.preventDefault?.();
      return;
    }

    const deadzone = isTrackpadPinch ? TRACKPAD_PINCH_DEADZONE_PX : WHEEL_DEADZONE_PX;
    if (Math.abs(dy) < deadzone) {
      nativeEvent.preventDefault?.();
      return;
    }

    if (control.viewGL && !control.viewGL.containPoint(e.offsetX, e.offsetY)) {
      return;
    }

    const effectiveDy = isTrackpadPinch ? dy * 3.5 : dy;
    const clampedDy = Math.max(-120, Math.min(120, effectiveDy));
    const norm = clampedDy / 120;

    const sensitivity = Number(control.zoomSensitivity) || 0;
    if (sensitivity <= 0) {
      return;
    }

    const maxStep = Math.max(control._distance * 0.085, 8);
    const impulse = norm * maxStep * sensitivity;
    const maxSpeed = maxStep * sensitivity * 1.6;
    const blended = control._zoomSpeed * 0.35 + impulse;

    control._zoomSpeed = Math.max(-maxSpeed, Math.min(maxSpeed, blended));
    control._rotating = false;
    control._needsUpdate = true;

    if (control.autoRotate && control._mode === 'rotate') {
      control._startCountingStill();
    }

    nativeEvent.preventDefault?.();
    activeHooks.onZoom?.();
  };

  control._pinchHandler = function patchedPinchHandler(e) {
    if (control._isAnimating()) {
      return;
    }

    control._mode = '';

    const scale = Number(e?.pinchScale);
    if (!Number.isFinite(scale) || scale <= 0 || Math.abs(scale - 1) < PINCH_SCALE_DEADZONE) {
      return;
    }

    const sensitivity = Number(control.zoomSensitivity) || 0;
    if (sensitivity <= 0) {
      return;
    }

    if (control.viewGL && !control.viewGL.containPoint(e.offsetX, e.offsetY)) {
      return;
    }

    const clampedScale = Math.min(1.25, Math.max(0.8, scale));
    const scaledFactor = 1 + (clampedScale - 1) * Math.min(1.2, Math.max(0.5, sensitivity * 1.4));
    control._setDistance(control._distance / scaledFactor);
    control._zoomSpeed = 0;
    control._rotating = false;
    control._needsUpdate = true;

    if (control.autoRotate) {
      control._startCountingStill();
    }

    e.event?.preventDefault?.();
    control.__zoomControlHooks?.onZoom?.();
  };

  zr.on('mousewheel', control._mouseWheelHandler);
  zr.on('pinch', control._pinchHandler);
  control.__zoomControlPatched = true;
}
