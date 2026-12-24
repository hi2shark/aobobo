import {
  buildActivitySeriesOptions,
  planConnectionParticleGroups,
  reconcileConnectionParticlePool,
  getConnectionParticleVisual,
  isGlobeActivitySeriesId,
  stepConnectionParticles,
  buildConnectionParticleCountSignature,
  buildTrafficRayCountSignature,
  GLOBE_ACTIVITY_SERIES_IDS,
} from '@/utils/globe-activity-effects';
import { projectLatLngWithFrame } from '@/utils/globe-projection';
import { getGlobeRendererPixelRatio } from '@/utils/globe-textures';
import config from '@/config';

const ACTIVITY_EFFECT_UPDATE_MS = 1000;
const PARTICLE_CLOUD_FADE_SECONDS = 0.5;
const RAY_FADE_SECONDS = 0.48;
const RAY_FADE_FALLBACK_APPLY_MS = 34;

// Module-level soft-glow particle sprite cache keyed by color.
// Includes both the radial halo AND the crisp luminous core + specular center,
// cutting canvas draw calls per particle in half while enhancing glow richness.
const particleSpriteCache = new Map();

function hexToRgbChannels(color) {
  const hex = String(color || '').trim().replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(hex) && !/^[0-9a-fA-F]{3}$/.test(hex)) {
    return '255, 255, 255';
  }
  const full = hex.length === 3
    ? hex.split('').map((char) => char + char).join('')
    : hex;
  const numeric = parseInt(full, 16);
  const red = Math.floor(numeric / 65536) % 256;
  const green = Math.floor(numeric / 256) % 256;
  const blue = numeric % 256;
  return `${red}, ${green}, ${blue}`;
}

function getParticleSprite(color) {
  if (particleSpriteCache.has(color)) {
    return particleSpriteCache.get(color);
  }

  const size = 64;
  const center = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const rgb = hexToRgbChannels(color);

  // Soft outer luminous aura
  const halo = ctx.createRadialGradient(center, center, 0, center, center, center);
  halo.addColorStop(0, `rgba(${rgb}, 0.95)`);
  halo.addColorStop(0.24, `rgba(${rgb}, 0.54)`);
  halo.addColorStop(0.56, `rgba(${rgb}, 0.16)`);
  halo.addColorStop(1, `rgba(${rgb}, 0)`);
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  // Crisp colored core baked directly into the sprite
  ctx.beginPath();
  ctx.arc(center, center, size * 0.125, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();

  // Delicate bright white specular pinpoint for extra jewel-like polish
  ctx.beginPath();
  ctx.arc(center, center, size * 0.055, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.fill();

  particleSpriteCache.set(color, canvas);
  return canvas;
}

/**
 * Manages globe activity visuals:
 * - Connection particles on an overlaid 2D canvas (single-pass projection,
 *   cached theme colors, zero-allocation backface-culled loop, baked glow sprites)
 * - Traffic rays on echarts-gl lines3D (count-based signature prevents 1s WebGL
 *   geometry rebuilds; shader `color` uniform drives 60fps fades with zero
 *   setOption calls and zero trail-phase teleportation).
 */
export function useGlobeActivityEffects({
  props,
  isMobile,
  particleCanvasRef,
  getChart,
  getContainerRect,
  getProjectionFrame,
  setOptionPreservingView,
}) {
  const projScratch = { x: 0, y: 0, visible: false };
  const raySeriesFadeState = {};

  let cachedEffectColors = {
    tcp: '#5eead4',
    udp: '#f0abfc',
    netIn: '#f5b199',
    netOut: '#89c3eb',
  };

  let activityEffectTimer = null;
  let activityEffectsPaused = false;
  let lastRaySignature = '';
  let lastConnectionParticleSignature = '';
  let connectionParticles = [];
  let particleRafId = null;
  let particleLastTs = 0;
  let particleCloudAlpha = 1;
  let particleCloudTarget = 1;
  let particleCanvasHasContent = false;
  let particleCameraDirty = false;
  let rayFadeRafId = null;
  let rayFadeLastTs = 0;
  let rayFadeLastFallbackApply = 0;

  function setEffectColors(colors) {
    if (!colors) {
      return;
    }
    cachedEffectColors = {
      tcp: colors.tcp,
      udp: colors.udp,
      netIn: colors.netIn,
      netOut: colors.netOut,
    };
  }

  function isGlobeActivityEffectsEnabled() {
    return config.aobobo.globeActivityEffects !== false;
  }

  function isConnParticlesEnabled() {
    return isGlobeActivityEffectsEnabled() && props.showConnParticles;
  }

  function getConnParticleDirection() {
    return config.aobobo.globeConnParticleDirection === 'out' ? 'out' : 'in';
  }

  function isNetRaysEnabled() {
    return isGlobeActivityEffectsEnabled() && props.showNetRays;
  }

  function getRayFadeState(id) {
    if (!raySeriesFadeState[id]) {
      raySeriesFadeState[id] = {
        alpha: 0,
        target: 0,
        baseLine: 0,
        baseTrail: 0,
        lastData: [],
        clearAtZero: false,
        needsClear: false,
      };
    }
    return raySeriesFadeState[id];
  }

  function hasVisibleOrPendingRays() {
    return GLOBE_ACTIVITY_SERIES_IDS.some((id) => {
      const state = raySeriesFadeState[id];
      return state && (state.alpha > 0 || state.target > 0 || state.lastData.length > 0);
    });
  }

  /**
   * Apply current ray fade alphas directly via the lines3D / trail2 fragment
   * shader `color` uniform (`[1, 1, 1, alpha]`), avoiding chart.setOption,
   * avoiding coastline/ray geometry re-tessellation, and preserving trail phase.
   * Returns true if applied directly via GL uniforms.
   */
  function applyRayFadeUniforms() {
    const chart = getChart();
    if (!chart) {
      return false;
    }

    try {
      const seriesModels = chart.getModel?.()?.getSeriesByType?.('lines3D');
      if (!Array.isArray(seriesModels)) {
        return false;
      }

      let appliedAny = false;
      let needsDataClear = false;

      seriesModels.forEach((seriesModel) => {
        const id = seriesModel?.get?.('id');
        if (!isGlobeActivitySeriesId(id)) {
          return;
        }
        const state = raySeriesFadeState[id];
        if (!state) {
          return;
        }
        const view = chart.getViewOfSeriesModel?.(seriesModel);
        if (!view) {
          return;
        }

        const colorUniform = [1, 1, 1, state.alpha];
        if (view._linesMesh?.material?.uniforms?.color) {
          view._linesMesh.material.set('color', colorUniform);
          appliedAny = true;
        }
        if (view._trailMesh?.material?.uniforms?.color) {
          view._trailMesh.material.set('color', colorUniform);
          appliedAny = true;
        }
        if (state.needsClear) {
          needsDataClear = true;
        }
      });

      if (appliedAny) {
        chart.getZr?.()?.refresh?.();
      }

      if (needsDataClear) {
        const clearSeries = [];
        GLOBE_ACTIVITY_SERIES_IDS.forEach((id) => {
          const state = raySeriesFadeState[id];
          if (state?.needsClear) {
            state.needsClear = false;
            clearSeries.push({
              id,
              effect: { show: false },
              data: [],
            });
          }
        });
        if (clearSeries.length > 0) {
          setOptionPreservingView({ series: clearSeries });
        }
      }

      return appliedAny;
    } catch {
      return false;
    }
  }

  function applyRayFadeFallbackSetOption() {
    const chart = getChart();
    if (!chart) {
      return;
    }

    const series = [];
    GLOBE_ACTIVITY_SERIES_IDS.forEach((id) => {
      const state = raySeriesFadeState[id];
      if (!state) {
        return;
      }
      const entry = {
        id,
        lineStyle: { opacity: state.baseLine * state.alpha },
        effect: { trailOpacity: state.baseTrail * state.alpha },
      };
      if (state.needsClear) {
        entry.data = [];
        entry.effect.show = false;
        state.needsClear = false;
      }
      series.push(entry);
    });

    if (series.length > 0) {
      setOptionPreservingView({ series });
    }
  }

  // Keep full base opacity in the vertex buffer so the fragment shader's
  // `color` uniform can smoothly modulate [0..1] alpha without rebuilding VBOs.
  function applyRayFadeToSeriesOptions(seriesOptions) {
    const raysEnabled = isNetRaysEnabled();
    return seriesOptions.map((series) => {
      const state = getRayFadeState(series.id);
      state.baseLine = series.lineStyle.opacity;
      state.baseTrail = series.effect.trailOpacity;

      if (series.data.length > 0) {
        state.lastData = series.data;
        state.target = raysEnabled ? 1 : 0;
        state.clearAtZero = !raysEnabled;
      } else if (state.lastData.length > 0 && state.alpha > 0.01) {
        series.data = state.lastData;
        series.effect.show = true;
        state.target = 0;
        state.clearAtZero = true;
      } else {
        state.lastData = [];
        state.target = 0;
        state.clearAtZero = false;
      }

      return series;
    });
  }

  function getActivitySeriesOptions() {
    return applyRayFadeToSeriesOptions(buildActivitySeriesOptions({
      locations: props.locations,
      colors: cachedEffectColors,
      isMobile: isMobile.value,
      enabled: isGlobeActivityEffectsEnabled(),
      theme: props.theme,
    }));
  }

  function runRayFadeFrame(timestamp) {
    rayFadeRafId = null;
    if (!getChart()) {
      return;
    }
    if (document.hidden) {
      rayFadeLastTs = 0;
      return;
    }

    if (!rayFadeLastTs) {
      rayFadeLastTs = timestamp;
    }
    const dt = Math.min((timestamp - rayFadeLastTs) / 1000, 0.1);
    rayFadeLastTs = timestamp;

    let pending = false;
    let changed = false;

    GLOBE_ACTIVITY_SERIES_IDS.forEach((id) => {
      const state = raySeriesFadeState[id];
      if (!state || state.alpha === state.target) {
        return;
      }
      const direction = Math.sign(state.target - state.alpha);
      state.alpha = Math.min(1, Math.max(
        0,
        state.alpha + (direction * dt) / RAY_FADE_SECONDS,
      ));
      if ((direction > 0 && state.alpha > state.target)
        || (direction < 0 && state.alpha < state.target)) {
        state.alpha = state.target;
      }
      changed = true;
      if (state.alpha === 0 && state.target === 0 && state.clearAtZero) {
        state.clearAtZero = false;
        state.lastData = [];
        state.needsClear = true;
      }
      if (state.alpha !== state.target) {
        pending = true;
      }
    });

    if (changed) {
      const appliedUniform = applyRayFadeUniforms();
      if (!appliedUniform
        && (!pending || timestamp - rayFadeLastFallbackApply >= RAY_FADE_FALLBACK_APPLY_MS)) {
        rayFadeLastFallbackApply = timestamp;
        applyRayFadeFallbackSetOption();
      }
    }

    if (pending) {
      rayFadeRafId = requestAnimationFrame(runRayFadeFrame);
    } else {
      rayFadeLastTs = 0;
    }
  }

  function startRayFadeLoop() {
    if (rayFadeRafId || typeof window === 'undefined' || document.hidden) {
      return;
    }
    const pending = GLOBE_ACTIVITY_SERIES_IDS.some((id) => (
      raySeriesFadeState[id]
        && raySeriesFadeState[id].alpha !== raySeriesFadeState[id].target
    ));
    if (!pending) {
      return;
    }
    rayFadeLastTs = 0;
    rayFadeRafId = requestAnimationFrame(runRayFadeFrame);
  }

  function stopRayFadeLoop() {
    if (rayFadeRafId) {
      cancelAnimationFrame(rayFadeRafId);
      rayFadeRafId = null;
    }
    rayFadeLastTs = 0;
  }

  function buildRaySignature() {
    if (!isGlobeActivityEffectsEnabled()) {
      return 'disabled';
    }
    return buildTrafficRayCountSignature(props.locations || [], isMobile.value);
  }

  function buildConnectionParticleSignature() {
    if (!isGlobeActivityEffectsEnabled()) {
      return 'disabled';
    }
    return buildConnectionParticleCountSignature(props.locations || [], isMobile.value);
  }

  function clearActivityEffectTimer() {
    if (activityEffectTimer) {
      window.clearTimeout(activityEffectTimer);
      activityEffectTimer = null;
    }
  }

  function clearParticleCanvas() {
    if (!particleCanvasHasContent) {
      return;
    }
    const canvas = particleCanvasRef.value;
    if (!canvas) {
      particleCanvasHasContent = false;
      return;
    }
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    particleCanvasHasContent = false;
  }

  function syncParticleCanvasSize() {
    const canvas = particleCanvasRef.value;
    const rect = getContainerRect();
    if (!canvas || !rect || rect.width <= 0 || rect.height <= 0) {
      return null;
    }

    const dpr = getGlobeRendererPixelRatio(isMobile.value);
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);

    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      particleCanvasHasContent = false;
    }

    return {
      ctx: canvas.getContext('2d'),
      rect,
      dpr,
      width,
      height,
    };
  }

  function paintConnectionParticles(sharedFrame = null) {
    const chart = getChart();
    if (!chart || connectionParticles.length === 0 || particleCloudAlpha <= 0) {
      clearParticleCanvas();
      return;
    }

    const surface = syncParticleCanvasSize();
    if (!surface?.ctx) {
      return;
    }

    const frame = sharedFrame || getProjectionFrame(surface.rect);
    if (!frame) {
      return;
    }

    const { ctx, dpr, width, height } = surface;
    const tcpSprite = getParticleSprite(cachedEffectColors.tcp);
    const udpSprite = getParticleSprite(cachedEffectColors.udp);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    let drewAny = false;
    for (let i = 0; i < connectionParticles.length; i += 1) {
      const particle = connectionParticles[i];
      const position = projectLatLngWithFrame(
        frame,
        particle.lng,
        particle.lat,
        0,
        projScratch,
        { cullBackface: true },
      );
      if (position) {
        const visual = getConnectionParticleVisual(particle);
        const alpha = visual.alpha * particleCloudAlpha;
        if (alpha > 0.01) {
          const sprite = particle.protocol === 'udp' ? udpSprite : tcpSprite;
          const glowRadius = Math.max(1.8, particle.size * 2.55 * visual.scale);

          ctx.globalAlpha = alpha > 1 ? 1 : alpha;
          ctx.drawImage(
            sprite,
            position.x - glowRadius,
            position.y - glowRadius,
            glowRadius * 2,
            glowRadius * 2,
          );
          drewAny = true;
        }
      }
    }

    ctx.globalAlpha = 1;
    particleCanvasHasContent = drewAny;
    particleCameraDirty = false;
  }

  function stopConnectionParticleLoop() {
    if (particleRafId) {
      cancelAnimationFrame(particleRafId);
      particleRafId = null;
    }
    particleLastTs = 0;
  }

  function runConnectionParticleFrame(timestamp) {
    particleRafId = null;
    if (!getChart() || connectionParticles.length === 0) {
      clearParticleCanvas();
      return;
    }

    if (document.hidden) {
      particleLastTs = 0;
      return;
    }

    if (!particleLastTs) {
      particleLastTs = timestamp;
    }
    const dt = Math.min((timestamp - particleLastTs) / 1000, 0.05);
    particleLastTs = timestamp;

    if (particleCloudAlpha !== particleCloudTarget) {
      const direction = Math.sign(particleCloudTarget - particleCloudAlpha);
      particleCloudAlpha = Math.min(1, Math.max(
        0,
        particleCloudAlpha + (direction * dt) / PARTICLE_CLOUD_FADE_SECONDS,
      ));
      if ((direction > 0 && particleCloudAlpha > particleCloudTarget)
        || (direction < 0 && particleCloudAlpha < particleCloudTarget)) {
        particleCloudAlpha = particleCloudTarget;
      }
      if (particleCloudAlpha === 0 && particleCloudTarget === 0) {
        clearParticleCanvas();
        particleLastTs = 0;
        return;
      }
    }

    if (!activityEffectsPaused) {
      stepConnectionParticles(connectionParticles, dt, isMobile.value, getConnParticleDirection());
      if (connectionParticles.length === 0) {
        clearParticleCanvas();
        particleLastTs = 0;
        return;
      }
    }

    paintConnectionParticles();
    particleRafId = requestAnimationFrame(runConnectionParticleFrame);
  }

  function startConnectionParticleLoop() {
    if (particleRafId || typeof window === 'undefined' || document.hidden) {
      return;
    }
    if (connectionParticles.length === 0 || (particleCloudAlpha === 0 && particleCloudTarget === 0)) {
      return;
    }
    particleLastTs = 0;
    particleRafId = requestAnimationFrame(runConnectionParticleFrame);
  }

  /**
   * Called from OrbitControl 'update' handler with the frame already computed
   * for marker projection:
   * - If the particle rAF loop is actively running, defer painting to that rAF
   *   tick (avoiding double-clear/double-paint per frame during auto-rotate!).
   * - If the particle loop is paused/idle (e.g. during drag or reduced motion),
   *   repaint immediately using the shared projection frame so visible particles
   *   stay locked to the rotating globe surface.
   */
  function syncParticlesWithCamera(sharedFrame) {
    if (connectionParticles.length === 0 || particleCloudAlpha <= 0) {
      if (particleCanvasHasContent) {
        clearParticleCanvas();
      }
      return;
    }
    if (particleRafId && !activityEffectsPaused) {
      particleCameraDirty = true;
      return;
    }
    paintConnectionParticles(sharedFrame);
  }

  function rebuildConnectionParticles(force = false) {
    const signature = [
      buildConnectionParticleSignature(),
      props.theme,
      isMobile.value ? 1 : 0,
      getConnParticleDirection(),
      props.showConnParticles ? 1 : 0,
    ].join('#');

    if (!force && signature === lastConnectionParticleSignature) {
      return;
    }
    lastConnectionParticleSignature = signature;

    particleCloudTarget = isConnParticlesEnabled() ? 1 : 0;

    if (!isGlobeActivityEffectsEnabled()) {
      connectionParticles = [];
    } else {
      connectionParticles = reconcileConnectionParticlePool(
        connectionParticles,
        planConnectionParticleGroups({
          locations: props.locations,
          isMobile: isMobile.value,
          enabled: true,
        }),
        isMobile.value,
        getConnParticleDirection(),
      );
    }

    if (connectionParticles.length === 0) {
      clearParticleCanvas();
      stopConnectionParticleLoop();
      return;
    }

    if (particleCloudTarget > 0 || particleCloudAlpha > 0) {
      startConnectionParticleLoop();
      paintConnectionParticles();
    } else {
      clearParticleCanvas();
    }
  }

  function setActivityEffectsPaused(paused) {
    activityEffectsPaused = paused;
    const chart = getChart();
    if (!chart) {
      return;
    }

    try {
      const seriesModels = chart.getModel().getSeriesByType('lines3D');
      seriesModels.forEach((seriesModel) => {
        const id = seriesModel?.get?.('id');
        if (!isGlobeActivitySeriesId(id)) {
          return;
        }
        const view = chart.getViewOfSeriesModel(seriesModel);
        if (!view) {
          return;
        }
        if (paused) {
          view.pauseEffect?.();
        } else {
          view.resumeEffect?.();
        }
      });
    } catch {
      // Internal APIs may change; ignore if unavailable.
    }

    if (!paused && connectionParticles.length > 0 && (particleCloudTarget > 0 || particleCloudAlpha > 0)) {
      startConnectionParticleLoop();
    }
  }

  function syncLastRaySignature() {
    lastRaySignature = `${buildRaySignature()}#${props.theme}#${isMobile.value ? 1 : 0}#${props.showNetRays ? 1 : 0}`;
  }

  function applyActivitySeries(force = false) {
    if (!getChart() || document.hidden) {
      return;
    }

    rebuildConnectionParticles(force);

    // When net rays are disabled and already fully faded out/cleared, skip
    // WebGL setOption completely so WS updates cause zero GL work.
    if (!force && !isNetRaysEnabled() && !hasVisibleOrPendingRays()) {
      syncLastRaySignature();
      return;
    }

    const raySignature = `${buildRaySignature()}#${props.theme}#${isMobile.value ? 1 : 0}#${props.showNetRays ? 1 : 0}`;
    if (!force && raySignature === lastRaySignature) {
      return;
    }
    lastRaySignature = raySignature;

    setOptionPreservingView({
      series: getActivitySeriesOptions(),
    });
    applyRayFadeUniforms();
    startRayFadeLoop();

    if (activityEffectsPaused) {
      setActivityEffectsPaused(true);
    }
  }

  function scheduleActivitySeriesUpdate(force = false) {
    if (!getChart() || document.hidden) {
      return;
    }

    if (!isGlobeActivityEffectsEnabled() || force) {
      clearActivityEffectTimer();
      applyActivitySeries(true);
      return;
    }

    if (activityEffectTimer) {
      return;
    }

    activityEffectTimer = window.setTimeout(() => {
      activityEffectTimer = null;
      applyActivitySeries(false);
    }, ACTIVITY_EFFECT_UPDATE_MS);
  }

  function handleNetRaysToggle() {
    if (!getChart()) {
      return;
    }

    const enabled = isNetRaysEnabled();
    syncLastRaySignature();

    if (!enabled) {
      // Turning rays OFF: just drive fade targets to 0 via GL uniforms — no
      // setOption until alpha reaches 0 and data is cleared!
      let hasActive = false;
      GLOBE_ACTIVITY_SERIES_IDS.forEach((id) => {
        const state = raySeriesFadeState[id];
        if (state && (state.alpha > 0 || state.lastData.length > 0)) {
          state.target = 0;
          state.clearAtZero = true;
          hasActive = true;
        }
      });
      if (hasActive) {
        startRayFadeLoop();
      }
      return;
    }

    // Turning rays ON: populate ray geometry if needed, then smoothly fade in.
    setOptionPreservingView({
      series: getActivitySeriesOptions(),
    });
    applyRayFadeUniforms();
    startRayFadeLoop();
    if (activityEffectsPaused) {
      setActivityEffectsPaused(true);
    }
  }

  function resumeLoopsIfNeeded() {
    if (connectionParticles.length > 0 && !activityEffectsPaused && (particleCloudTarget > 0 || particleCloudAlpha > 0)) {
      startConnectionParticleLoop();
    }
    startRayFadeLoop();
    if (particleCameraDirty) {
      paintConnectionParticles();
    }
  }

  function pauseLoopsForBackground() {
    clearActivityEffectTimer();
    stopConnectionParticleLoop();
    stopRayFadeLoop();
  }

  function resetEffectsState({ releaseCanvas = false } = {}) {
    clearActivityEffectTimer();
    stopConnectionParticleLoop();
    stopRayFadeLoop();
    clearParticleCanvas();
    if (releaseCanvas) {
      const canvas = particleCanvasRef.value;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      particleCanvasHasContent = false;
    }
    connectionParticles = [];
    lastRaySignature = '';
    lastConnectionParticleSignature = '';
    activityEffectsPaused = false;
    particleCameraDirty = false;
    GLOBE_ACTIVITY_SERIES_IDS.forEach((id) => {
      if (raySeriesFadeState[id]) {
        raySeriesFadeState[id].alpha = 0;
        raySeriesFadeState[id].target = 0;
        raySeriesFadeState[id].lastData = [];
        raySeriesFadeState[id].clearAtZero = false;
        raySeriesFadeState[id].needsClear = false;
      }
    });
  }

  return {
    setEffectColors,
    getActivitySeriesOptions,
    applyRayFadeUniforms,
    startRayFadeLoop,
    stopRayFadeLoop,
    rebuildConnectionParticles,
    paintConnectionParticles,
    syncParticlesWithCamera,
    setActivityEffectsPaused,
    syncLastRaySignature,
    scheduleActivitySeriesUpdate,
    handleNetRaysToggle,
    resumeLoopsIfNeeded,
    pauseLoopsForBackground,
    resetEffectsState,
    isEffectsPaused: () => activityEffectsPaused,
  };
}

export default useGlobeActivityEffects;
