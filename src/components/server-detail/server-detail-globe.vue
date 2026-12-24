<template>
  <div
    ref="boxRef"
    class="server-detail-globe"
    :class="{
      'server-detail-globe--ready': ready && sizeReady,
      'server-detail-globe--has-location': hasLocation,
    }"
  >
    <canvas
      v-show="ready && sizeReady"
      ref="canvasRef"
      class="server-detail-globe__chart"
      aria-hidden="true"
    />
    <div
      v-if="!ready || !sizeReady"
      class="server-detail-globe__placeholder"
      aria-hidden="true"
    >
      <i class="ri-earth-line" />
    </div>
    <div
      v-if="locationName && ready"
      class="server-detail-globe__label"
    >
      {{ locationName }}
    </div>
  </div>
</template>

<script setup>
import {
  computed,
  nextTick,
  onActivated,
  onDeactivated,
  onMounted,
  onUnmounted,
  ref,
  watch,
} from 'vue';
import { useStore } from 'vuex';
import {
  geoOrthographic,
  geoPath,
} from 'd3-geo';

// Module-level caches shared across every detail drawer/page visit.
let cachedWorldGeoJson = null;
let worldGeoJsonPromise = null;
const sphereGeometry = { type: 'Sphere' };

function loadWorldGeoJson() {
  if (cachedWorldGeoJson) {
    return Promise.resolve(cachedWorldGeoJson);
  }
  if (!worldGeoJsonPromise) {
    worldGeoJsonPromise = import('@/data/world.geo.json')
      .then((mod) => {
        cachedWorldGeoJson = mod.default || mod;
        return cachedWorldGeoJson;
      })
      .catch((error) => {
        worldGeoJsonPromise = null;
        throw error;
      });
  }
  return worldGeoJsonPromise;
}

const props = defineProps({
  location: {
    type: Object,
    default: () => ({}),
  },
});

const store = useStore();

const boxRef = ref(null);
const canvasRef = ref(null);
const boxSize = ref({
  width: 0,
  height: 0,
});
const worldGeoJson = ref(cachedWorldGeoJson);
const loaded = ref(Boolean(cachedWorldGeoJson));
const isDeactivated = ref(false);

let resizeObserver = null;
let renderFrame = 0;

function normalizeCountryCode(code) {
  if (typeof code !== 'string') {
    return '';
  }

  const normalized = code.trim().toLowerCase();
  if (normalized === 'uk') {
    return 'gb';
  }
  return normalized.length === 2 ? normalized : '';
}

const sizeReady = computed(() => !isDeactivated.value
  && boxSize.value.width > 0
  && boxSize.value.height > 0);

const resolvedTheme = computed(() => store.state.resolvedTheme || 'dark');

function readThemeToken(name, fallback) {
  if (typeof window === 'undefined') {
    return fallback;
  }
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function readThemePalette() {
  const accentRgb = readThemeToken('--accent-primary-rgb', '78, 144, 255');
  const marker = readThemeToken(
    '--globe-marker-active',
    resolvedTheme.value === 'light' ? '#ffc853' : '#2ecfff',
  );

  if (resolvedTheme.value === 'light') {
    return {
      isLight: true,
      oceanCenter: '#dcebfa',
      oceanMid: '#cfe5fb',
      oceanEdge: '#bfdcf7',
      land: '#f6f9fd',
      landBorder: 'rgba(100, 148, 198, 0.54)',
      highlight: 'rgba(59, 130, 246, 0.46)',
      highlightBorder: 'rgba(255, 255, 255, 0.94)',
      innerRimZero: 'rgba(232, 244, 255, 0)',
      innerRimMid: 'rgba(236, 246, 255, 0.24)',
      innerRimEdge: 'rgba(244, 250, 255, 0.68)',
      specularZero: 'rgba(255, 255, 255, 0)',
      specularPeak: 'rgba(255, 255, 255, 0.24)',
      sphereEdgeStroke: 'rgba(168, 204, 238, 0.45)',
      marker: '#facc15',
      markerShadow: 'rgba(0, 0, 0, 0.22)',
    };
  }

  return {
    isLight: false,
    oceanCenter: '#0d2038',
    oceanMid: '#071323',
    oceanEdge: '#040b15',
    land: `rgba(${accentRgb}, 0.26)`,
    landBorder: `rgba(${accentRgb}, 0.22)`,
    highlight: `rgba(${accentRgb}, 0.48)`,
    highlightBorder: `rgba(${accentRgb}, 0.42)`,
    terminatorZero: 'rgba(2, 8, 18, 0)',
    terminatorDark: 'rgba(2, 8, 18, 0.42)',
    innerRimZero: `rgba(${accentRgb}, 0)`,
    innerRimMid: `rgba(${accentRgb}, 0.14)`,
    innerRimEdge: `rgba(${accentRgb}, 0.42)`,
    specularZero: 'rgba(210, 238, 255, 0)',
    specularPeak: 'rgba(210, 238, 255, 0.08)',
    sphereEdgeStroke: `rgba(${accentRgb}, 0.26)`,
    marker,
    markerShadow: 'rgba(0, 0, 0, 0.32)',
  };
}

const locationLat = computed(() => Number(props.location?.lat));
const locationLon = computed(() => Number(
  props.location?.lng !== undefined ? props.location.lng : props.location?.lon,
));
const hasLocation = computed(() => Number.isFinite(locationLat.value)
  && Number.isFinite(locationLon.value));

const countryCode = computed(() => normalizeCountryCode(props.location?.countryCode));
const locationName = computed(() => props.location?.name || '');
const ready = computed(() => loaded.value && hasLocation.value);

const targetCountryFeature = computed(() => {
  if (!ready.value || !worldGeoJson.value || !countryCode.value) {
    return null;
  }

  return worldGeoJson.value.features?.find((feature) => (
    normalizeCountryCode(feature.properties?.iso_a2) === countryCode.value
  )) || null;
});

function renderGlobeCanvas() {
  const canvas = canvasRef.value;
  if (!canvas || !ready.value || !sizeReady.value || !worldGeoJson.value) {
    return;
  }

  const { width, height } = boxSize.value;
  const dpr = typeof window !== 'undefined'
    ? Math.min(Math.max(Number(window.devicePixelRatio) || 1, 1), 3)
    : 1;
  const pixelWidth = Math.max(1, Math.round(width * dpr));
  const pixelHeight = Math.max(1, Math.round(height * dpr));

  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }

  const palette = readThemePalette();
  const cx = width / 2;
  const cy = height / 2;
  // Fill the widget generously (matching original distance: 150) without any
  // outer halo ring so CSS drop-shadow hugs the sphere silhouette cleanly.
  const radius = Math.max(12, Math.min(width, height) * 0.465);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const projection = geoOrthographic()
    .translate([cx, cy])
    .scale(radius)
    .rotate([-locationLon.value, -locationLat.value, 0])
    .clipAngle(90)
    .precision(0.25);
  const path = geoPath(projection, ctx);

  // 1. Clip cleanly inside the sphere.
  ctx.save();
  ctx.beginPath();
  path(sphereGeometry);
  ctx.clip();

  // 2. Smooth 3D-lit ocean base (no muddy dark stops).
  const oceanGradient = ctx.createRadialGradient(
    cx - radius * 0.28,
    cy - radius * 0.28,
    radius * 0.08,
    cx,
    cy,
    radius * 1.08,
  );
  oceanGradient.addColorStop(0, palette.oceanCenter);
  oceanGradient.addColorStop(0.62, palette.oceanMid);
  oceanGradient.addColorStop(1, palette.oceanEdge);
  ctx.fillStyle = oceanGradient;
  ctx.fillRect(cx - radius - 2, cy - radius - 2, radius * 2 + 4, radius * 2 + 4);

  // 3. Vector-crisp continents.
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.fillStyle = palette.land;
  ctx.strokeStyle = palette.landBorder;
  ctx.lineWidth = 0.65;

  ctx.beginPath();
  const features = worldGeoJson.value.features || [];
  for (let i = 0; i < features.length; i += 1) {
    path(features[i]);
  }
  ctx.fill('evenodd');
  ctx.stroke();
  ctx.restore();

  // 4. Highlighted target country.
  if (targetCountryFeature.value) {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    path(targetCountryFeature.value);
    ctx.fillStyle = palette.highlight;
    ctx.fill('evenodd');
    ctx.strokeStyle = palette.highlightBorder;
    ctx.lineWidth = 1.0;
    ctx.stroke();
    ctx.restore();
  }

  // 5. Dark mode lambert directional depth shading (same-hue transparent stop).
  if (!palette.isLight) {
    const terminatorGradient = ctx.createRadialGradient(
      cx - radius * 0.34,
      cy - radius * 0.34,
      radius * 0.24,
      cx + radius * 0.14,
      cy + radius * 0.14,
      radius * 1.15,
    );
    terminatorGradient.addColorStop(0, palette.terminatorZero);
    terminatorGradient.addColorStop(0.58, palette.terminatorZero);
    terminatorGradient.addColorStop(1, palette.terminatorDark);
    ctx.fillStyle = terminatorGradient;
    ctx.fillRect(cx - radius - 2, cy - radius - 2, radius * 2 + 4, radius * 2 + 4);
  }

  // 6. Pure inner atmospheric Fresnel rim (strictly same-hue transparent → rim
  //    so Canvas 2D gradient interpolation never passes through muddy grey).
  const rimGradient = ctx.createRadialGradient(
    cx,
    cy,
    radius * 0.68,
    cx,
    cy,
    radius,
  );
  rimGradient.addColorStop(0, palette.innerRimZero);
  rimGradient.addColorStop(0.62, palette.innerRimMid);
  rimGradient.addColorStop(1, palette.innerRimEdge);
  ctx.fillStyle = rimGradient;
  ctx.fillRect(cx - radius - 2, cy - radius - 2, radius * 2 + 4, radius * 2 + 4);

  // 7. Soft upper-left glaze highlight for subtle spherical volume.
  const specularGradient = ctx.createRadialGradient(
    cx - radius * 0.34,
    cy - radius * 0.34,
    0,
    cx - radius * 0.34,
    cy - radius * 0.34,
    radius * 0.56,
  );
  specularGradient.addColorStop(0, palette.specularPeak);
  specularGradient.addColorStop(1, palette.specularZero);
  ctx.fillStyle = specularGradient;
  ctx.fillRect(cx - radius - 2, cy - radius - 2, radius * 2 + 4, radius * 2 + 4);

  ctx.restore();

  // 8. Delicate crisp sphere edge outline.
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = palette.sphereEdgeStroke;
  ctx.lineWidth = 0.75;
  ctx.stroke();

  // 9. Clean core location marker dot with center glint (no muddy outer halo).
  const point = projection([locationLon.value, locationLat.value]);
  if (point) {
    const [px, py] = point;
    const coreRadius = Math.max(4.2, radius * 0.088);
    const glintRadius = Math.max(1.6, coreRadius * 0.38);

    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, coreRadius, 0, Math.PI * 2);
    ctx.fillStyle = palette.marker;
    ctx.shadowColor = palette.markerShadow;
    ctx.shadowBlur = 4;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 1;
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(px, py, glintRadius, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.fill();
  }
}

function scheduleRender() {
  if (renderFrame || typeof window === 'undefined') {
    return;
  }
  renderFrame = window.requestAnimationFrame(() => {
    renderFrame = 0;
    renderGlobeCanvas();
  });
}

function cancelScheduledRender() {
  if (renderFrame && typeof window !== 'undefined') {
    window.cancelAnimationFrame(renderFrame);
    renderFrame = 0;
  }
}

function setBoxSize(width, height) {
  const nextSize = {
    width: Math.round(width),
    height: Math.round(height),
  };
  if (
    Math.abs(nextSize.width - boxSize.value.width) < 1
    && Math.abs(nextSize.height - boxSize.value.height) < 1
  ) {
    return;
  }
  boxSize.value = nextSize;
  scheduleRender();
}

function updateBoxSize() {
  if (!boxRef.value) {
    return;
  }
  const rect = boxRef.value.getBoundingClientRect();
  setBoxSize(rect.width, rect.height);
}

function handleVisibilityResume() {
  if (isDeactivated.value || document.hidden) {
    return;
  }
  updateBoxSize();
  scheduleRender();
}

watch(
  () => [
    ready.value,
    sizeReady.value,
    countryCode.value,
    locationLon.value,
    locationLat.value,
    resolvedTheme.value,
  ],
  () => {
    scheduleRender();
  },
  { immediate: true },
);

onMounted(async () => {
  document.addEventListener('visibilitychange', handleVisibilityResume);
  window.addEventListener('pageshow', handleVisibilityResume);
  updateBoxSize();
  if (typeof ResizeObserver !== 'undefined' && boxRef.value) {
    resizeObserver = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect;
      if (!cr) {
        return;
      }
      setBoxSize(cr.width, cr.height);
    });
    resizeObserver.observe(boxRef.value);
  }

  if (!cachedWorldGeoJson) {
    try {
      const geoJson = await loadWorldGeoJson();
      worldGeoJson.value = geoJson;
      loaded.value = true;
      await nextTick();
      scheduleRender();
    } catch (error) {
      console.error('Failed to load world geojson for detail globe:', error);
    }
  } else {
    scheduleRender();
  }
});

onUnmounted(() => {
  document.removeEventListener('visibilitychange', handleVisibilityResume);
  window.removeEventListener('pageshow', handleVisibilityResume);
  cancelScheduledRender();
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
});

onActivated(() => {
  isDeactivated.value = false;
  updateBoxSize();
  scheduleRender();
});

onDeactivated(() => {
  isDeactivated.value = true;
  cancelScheduledRender();
});
</script>

<style lang="scss" scoped>
.server-detail-globe {
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
  overflow: visible;
  border-radius: 0;
  pointer-events: none;

  &__chart,
  &__placeholder {
    width: 100%;
    height: 100%;
  }

  &__chart {
    display: block;
    filter: drop-shadow(0 10px 18px rgba(var(--accent-primary-rgb), 0.18));
  }

  &__placeholder {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--globe-marker-active);
    background: transparent;

    i {
      font-size: 30px;
      line-height: 1;
      opacity: 0.76;
    }
  }

  &__label {
    position: absolute;
    right: 8px;
    bottom: 8px;
    max-width: calc(100% - 16px);
    padding: 2px 7px;
    border: 1px solid var(--panel-chip-border);
    border-radius: 999px;
    overflow: hidden;
    background: var(--globe-popup-bg);
    color: var(--text-primary);
    font-size: 10px;
    font-weight: 600;
    line-height: 1.4;
    text-overflow: ellipsis;
    white-space: nowrap;
    opacity: 0;
    transform: translateY(3px);
    transition:
      opacity var(--transition-fast),
      transform var(--transition-fast);
  }
}

@media (hover: hover) {
  :global(.globe-focus-btn--visual:hover) .server-detail-globe__label,
  :global(.globe-focus-btn--visual:focus-visible) .server-detail-globe__label {
    opacity: 1;
    transform: translateY(0);
  }
}

@media screen and (max-width: 768px) {
  .server-detail-globe {
    &__chart {
      filter: drop-shadow(0 8px 14px rgba(var(--accent-primary-rgb), 0.14));
    }

    &__placeholder i {
      font-size: 24px;
    }

    &__label {
      display: none;
    }
  }
}
</style>
