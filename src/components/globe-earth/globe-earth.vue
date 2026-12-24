<template>
  <div
    ref="rootRef"
    :class="[
      'globe-earth',
      {
        'is-interacting': isMarkerAnimationSuspended,
        'theme-light': props.theme === 'light',
        'theme-dark': props.theme === 'dark',
      },
    ]"
  >
    <div v-if="!isReady || initError" class="globe-stage-fallback" aria-hidden="true" />

    <div
      ref="chartContainer"
      class="globe-container"
      :style="{
        opacity: isGlobeVisible ? 1 : 0,
        transition: 'opacity 0.25s ease',
      }"
    />
    <canvas
      ref="particleCanvas"
      class="globe-particle-layer"
      aria-hidden="true"
    />
    <div ref="markerLayer" class="marker-layer" />

    <div
      v-if="hoveredMarker && !isMobile"
      ref="tooltipWrapper"
      :class="[
        'marker-tooltip',
        tooltipState.placement,
        { 'is-visible': tooltipState.visible },
      ]"
      :style="tooltipInlineStyle"
    >
      <div class="tooltip-title">{{ hoveredMarker.label }}</div>
      <div class="tooltip-meta">{{ hoveredMarker.totalCount }} 台服务器</div>
      <div v-if="hoveredMarkerLocalTime" class="tooltip-time">
        当地时间 {{ hoveredMarkerLocalTime }}
      </div>
    </div>

    <div
      v-if="focusBubbleMarker && !isMobile"
      ref="focusBubbleWrapper"
      :class="[
        'marker-tooltip',
        'marker-focus-bubble',
        focusBubbleState.placement,
        { 'is-visible': focusBubbleState.visible },
      ]"
      :style="focusBubbleInlineStyle"
    >
      <div class="tooltip-title">{{ focusBubbleServerName }}</div>
    </div>

    <transition name="globe-popup-fade">
      <div
        v-if="selectedMarker"
        ref="popupWrapper"
        :class="[
          'popup-layer',
          {
            mobile: isMobile,
            hidden: !isMobile && !popupState.visible,
          },
        ]"
        :style="popupInlineStyle"
        @pointerenter="handlePopupEnter"
        @pointerleave="handlePopupLeave"
        @click.stop
      >
        <location-popup
          :location="selectedMarker"
          :local-time="selectedMarkerLocalTime"
          :mobile="isMobile"
          :placement="popupState.placement"
          :cycle-transfer-map="cycleTransferMap"
          @close="clearSelection"
          @select-server="handlePopupSelectServer"
        />
      </div>
    </transition>

    <transition name="globe-loading-fade">
      <div
        v-if="!isReady || initError"
        class="globe-loading"
        :class="{ 'is-error': initError }"
      >
        <template v-if="!initError">
          <icon-loading class="spin empty-icon" />
          <span>加载地球中...</span>
        </template>
        <template v-else>
          <icon-earth class="empty-icon" />
          <span>地球画面加载失败</span>
          <button type="button" class="globe-retry-btn" @click="handleManualRetry">
            重新加载地球
          </button>
        </template>
      </div>
    </transition>
  </div>
</template>

<script setup>
/* eslint-disable no-use-before-define */
import {
  computed,
  nextTick,
  onActivated,
  onDeactivated,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  watch,
} from 'vue';
import {
  init as initECharts,
  use as useECharts,
  graphic as echartsGraphic,
} from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { GlobeComponent } from 'echarts-gl/components';
import { Lines3DChart, Scatter3DChart } from 'echarts-gl/charts';
import graphicGL from 'echarts-gl/lib/util/graphicGL';
import {
  getCachedGlobeOceanMap,
  getGlobeRendererPixelRatio,
  THEME_COLORS,
} from '@/utils/globe-textures';
import { getLandPolygonsData } from '@/utils/globe-land-polygons.js';
import { createGlobeProjectionFrame } from '@/utils/globe-projection';
import { formatLocationLocalTime } from '@/utils/location-time';
import {
  getGlobeGLContext,
  disposeGlobeGLResources,
  inspectGlobeGLHealth,
  patchGlobeCanvasTextureCache,
  patchGlobeOrbitZoomControl,
} from '@/utils/globe-gl';
import {
  createAltitudeAnchorSeries,
  isGlobeActivitySeriesId,
} from '@/utils/globe-activity-effects';
import { useGlobeMarkers } from '@/composables/globe/use-globe-markers';
import { useGlobeActivityEffects } from '@/composables/globe/use-globe-activity-effects';
import { useGlobeCamera } from '@/composables/globe/use-globe-camera';
import { useGlobeContextRecovery } from '@/composables/globe/use-globe-context-recovery';
import config from '@/config';
import LocationPopup from '@/components/globe-earth/location-popup.vue';
import IconLoading from '@/components/icons/icon-loading.vue';
import IconEarth from '@/components/icons/icon-earth.vue';

useECharts([
  CanvasRenderer,
  GlobeComponent,
  Lines3DChart,
  Scatter3DChart,
]);
patchGlobeCanvasTextureCache(graphicGL);

// Theme-independent coastline geometry shared across all globe instances.
let cachedCoastlineData = null;

function getCoastlineSeriesData() {
  if (cachedCoastlineData) {
    return cachedCoastlineData;
  }

  const polygons = getLandPolygonsData();
  const data = [];
  polygons.forEach((polygon) => {
    polygon.geometry.coordinates.forEach((ring) => {
      data.push(ring.map(([lng, lat]) => [lng, lat]));
    });
  });

  cachedCoastlineData = data;
  return data;
}

const INITIAL_POINT_OF_VIEW = {
  lat: 24.5,
  lng: 114,
  altitude: 1.92,
};

const GLOBE_RADIUS = 100;
const GLOBE_OUTER_RADIUS = 118;
const CAMERA_FOV = 50;
const DEFAULT_FILL_RATIO = 0.92;
const AUTO_ROTATE_SPEED_MULTIPLIER = 2;
const MOBILE_MIN_VIEW_DISTANCE = GLOBE_RADIUS * 1.1;
const COASTLINE_SURFACE_OFFSET = 0.1;
const COASTLINE_SCALE = (GLOBE_RADIUS * 0.99 + COASTLINE_SURFACE_OFFSET) / GLOBE_RADIUS;
const MOBILE_BREAKPOINT = 768;
const COMPACT_GLOBE_WIDTH = 560;
const POPUP_PADDING = 16;
const POPUP_OFFSET = 20;
const INTERACTION_SETTLE_DELAY = 120;
const READY_FRAME_BUFFER = 2;
const GLOBE_REVEAL_DELAY = 220;
const FOREGROUND_RECOVERY_DEDUPE_MS = 1000;

function computeFitAltitude(width, height) {
  if (!width || !height) {
    return INITIAL_POINT_OF_VIEW.altitude;
  }
  const aspect = width / height;
  const vFovRad = (CAMERA_FOV * Math.PI) / 180;
  const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * aspect);
  const minHalfFov = Math.min(vFovRad, hFovRad) / 2;
  const targetHalfAngle = minHalfFov * DEFAULT_FILL_RATIO;
  const centerDistance = GLOBE_RADIUS / Math.sin(targetHalfAngle);
  return Math.max(centerDistance / GLOBE_RADIUS - 1, 0.1);
}

const props = defineProps({
  locations: {
    type: Array,
    default: () => [],
  },
  autoRotate: {
    type: Boolean,
    default: true,
  },
  rotateSpeed: {
    type: Number,
    default: 0.5,
  },
  showConnParticles: {
    type: Boolean,
    default: true,
  },
  showNetRays: {
    type: Boolean,
    default: true,
  },
  theme: {
    type: String,
    default: 'dark',
  },
  cycleTransferMap: {
    type: Object,
    default: () => ({}),
  },
});

const emit = defineEmits(['marker-click', 'select-server']);

const rootRef = ref(null);
const chartContainer = ref(null);
const particleCanvas = ref(null);
const markerLayer = ref(null);
const popupWrapper = ref(null);
const tooltipWrapper = ref(null);
const focusBubbleWrapper = ref(null);
const isReady = ref(false);
const isGlobeVisible = ref(false);
const initError = ref(false);
const isActivated = ref(true);
const isBackgroundSuspended = ref(false);
const hasPendingDataSync = ref(false);
const isMobile = ref(false);
const selectedMarker = ref(null);
const hoveredMarkerKey = ref(null);
const focusBubbleMarker = ref(null);
const focusBubbleServerName = ref('');
const isPopupHovered = ref(false);
const isUserInteracting = ref(false);
const isUserDragging = ref(false);
const isMarkerAnimationSuspended = ref(false);
const currentLocationTime = ref(Date.now());
const themePalette = ref(readThemePalette(props.theme));

const popupState = reactive({
  left: 0,
  top: 0,
  visible: false,
  placement: 'top',
});

const tooltipState = reactive({
  left: 0,
  top: 0,
  visible: false,
  placement: 'top',
});

const focusBubbleState = reactive({
  left: 0,
  top: 0,
  visible: false,
  placement: 'top',
});

let chart = null;
let orbitControl = null;
let appliedTheme = props.theme;
let appliedCompactMode = false;
let ignoreNextGlobeClick = false;
let ignoreClickTimer = null;
let interactionSettleTimer = null;
let focusBubbleTimer = null;
let localTimeTimer = null;
let resizeObserver = null;
let pendingResizeRaf = null;
let fitAltitude = INITIAL_POINT_OF_VIEW.altitude;
let lifecycleListeners = null;
let markerUpdateHandler = null;
let cachedContainerRect = null;
let revealTimer = null;
let readyFrameRafId = null;
let initFallbackTimer = null;
let lastForegroundRecoveryAt = -Infinity;

function readThemeToken(name, fallback) {
  if (typeof window === 'undefined') {
    return fallback;
  }

  const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function readThemePalette(theme) {
  if (theme === 'light') {
    return {
      ocean: '#e8f4ff',
      atmosphere: '#f0f8ff',
      markerOnline: readThemeToken('--globe-marker-active', '#ffae00'),
      markerOnlineSoft: readThemeToken('--globe-marker-active-soft', 'rgba(255, 200, 83, 0.26)'),
      markerOffline: readThemeToken('--globe-marker-muted', '#9aa3af'),
      markerOfflineSoft: readThemeToken('--globe-marker-muted-soft', 'rgba(154, 163, 175, 0.2)'),
      onlineRing: readThemeToken('--globe-ring-rgb', '255, 200, 83'),
      effectTcp: readThemeToken('--globe-effect-tcp', '#e08e00'),
      effectUdp: readThemeToken('--globe-effect-udp', '#ffc44d'),
      effectNetIn: readThemeToken('--globe-effect-net-in', '#f0a07a'),
      effectNetOut: readThemeToken('--globe-effect-net-out', '#8fa2f5'),
    };
  }

  return {
    ocean: '#061221',
    atmosphere: '#89c3eb',
    markerOnline: readThemeToken('--globe-marker-active', '#eaf4fc'),
    markerOnlineSoft: readThemeToken('--globe-marker-active-soft', 'rgba(46, 207, 255, 0.30)'),
    markerOffline: readThemeToken('--globe-marker-muted', '#6d7888'),
    markerOfflineSoft: readThemeToken('--globe-marker-muted-soft', 'rgba(109, 120, 136, 0.22)'),
    onlineRing: readThemeToken('--globe-ring-rgb', '46, 207, 255'),
    effectTcp: readThemeToken('--globe-effect-tcp', '#5eead4'),
    effectUdp: readThemeToken('--globe-effect-udp', '#f0abfc'),
    effectNetIn: readThemeToken('--globe-effect-net-in', '#f5b199'),
    effectNetOut: readThemeToken('--globe-effect-net-out', '#89c3eb'),
  };
}

function refreshThemePalette() {
  const palette = readThemePalette(props.theme);
  themePalette.value = palette;
  effects.setEffectColors({
    tcp: palette.effectTcp,
    udp: palette.effectUdp,
    netIn: palette.effectNetIn,
    netOut: palette.effectNetOut,
  });
}

function getContainerRect() {
  const container = chartContainer.value;
  if (!container) {
    return null;
  }
  if (!cachedContainerRect) {
    cachedContainerRect = container.getBoundingClientRect();
  }
  return cachedContainerRect;
}

function createCurrentProjectionFrame(rectOverride = null) {
  if (!chart) {
    return null;
  }
  const rect = rectOverride || getContainerRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  return createGlobeProjectionFrame(chart, rect);
}

function getOrbitControl() {
  if (orbitControl) {
    return orbitControl;
  }

  const views = chart?._componentsViews;
  if (!Array.isArray(views)) {
    return null;
  }

  const globeView = views.find((view) => view && view._control);
  orbitControl = globeView?._control || null;
  return orbitControl;
}

function getSceneEnvironment(theme) {
  if (theme === 'light') {
    return 'none';
  }

  return new echartsGraphic.LinearGradient(0, 0, 0, 1, [
    { offset: 0, color: '#07162b' },
    { offset: 0.48, color: '#031020' },
    { offset: 1, color: '#010814' },
  ]);
}

function isCompactGlobeViewport() {
  const fallbackWidth = typeof window !== 'undefined'
    ? window.innerWidth
    : COMPACT_GLOBE_WIDTH + 1;
  const width = chartContainer.value?.clientWidth || fallbackWidth;
  return isMobile.value || width <= COMPACT_GLOBE_WIDTH;
}

function getAtmosphereOption(theme) {
  const compact = isCompactGlobeViewport();

  if (theme === 'light') {
    return compact ? {
      show: true,
      offset: 1.2,
      color: '#cbe2f8',
      glowPower: 2.8,
      innerGlowPower: 5.4,
    } : {
      show: true,
      offset: 2.2,
      color: '#bedaf5',
      glowPower: 4.0,
      innerGlowPower: 4.6,
    };
  }

  return compact ? {
    show: true,
    offset: 1.4,
    color: '#90cbff',
    glowPower: 3.4,
    innerGlowPower: 3.8,
  } : {
    show: true,
    offset: 4.0,
    color: '#90cbff',
    glowPower: 5.8,
    innerGlowPower: 2.4,
  };
}

function getCoastlineLayerStyles(theme) {
  const colors = THEME_COLORS[theme] || THEME_COLORS.dark;
  const compact = isCompactGlobeViewport();

  if (!compact) {
    return [
      {
        width: colors.coastlineWidth,
        color: colors.coastline,
      },
    ];
  }

  if (theme === 'dark') {
    return [
      {
        width: colors.mobileCoastlineWidth,
        color: colors.mobileCoastline,
      },
    ];
  }

  return [
    {
      width: colors.mobileCoastlineHaloWidth,
      color: colors.mobileCoastlineHalo,
    },
    {
      width: colors.mobileCoastlineWidth,
      color: colors.mobileCoastline,
    },
  ];
}

function getCoastlineSeriesOptions() {
  const coastlineData = getCoastlineSeriesData();
  const coastlineLayers = getCoastlineLayerStyles(props.theme);

  return coastlineLayers.map((lineStyle, index) => ({
    id: `globe-coastline-${index}`,
    type: 'lines3D',
    coordinateSystem: 'globe',
    polyline: true,
    silent: true,
    blendMode: 'source-over',
    lineStyle: {
      width: lineStyle.width,
      color: lineStyle.color,
      opacity: 1,
    },
    data: coastlineData,
  }));
}

function getMarkerDimensions(count) {
  if (count > 9) {
    return {
      visualSize: 26, hitSize: 40, dotSize: 8, isLarge: true, ringMaxR: 2.6,
    };
  }
  if (count >= 7) {
    return {
      visualSize: 22, hitSize: 36, dotSize: 6, isLarge: false, ringMaxR: 1.8,
    };
  }
  if (count >= 5) {
    return {
      visualSize: 20, hitSize: 34, dotSize: 6, isLarge: false, ringMaxR: 1.7,
    };
  }
  if (count >= 3) {
    return {
      visualSize: 18, hitSize: 32, dotSize: 6, isLarge: false, ringMaxR: 1.5,
    };
  }
  if (count === 2) {
    return {
      visualSize: 16, hitSize: 30, dotSize: 6, isLarge: false, ringMaxR: 1.4,
    };
  }
  return {
    visualSize: 12, hitSize: 26, dotSize: 8, isLarge: false, ringMaxR: 1.2,
  };
}

const markerData = computed(() => {
  const palette = themePalette.value;

  return props.locations.map((location, index) => {
    const servers = location.servers || [];
    const totalCount = servers.length;
    const onlineCount = servers.filter((server) => server.online === 1).length;
    const hasOnline = onlineCount > 0;
    const {
      visualSize,
      hitSize,
      dotSize,
      isLarge,
      ringMaxR,
    } = getMarkerDimensions(totalCount);

    return {
      key: location.key || location.code || `${location.lat}-${location.lng}-${index}`,
      code: location.code,
      codes: location.codes || (location.code ? [location.code] : []),
      aliasCode: location.aliasCode || '',
      country: location.country || '',
      lat: location.lat,
      lng: location.lng,
      label: location.label,
      servers,
      hasOnline,
      totalCount,
      onlineCount,
      offlineCount: totalCount - onlineCount,
      visualSize,
      hitSize,
      dotSize,
      isLarge,
      ringMaxR,
      altitude: 0,
      markerColor: hasOnline ? palette.markerOnline : palette.markerOffline,
      markerColorSoft: hasOnline ? palette.markerOnlineSoft : palette.markerOfflineSoft,
      markerOfflineColor: palette.markerOffline,
    };
  });
});

const popupInlineStyle = computed(() => {
  if (isMobile.value) {
    return {};
  }

  return {
    left: `${popupState.left}px`,
    top: `${popupState.top}px`,
  };
});

const hoveredMarker = computed(() => {
  if (!hoveredMarkerKey.value) {
    return null;
  }
  return markerData.value.find((marker) => marker.key === hoveredMarkerKey.value) || null;
});

const hoveredMarkerLocalTime = computed(() => formatLocationLocalTime(
  hoveredMarker.value,
  currentLocationTime.value,
));

const selectedMarkerLocalTime = computed(() => formatLocationLocalTime(
  selectedMarker.value,
  currentLocationTime.value,
));

const tooltipInlineStyle = computed(() => ({
  left: `${tooltipState.left}px`,
  top: `${tooltipState.top}px`,
}));

const focusBubbleInlineStyle = computed(() => ({
  left: `${focusBubbleState.left}px`,
  top: `${focusBubbleState.top}px`,
}));

const camera = useGlobeCamera({
  globeRadius: GLOBE_RADIUS,
  initialPov: INITIAL_POINT_OF_VIEW,
  getOrbitControl,
  onAnimationFrame: () => {
    const frame = createCurrentProjectionFrame();
    if (frame) {
      markers.updateMarkerPositions(frame);
      effects.syncParticlesWithCamera(frame);
    }
  },
  onDragStart: () => {
    isUserInteracting.value = true;
    isUserDragging.value = true;
    suspendMarkerAnimations();
  },
  onDragEnd: () => {
    if (!isUserDragging.value && !isUserInteracting.value) {
      return;
    }
    isUserDragging.value = false;
    isUserInteracting.value = false;
    scheduleMarkerAnimationResume();
    camera.schedulePersistGlobeView(true);
    nextTick(() => {
      updatePopupPosition();
    });
  },
});

camera.setAutoRotate(props.autoRotate);

const markers = useGlobeMarkers({
  markerLayerRef: markerLayer,
  markerData,
  hoveredMarkerKey,
  selectedMarker,
  onSelectMarker: selectMarker,
  onHoverMarker: setHoveredMarker,
  onClearHoverMarker: clearHoveredMarker,
});

const effects = useGlobeActivityEffects({
  props,
  isMobile,
  particleCanvasRef: particleCanvas,
  getChart: () => chart,
  getContainerRect,
  getProjectionFrame: createCurrentProjectionFrame,
  setOptionPreservingView,
});

const contextRecovery = useGlobeContextRecovery({
  isMobile,
  isReady,
  isUserInteracting,
  getChart: () => chart,
  onRecover: (reason) => {
    try {
      camera.syncCameraState();
      camera.flushPersistGlobeView();
      teardownChartInstance();
      return initChart({
        silent: isReady.value && reason !== 'manual',
        preserveLiveView: isReady.value,
        forceRegenerateTexture: isReady.value,
        setErrorOnFail: false,
      });
    } catch (error) {
      console.error('Globe context-loss recovery failed:', error);
      isGlobeVisible.value = false;
      return false;
    }
  },
  onRetriesExhausted: () => {
    initError.value = true;
    isGlobeVisible.value = false;
  },
});

function handleManualRetry() {
  contextRecovery.retryNow();
}

function stopLocalTimeTicker() {
  if (localTimeTimer) {
    window.clearTimeout(localTimeTimer);
    localTimeTimer = null;
  }
}

function scheduleNextLocalTimeTick() {
  stopLocalTimeTicker();
  if (typeof window === 'undefined' || document.hidden) {
    return;
  }
  if (!hoveredMarker.value && !selectedMarker.value) {
    return;
  }

  const now = Date.now();
  currentLocationTime.value = now;
  // Local time displays HH:MM — align next tick to the start of the next minute.
  const msUntilNextMinute = 60000 - (now % 60000) + 50;
  localTimeTimer = window.setTimeout(() => {
    localTimeTimer = null;
    scheduleNextLocalTimeTick();
  }, msUntilNextMinute);
}

function setHoveredMarker(key) {
  hoveredMarkerKey.value = key;
}

function clearHoveredMarker(key) {
  if (!key || hoveredMarkerKey.value === key) {
    hoveredMarkerKey.value = null;
  }
}

function clearInteractionSettleTimer() {
  if (interactionSettleTimer) {
    window.clearTimeout(interactionSettleTimer);
    interactionSettleTimer = null;
  }
}

function setMarkerAnimationSuspended(suspended) {
  isMarkerAnimationSuspended.value = suspended;
  effects.setActivityEffectsPaused(suspended);
}

function applyAutoRotateState() {
  const control = getOrbitControl();
  if (!control) {
    return;
  }

  const shouldPause = Boolean(
    hoveredMarkerKey.value
      || isPopupHovered.value
      || isMarkerAnimationSuspended.value
      || isUserInteracting.value
      || selectedMarker.value
      || focusBubbleMarker.value,
  );

  const nextAutoRotate = props.autoRotate && !shouldPause;
  if (camera.getAutoRotate() !== nextAutoRotate || control.autoRotate !== nextAutoRotate) {
    camera.setAutoRotate(nextAutoRotate);
    control.autoRotate = nextAutoRotate;
  }
}

function getViewDistanceOptions() {
  const fitDistance = GLOBE_RADIUS * fitAltitude;
  return {
    distance: camera.getDistance(),
    minDistance: isMobile.value ? MOBILE_MIN_VIEW_DISTANCE : GLOBE_RADIUS * 0.5,
    maxDistance: Math.max(360, fitDistance * 1.5),
  };
}

function setOptionPreservingView(option) {
  if (!chart) {
    return;
  }

  const liveView = camera.syncCameraState();
  const nextOption = { ...option };
  if (liveView) {
    nextOption.globe = {
      ...(option.globe || {}),
      viewControl: {
        ...(option.globe?.viewControl || {}),
        targetCoord: [liveView.lng, liveView.lat],
        distance: option.globe?.viewControl?.distance ?? liveView.distance,
        autoRotate: camera.getAutoRotate(),
        autoRotateSpeed: props.rotateSpeed * AUTO_ROTATE_SPEED_MULTIPLIER,
        autoRotateDirection: 'ccw',
        animation: false,
      },
    };
  }

  chart.setOption(nextOption);

  orbitControl = null;
  attachMarkerUpdateListener();
  applyAutoRotateState();
}

function getGlobeOption({ forceRegenerateTexture = false } = {}) {
  const isLight = props.theme === 'light';
  const compact = isCompactGlobeViewport();
  const baseTexture = getCachedGlobeOceanMap(props.theme, {
    isMobile: compact,
    forceRegenerate: forceRegenerateTexture,
  });

  return {
    backgroundColor: isLight ? 'transparent' : '#020a16',
    globe: {
      show: true,
      baseTexture,
      globeRadius: GLOBE_RADIUS,
      globeOuterRadius: GLOBE_OUTER_RADIUS,
      shading: 'color',
      environment: getSceneEnvironment(props.theme),
      atmosphere: getAtmosphereOption(props.theme),
      postEffect: {
        enable: false,
      },
      temporalSuperSampling: {
        enable: false,
      },
      viewControl: {
        autoRotate: camera.getAutoRotate(),
        autoRotateSpeed: props.rotateSpeed * AUTO_ROTATE_SPEED_MULTIPLIER,
        autoRotateDirection: 'ccw',
        autoRotateAfterStill: 3,
        rotateSensitivity: 1.5,
        zoomSensitivity: 0.5,
        panSensitivity: 0,
        damping: 0.5,
        targetCoord: camera.getTargetCoord(),
        ...getViewDistanceOptions(),
        animation: false,
      },
    },
    series: [
      ...getCoastlineSeriesOptions(),
      createAltitudeAnchorSeries(),
      ...effects.getActivitySeriesOptions(),
    ],
  };
}

function sharpenGlobeTextures() {
  if (!chart) {
    return;
  }

  try {
    const globeModel = chart.getModel().getComponent('globe');
    const globeView = globeModel && chart.getViewOfComponentModel(globeModel);
    const earthMesh = globeView && globeView._earthMesh;
    const material = earthMesh && earthMesh.material;
    if (!material) {
      return;
    }

    const texture = material.get('diffuseMap');
    if (texture) {
      material.enableTexture('diffuseMap');
      const gl = getGlobeGLContext(chart);
      const anisoExt = gl?.getExtension?.('EXT_texture_filter_anisotropic')
        || gl?.getExtension?.('MOZ_EXT_texture_filter_anisotropic')
        || gl?.getExtension?.('WEBKIT_EXT_texture_filter_anisotropic');
      const maxAniso = anisoExt
        ? (gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 8)
        : 8;
      const targetAniso = Math.min(8, maxAniso);

      let changed = false;

      // Keep mipmaps enabled with trilinear + hardware-capped anisotropic
      // filtering: sharper coastlines at grazing angles with zero shimmer.
      if (texture.useMipmap !== true) {
        texture.useMipmap = true;
        changed = true;
      }
      if (texture.minFilter !== graphicGL.Texture.LINEAR_MIPMAP_LINEAR) {
        texture.minFilter = graphicGL.Texture.LINEAR_MIPMAP_LINEAR;
        changed = true;
      }
      if (texture.magFilter !== graphicGL.Texture.LINEAR) {
        texture.magFilter = graphicGL.Texture.LINEAR;
        changed = true;
      }
      if (!texture.anisotropic || texture.anisotropic !== targetAniso) {
        texture.anisotropic = targetAniso;
        changed = true;
      }

      if (changed) {
        texture.dirty();
      }
    }
  } catch {
    // Internal APIs may change; ignore if unavailable.
  }
}

function syncCoastlineDepth() {
  if (!chart) {
    return;
  }

  try {
    const seriesModels = chart.getModel().getSeriesByType('lines3D');
    seriesModels.forEach((seriesModel) => {
      const id = seriesModel?.get?.('id');
      if (isGlobeActivitySeriesId(id)) {
        return;
      }
      const view = seriesModel && chart.getViewOfSeriesModel(seriesModel);
      if (view && view.groupGL) {
        view.groupGL.scale.set(COASTLINE_SCALE, COASTLINE_SCALE, COASTLINE_SCALE);
      }
    });
  } catch {
    // Internal APIs may change; ignore if unavailable.
  }
}

function clearRevealTimers() {
  if (revealTimer) {
    window.clearTimeout(revealTimer);
    revealTimer = null;
  }
  if (readyFrameRafId) {
    cancelAnimationFrame(readyFrameRafId);
    readyFrameRafId = null;
  }
  if (initFallbackTimer) {
    window.clearTimeout(initFallbackTimer);
    initFallbackTimer = null;
  }
}

function scheduleInitFallbackTimer() {
  if (initFallbackTimer) {
    window.clearTimeout(initFallbackTimer);
  }
  initFallbackTimer = window.setTimeout(() => {
    initFallbackTimer = null;
    if (!chart || initError.value || document.hidden || !isActivated.value) {
      return;
    }
    if (!inspectGlobeGLHealth(chart, { requireTexture: false }).ok) {
      contextRecovery.scheduleReinit('init-health-check');
      return;
    }
    if (readyFrameRafId) {
      cancelAnimationFrame(readyFrameRafId);
      readyFrameRafId = null;
    }
    if (revealTimer) {
      window.clearTimeout(revealTimer);
      revealTimer = null;
    }
    isGlobeVisible.value = true;
    isReady.value = true;
  }, 2000);
}

function isGlobeTextureReady() {
  if (!chart) {
    return true;
  }

  try {
    const globeModel = chart.getModel().getComponent('globe');
    const globeView = globeModel && chart.getViewOfComponentModel(globeModel);
    const material = globeView && globeView._earthMesh && globeView._earthMesh.material;
    const texture = material && material.get('diffuseMap');
    return Boolean(texture && texture.isRenderable && texture.isRenderable());
  } catch {
    return false;
  }
}

function showGlobeWhenReady(bufferFrames) {
  if (readyFrameRafId) {
    cancelAnimationFrame(readyFrameRafId);
  }
  readyFrameRafId = null;
  if (!chart || document.hidden || !isActivated.value) {
    return;
  }

  if (!isGlobeTextureReady()) {
    readyFrameRafId = requestAnimationFrame(() => showGlobeWhenReady(READY_FRAME_BUFFER));
    return;
  }

  if (bufferFrames > 0) {
    readyFrameRafId = requestAnimationFrame(() => showGlobeWhenReady(bufferFrames - 1));
    return;
  }

  isGlobeVisible.value = true;
  if (revealTimer) {
    window.clearTimeout(revealTimer);
  }
  revealTimer = window.setTimeout(() => {
    revealTimer = null;
    isReady.value = true;
  }, GLOBE_REVEAL_DELAY);
}

function applyThemeToGlobe() {
  if (!chart) {
    return;
  }

  camera.syncCameraState();
  appliedTheme = props.theme;
  appliedCompactMode = isCompactGlobeViewport();

  chart.setOption(getGlobeOption(), { notMerge: true });
  effects.syncLastRaySignature();
  effects.applyRayFadeUniforms();
  showGlobeWhenReady(READY_FRAME_BUFFER);
  sharpenGlobeTextures();
  syncCoastlineDepth();

  orbitControl = null;
  applyAutoRotateState();
  attachMarkerUpdateListener();
  contextRecovery.attachContextLossListeners();
  effects.startRayFadeLoop();
  if (effects.isEffectsPaused()) {
    effects.setActivityEffectsPaused(true);
  }
  if (isBackgroundSuspended.value) {
    effects.pauseLoopsForBackground();
  }
}

function attachMarkerUpdateListener() {
  const control = getOrbitControl();
  if (!control) {
    return;
  }

  patchGlobeOrbitZoomControl(control, {
    isZoomBlocked: camera.isZoomBlocked,
    onZoom: () => {
      camera.schedulePersistGlobeView(true);
    },
  });

  if (markerUpdateHandler) {
    control.off('update', markerUpdateHandler);
  }

  markerUpdateHandler = () => {
    camera.syncCameraState();
    const frame = createCurrentProjectionFrame();
    if (frame) {
      markers.updateMarkerPositions(frame);
      effects.syncParticlesWithCamera(frame);
    }
    camera.schedulePersistGlobeView(false);
  };
  control.on('update', markerUpdateHandler);
}

function clearFocusBubble() {
  if (focusBubbleTimer) {
    window.clearTimeout(focusBubbleTimer);
    focusBubbleTimer = null;
  }

  focusBubbleMarker.value = null;
  focusBubbleServerName.value = '';
  focusBubbleState.visible = false;
  markers.syncMarkerElementState();
  applyAutoRotateState();
}

function positionFloatingBoxOverMarker(markerKey, wrapperEl, stateObj) {
  const element = markers.getMarkerElement(markerKey);
  if (!element || !wrapperEl || !rootRef.value) {
    return;
  }

  const rootRect = rootRef.value.getBoundingClientRect();
  const boxRect = wrapperEl.getBoundingClientRect();
  const markerRect = element.getBoundingClientRect();
  const markerX = markerRect.left + (markerRect.width / 2) - rootRect.left;
  const markerY = markerRect.top + (markerRect.height / 2) - rootRect.top;

  let left = markerX - (boxRect.width / 2);
  let top = markerY - boxRect.height - POPUP_OFFSET;
  let placement = 'top';

  if (top < POPUP_PADDING) {
    placement = 'bottom';
    top = markerY + POPUP_OFFSET;
  }

  const maxLeft = rootRect.width - boxRect.width - POPUP_PADDING;
  const maxTop = rootRect.height - boxRect.height - POPUP_PADDING;
  left = Math.max(POPUP_PADDING, Math.min(left, maxLeft));
  top = Math.max(POPUP_PADDING, Math.min(top, maxTop));

  stateObj.left = left;
  stateObj.top = top;
  stateObj.placement = placement;
  stateObj.visible = true;
}

function updateFocusBubblePosition() {
  if (!focusBubbleMarker.value || isMobile.value) {
    focusBubbleState.visible = false;
    return;
  }
  positionFloatingBoxOverMarker(
    focusBubbleMarker.value.key,
    focusBubbleWrapper.value,
    focusBubbleState,
  );
}

function clearSelection(shouldEmit = true) {
  clearFocusBubble();
  selectedMarker.value = null;
  isPopupHovered.value = false;
  popupState.visible = false;
  popupState.placement = 'top';
  applyAutoRotateState();

  if (shouldEmit) {
    emit('marker-click', null);
  }
}

function updatePopupPosition() {
  if (!selectedMarker.value) {
    popupState.visible = false;
    return;
  }

  if (isMobile.value) {
    popupState.visible = true;
    popupState.placement = 'top';
    return;
  }

  if (!popupWrapper.value || !rootRef.value) {
    return;
  }

  const rootRect = rootRef.value.getBoundingClientRect();
  const popupRect = popupWrapper.value.getBoundingClientRect();

  const left = (rootRect.width - popupRect.width) / 2;
  const top = (rootRect.height - popupRect.height) / 2;

  const maxLeft = rootRect.width - popupRect.width - POPUP_PADDING;
  const maxTop = rootRect.height - popupRect.height - POPUP_PADDING;
  popupState.left = Math.max(POPUP_PADDING, Math.min(left, maxLeft));
  popupState.top = Math.max(POPUP_PADDING, Math.min(top, maxTop));
  popupState.placement = 'top';
  popupState.visible = true;
}

function updateTooltipPosition() {
  if (!hoveredMarker.value || isMobile.value) {
    tooltipState.visible = false;
    return;
  }
  positionFloatingBoxOverMarker(
    hoveredMarker.value.key,
    tooltipWrapper.value,
    tooltipState,
  );
}

function suspendMarkerAnimations() {
  clearInteractionSettleTimer();
  setMarkerAnimationSuspended(true);
}

function scheduleMarkerAnimationResume() {
  clearInteractionSettleTimer();
  interactionSettleTimer = window.setTimeout(() => {
    interactionSettleTimer = null;

    if (isUserInteracting.value) {
      return;
    }

    setMarkerAnimationSuspended(false);
    nextTick(() => {
      updatePopupPosition();
    });
  }, INTERACTION_SETTLE_DELAY);
}

function selectMarker(marker) {
  ignoreNextGlobeClick = true;
  selectedMarker.value = marker;
  isPopupHovered.value = false;
  emit('marker-click', marker);
  markers.syncMarkerElementState();
  applyAutoRotateState();

  if (ignoreClickTimer) {
    window.clearTimeout(ignoreClickTimer);
  }
  ignoreClickTimer = window.setTimeout(() => {
    ignoreNextGlobeClick = false;
    ignoreClickTimer = null;
  }, 80);

  nextTick(() => {
    updatePopupPosition();
    window.requestAnimationFrame(() => {
      if (selectedMarker.value && !popupState.visible) {
        updatePopupPosition();
      }
    });
  });
}

function getDefaultTargetCoord() {
  const first = props.locations?.find(
    (loc) => Number.isFinite(loc?.lat) && Number.isFinite(loc?.lng),
  );
  if (first) {
    return [first.lng, first.lat];
  }
  return [INITIAL_POINT_OF_VIEW.lng, INITIAL_POINT_OF_VIEW.lat];
}

function focusLocation(location) {
  if (!chart || !location) {
    return false;
  }

  camera.animateView({
    targetCoord: [location.lng, location.lat],
    distance: camera.getDistance(),
  }).then((completed) => {
    if (completed) {
      camera.schedulePersistGlobeView(true);
      camera.flushPersistGlobeView();
    }
  });

  return true;
}

function focusLocationWithHighlight(location, serverName) {
  return new Promise((resolve) => {
    if (!chart || !location) {
      resolve(false);
      return;
    }

    clearFocusBubble();

    camera.animateView({
      targetCoord: [location.lng, location.lat],
      distance: camera.getDistance(),
    }).then((completed) => {
      if (!completed) {
        resolve(false);
        return;
      }

      camera.schedulePersistGlobeView(true);
      camera.flushPersistGlobeView();

      if (isMobile.value) {
        resolve(true);
        return;
      }

      const marker = markerData.value.find((m) => m.key === location.key);
      if (!marker) {
        resolve(false);
        return;
      }

      focusBubbleTimer = window.setTimeout(() => {
        focusBubbleMarker.value = marker;
        focusBubbleServerName.value = serverName || marker.label;

        markers.syncMarkerElementState();
        applyAutoRotateState();

        let positionAttempts = 0;
        const maxPositionAttempts = 40;

        const tryUpdatePosition = () => {
          positionAttempts += 1;
          markers.syncMarkerElementState();
          updateFocusBubblePosition();
          if (focusBubbleState.visible) {
            resolve(true);
          } else if (positionAttempts >= maxPositionAttempts) {
            resolve(false);
          } else {
            focusBubbleTimer = window.setTimeout(tryUpdatePosition, 80);
          }
        };

        nextTick(() => {
          window.requestAnimationFrame(tryUpdatePosition);
        });
      }, 180);
    });
  });
}

function resetView() {
  if (!chart) {
    return;
  }

  const defaultCoord = getDefaultTargetCoord();
  camera.resetPersistedView();

  camera.animateView({
    targetCoord: defaultCoord,
    distance: GLOBE_RADIUS * fitAltitude,
    duration: 1100,
  });
}

function handleContainerClick() {
  if (ignoreNextGlobeClick) {
    ignoreNextGlobeClick = false;
    return;
  }

  clearSelection();
}

function handleContainerWheel(event) {
  // 拖动期间及松手后短冷却窗内屏蔽滚轮/触控板惯性滚动（含旧版 mousewheel），避免误触缩放。
  if (camera.isZoomBlocked()) {
    camera.resetOrbitZoomVelocity();
    event.preventDefault();
    event.stopPropagation();
  }
}

function handlePopupEnter() {
  isPopupHovered.value = true;
}

function handlePopupLeave() {
  isPopupHovered.value = false;
}

function handlePopupSelectServer(server) {
  emit('select-server', server);
}

function updateViewportMode() {
  isMobile.value = window.innerWidth <= MOBILE_BREAKPOINT;
}

function handleResize() {
  if (document.hidden || !isActivated.value || isBackgroundSuspended.value) {
    return;
  }

  updateViewportMode();

  if (!chart || !chartContainer.value) {
    return;
  }

  const { clientWidth: width, clientHeight: height } = chartContainer.value;
  if (width <= 0 || height <= 0) {
    return;
  }

  fitAltitude = computeFitAltitude(width, height);
  camera.syncCameraState();

  const fitDistance = GLOBE_RADIUS * fitAltitude;
  const minDistance = isMobile.value ? MOBILE_MIN_VIEW_DISTANCE : GLOBE_RADIUS * 0.5;
  const maxDistance = Math.max(360, fitDistance * 1.5);
  camera.setDistance(Math.max(Math.min(camera.getDistance(), maxDistance), minDistance));

  cachedContainerRect = chartContainer.value.getBoundingClientRect();
  chart.resize();

  const compactChanged = appliedCompactMode !== isCompactGlobeViewport();
  if (compactChanged) {
    applyThemeToGlobe();
  } else {
    setOptionPreservingView({
      globe: {
        atmosphere: getAtmosphereOption(props.theme),
        viewControl: {
          ...getViewDistanceOptions(),
        },
      },
    });
    effects.applyRayFadeUniforms();
  }

  const frame = createCurrentProjectionFrame();
  if (frame) {
    markers.updateMarkerPositions(frame);
    effects.paintConnectionParticles(frame);
  }
  effects.scheduleActivitySeriesUpdate(false);

  nextTick(() => {
    updatePopupPosition();
    updateTooltipPosition();
    updateFocusBubblePosition();
  });
}

function scheduleHandleResize() {
  if (pendingResizeRaf) {
    cancelAnimationFrame(pendingResizeRaf);
  }
  pendingResizeRaf = requestAnimationFrame(() => {
    pendingResizeRaf = null;
    handleResize();
  });
}

function suspendGlobeForBackground() {
  contextRecovery.noteHidden();
  if (isBackgroundSuspended.value) {
    return;
  }

  stopLocalTimeTicker();
  clearRevealTimers();
  clearInteractionSettleTimer();
  camera.syncCameraState();
  camera.flushPersistGlobeView();
  camera.cancelViewAnimation();
  camera.unbindWindowPointerRelease();
  isUserDragging.value = false;
  isUserInteracting.value = false;
  // Suspension ends any in-flight drag/settle; otherwise the cleared settle
  // timer would leave marker particles and auto-rotation paused after resume.
  isMarkerAnimationSuspended.value = false;
  effects.setActivityEffectsPaused(true);
  effects.pauseLoopsForBackground();

  const zr = chart?.getZr?.();
  zr?.animation?.pause?.();
  zr?.animation?.stop?.();
  isBackgroundSuspended.value = true;
}

function resumeGlobeFromBackground(trigger, { forceRebuild = false } = {}) {
  if (document.hidden || !isActivated.value || !chartContainer.value) {
    return;
  }

  const wasSuspended = isBackgroundSuspended.value;
  isBackgroundSuspended.value = false;
  const hiddenDuration = contextRecovery.consumeHiddenDuration();
  const health = inspectGlobeGLHealth(chart, { requireTexture: isReady.value });
  const hasPendingRebuild = contextRecovery.hasPendingRebuild();
  const shouldForceMobileRebuild = contextRecovery.shouldForceMobileBackgroundRebuild(hiddenDuration);
  const now = performance.now();

  let rebuildReason = health.reason || 'resume-health-check';
  if (forceRebuild) {
    rebuildReason = 'pageshow-persisted';
  } else if (hasPendingRebuild) {
    rebuildReason = 'pending-rebuild';
  } else if (shouldForceMobileRebuild) {
    rebuildReason = 'mobile-background-timeout';
  } else if (!chart) {
    rebuildReason = 'missing-chart';
  } else if (initError.value) {
    rebuildReason = 'init-error';
  }
  const shouldRebuild = Boolean(
    forceRebuild
    || hasPendingRebuild
    || shouldForceMobileRebuild
    || !chart
    || initError.value
    || !health.ok,
  );

  if (shouldRebuild) {
    if (
      !forceRebuild
      && !wasSuspended
      && chart
      && inspectGlobeGLHealth(chart, { requireTexture: false }).ok
      && now - lastForegroundRecoveryAt < FOREGROUND_RECOVERY_DEDUPE_MS
    ) {
      return;
    }
    lastForegroundRecoveryAt = now;
    contextRecovery.triggerRecoveryNow(rebuildReason);
    return;
  }

  try {
    const zr = chart.getZr?.();
    zr?.animation?.resume?.();
    zr?.wakeUp?.();

    cachedContainerRect = chartContainer.value.getBoundingClientRect();
    chart.resize();

    if (appliedTheme !== props.theme || appliedCompactMode !== isCompactGlobeViewport()) {
      refreshThemePalette();
      applyThemeToGlobe();
    } else {
      attachMarkerUpdateListener();
      applyAutoRotateState();
    }

    // CanvasPainter.resize() is a no-op for unchanged dimensions; explicitly
    // repaint WebGL after waking a context that rendered its last frame hours ago.
    chart.getZr?.()?.refreshImmediately?.();
    effects.setActivityEffectsPaused(isMarkerAnimationSuspended.value);

    const frame = createCurrentProjectionFrame();
    hasPendingDataSync.value = false;
    reconcileActiveMarkers(markerData.value);
    markers.syncMarkers(frame);
    effects.rebuildConnectionParticles(false);
    effects.scheduleActivitySeriesUpdate(false);
    nextTick(() => {
      updatePopupPosition();
      updateFocusBubblePosition();
    });

    if (!isReady.value || !isGlobeVisible.value) {
      showGlobeWhenReady(READY_FRAME_BUFFER);
      scheduleInitFallbackTimer();
    }
    effects.applyRayFadeUniforms();
    effects.resumeLoopsIfNeeded();
    scheduleNextLocalTimeTick();
    contextRecovery.scheduleHealthCheck();
    contextRecovery.schedulePostResumeChecks();
  } catch {
    contextRecovery.triggerRecoveryNow(`resume-error:${trigger}`);
  }
}

function handleVisibilityChange() {
  if (document.hidden) {
    suspendGlobeForBackground();
    return;
  }
  resumeGlobeFromBackground('visibilitychange');
}

function handlePageShow(event) {
  if (event?.persisted) {
    resumeGlobeFromBackground('pageshow', { forceRebuild: true });
    return;
  }
  if (
    !document.hidden
    && isActivated.value
    && !isBackgroundSuspended.value
    && !contextRecovery.hasPendingRebuild()
    && !initError.value
    && (isGlobeVisible.value || readyFrameRafId !== null)
    && inspectGlobeGLHealth(chart, { requireTexture: isReady.value }).ok
  ) {
    return;
  }
  resumeGlobeFromBackground('pageshow');
}

function handlePageHide() {
  suspendGlobeForBackground();
}

function handleDocumentFreeze() {
  suspendGlobeForBackground();
}

function handleDocumentResume() {
  resumeGlobeFromBackground('resume');
}

function handleWindowFocus() {
  if (document.hidden || !isActivated.value) {
    return;
  }
  if (
    !isBackgroundSuspended.value
    && !contextRecovery.hasPendingRebuild()
    && !initError.value
    && (isGlobeVisible.value || readyFrameRafId !== null)
    && inspectGlobeGLHealth(chart, { requireTexture: isReady.value }).ok
  ) {
    return;
  }
  resumeGlobeFromBackground('focus');
}

function attachLifecycleListeners() {
  if (lifecycleListeners) {
    return;
  }
  lifecycleListeners = {
    visibilityChange: handleVisibilityChange,
    pageShow: handlePageShow,
    pageHide: handlePageHide,
    freeze: handleDocumentFreeze,
    resume: handleDocumentResume,
    focus: handleWindowFocus,
  };
  document.addEventListener('visibilitychange', lifecycleListeners.visibilityChange);
  document.addEventListener('freeze', lifecycleListeners.freeze);
  document.addEventListener('resume', lifecycleListeners.resume);
  window.addEventListener('pageshow', lifecycleListeners.pageShow);
  window.addEventListener('pagehide', lifecycleListeners.pageHide);
  window.addEventListener('focus', lifecycleListeners.focus);
}

function detachLifecycleListeners() {
  if (!lifecycleListeners) {
    return;
  }
  document.removeEventListener('visibilitychange', lifecycleListeners.visibilityChange);
  document.removeEventListener('freeze', lifecycleListeners.freeze);
  document.removeEventListener('resume', lifecycleListeners.resume);
  window.removeEventListener('pageshow', lifecycleListeners.pageShow);
  window.removeEventListener('pagehide', lifecycleListeners.pageHide);
  window.removeEventListener('focus', lifecycleListeners.focus);
  lifecycleListeners = null;
}

function teardownChartInstance({ releaseParticleCanvas = false } = {}) {
  contextRecovery.detachContextLossListeners();
  contextRecovery.stopHealthCheck();
  contextRecovery.stopPostResumeChecks();
  clearRevealTimers();
  clearInteractionSettleTimer();
  camera.cancelViewAnimation();
  camera.unbindWindowPointerRelease();
  effects.resetEffectsState({ releaseCanvas: releaseParticleCanvas });

  if (ignoreClickTimer) {
    window.clearTimeout(ignoreClickTimer);
    ignoreClickTimer = null;
  }
  ignoreNextGlobeClick = false;
  isUserDragging.value = false;
  isUserInteracting.value = false;
  isMarkerAnimationSuspended.value = false;

  if (markerUpdateHandler && orbitControl) {
    orbitControl.off('update', markerUpdateHandler);
    markerUpdateHandler = null;
  }

  markers.detachListeners();

  if (chartContainer.value) {
    chartContainer.value.removeEventListener('click', handleContainerClick);
    chartContainer.value.removeEventListener('pointerdown', camera.handleContainerPointerDown, true);
    chartContainer.value.removeEventListener('wheel', handleContainerWheel, { passive: false, capture: true });
    chartContainer.value.removeEventListener('mousewheel', handleContainerWheel, { passive: false, capture: true });
  }

  markers.clearMarkers();
  disposeGlobeGLResources(chart);
  chart = null;
  orbitControl = null;
  cachedContainerRect = null;
  isGlobeVisible.value = false;
}

function initChart({
  silent = false,
  preserveLiveView = false,
  forceRegenerateTexture = false,
  setErrorOnFail = false,
} = {}) {
  if (!chartContainer.value) {
    return false;
  }

  if (!silent) {
    isReady.value = false;
  }
  initError.value = false;
  isGlobeVisible.value = false;

  try {
    refreshThemePalette();
    const { clientWidth: width, clientHeight: height } = chartContainer.value;
    fitAltitude = computeFitAltitude(width, height);
    const fitDistance = GLOBE_RADIUS * fitAltitude;
    const minDistance = isMobile.value ? MOBILE_MIN_VIEW_DISTANCE : GLOBE_RADIUS * 0.5;
    const maxDistance = Math.max(360, fitDistance * 1.5);
    camera.restoreOrInitCamera(
      getDefaultTargetCoord(),
      fitDistance,
      minDistance,
      maxDistance,
      { preserveLiveView },
    );

    appliedTheme = props.theme;
    appliedCompactMode = isCompactGlobeViewport();

    chart = initECharts(chartContainer.value, null, {
      renderer: 'canvas',
      devicePixelRatio: getGlobeRendererPixelRatio(isMobile.value),
    });

    chart.setOption(getGlobeOption({ forceRegenerateTexture }), { notMerge: true });
    const initialHealth = inspectGlobeGLHealth(chart, { requireTexture: false });
    if (!initialHealth.ok) {
      throw new Error(`Globe WebGL initialization failed: ${initialHealth.reason}`);
    }

    effects.syncLastRaySignature();
    effects.applyRayFadeUniforms();
    sharpenGlobeTextures();
    syncCoastlineDepth();

    chart.on('finished', syncCoastlineDepth);
    getOrbitControl();

    chartContainer.value.addEventListener('click', handleContainerClick);
    chartContainer.value.addEventListener('pointerdown', camera.handleContainerPointerDown, true);
    chartContainer.value.addEventListener('wheel', handleContainerWheel, { passive: false, capture: true });
    chartContainer.value.addEventListener('mousewheel', handleContainerWheel, { passive: false, capture: true });

    markers.attachListeners();
    reconcileActiveMarkers(markerData.value);
    markers.syncMarkers(createCurrentProjectionFrame());

    const control = getOrbitControl();
    if (control) {
      control.autoRotate = camera.getAutoRotate();
      control.autoRotateSpeed = props.rotateSpeed * AUTO_ROTATE_SPEED_MULTIPLIER;
    }

    attachMarkerUpdateListener();
    contextRecovery.attachContextLossListeners();
    effects.rebuildConnectionParticles(true);
    effects.setActivityEffectsPaused(isMarkerAnimationSuspended.value);
    effects.startRayFadeLoop();
    applyAutoRotateState();
    showGlobeWhenReady(READY_FRAME_BUFFER);

    scheduleInitFallbackTimer();

    return true;
  } catch (error) {
    console.error('Globe initialization failed:', error);
    if (setErrorOnFail) {
      initError.value = true;
    }
    teardownChartInstance();
    return false;
  }
}

function reconcileActiveMarkers(nextMarkers) {
  if (selectedMarker.value) {
    const nextSelected = nextMarkers.find((marker) => marker.key === selectedMarker.value.key);
    if (nextSelected) {
      selectedMarker.value = nextSelected;
    } else {
      clearSelection();
    }
  }

  if (focusBubbleMarker.value) {
    const nextFocused = nextMarkers.find((marker) => marker.key === focusBubbleMarker.value.key);
    if (nextFocused) {
      focusBubbleMarker.value = nextFocused;
    } else {
      clearFocusBubble();
    }
  }
}

watch(markerData, (nextMarkers) => {
  if (document.hidden || isBackgroundSuspended.value || !isActivated.value) {
    hasPendingDataSync.value = true;
    return;
  }
  if (!chart) {
    return;
  }

  reconcileActiveMarkers(nextMarkers);
  markers.syncMarkers(createCurrentProjectionFrame());
  effects.scheduleActivitySeriesUpdate(false);
  nextTick(() => {
    updatePopupPosition();
    updateFocusBubblePosition();
  });
});

watch(() => config.aobobo.globeActivityEffects, () => {
  if (!chart || document.hidden || isBackgroundSuspended.value || !isActivated.value) {
    hasPendingDataSync.value = true;
    return;
  }
  effects.scheduleActivitySeriesUpdate(true);
});

watch(() => config.aobobo.globeConnParticleDirection, () => {
  if (!chart || document.hidden || isBackgroundSuspended.value || !isActivated.value) {
    hasPendingDataSync.value = true;
    return;
  }
  effects.rebuildConnectionParticles(true);
});

watch(() => props.showConnParticles, () => {
  if (!chart || document.hidden || isBackgroundSuspended.value || !isActivated.value) {
    hasPendingDataSync.value = true;
    return;
  }
  effects.rebuildConnectionParticles(true);
});

watch(() => props.showNetRays, () => {
  if (document.hidden || isBackgroundSuspended.value || !isActivated.value) {
    hasPendingDataSync.value = true;
    return;
  }
  effects.handleNetRaysToggle();
});

watch(() => props.autoRotate, () => {
  applyAutoRotateState();
});

watch(() => props.rotateSpeed, (value) => {
  const control = getOrbitControl();
  if (control) {
    control.autoRotateSpeed = value * AUTO_ROTATE_SPEED_MULTIPLIER;
  }
});

watch(() => props.theme, () => {
  refreshThemePalette();
  if (document.hidden || isBackgroundSuspended.value || !isActivated.value) {
    hasPendingDataSync.value = true;
    return;
  }
  applyThemeToGlobe();
  markers.syncMarkers(createCurrentProjectionFrame());
  effects.rebuildConnectionParticles(true);
  nextTick(() => {
    updatePopupPosition();
  });
});

watch(
  [
    hoveredMarkerKey,
    isPopupHovered,
    isMarkerAnimationSuspended,
    isUserInteracting,
    selectedMarker,
    focusBubbleMarker,
    isMobile,
  ],
  () => {
    if (document.hidden || isBackgroundSuspended.value || !isActivated.value) {
      return;
    }
    markers.syncMarkerElementState();
    applyAutoRotateState();
    nextTick(() => {
      updatePopupPosition();
      updateTooltipPosition();
      updateFocusBubblePosition();
    });
  },
);

watch([hoveredMarker, selectedMarker], ([hovered, selected]) => {
  if (hovered || selected) {
    scheduleNextLocalTimeTick();
  } else {
    stopLocalTimeTicker();
  }
});

watch(hoveredMarker, () => {
  tooltipState.visible = false;
  nextTick(() => {
    updateTooltipPosition();
  });
});

function ready() {
  return new Promise((resolve) => {
    if (isReady.value && !initError.value && chart) {
      resolve();
      return;
    }
    const unwatch = watch([isReady, initError], ([value, failed]) => {
      if (value && !failed && chart) {
        unwatch();
        resolve();
      }
    });
  });
}

defineExpose({
  focusLocation,
  focusLocationWithHighlight,
  clearFocusBubble,
  resetView,
  clearSelection,
  ready,
});

onMounted(() => {
  updateViewportMode();
  contextRecovery.setGuardsActive(true);
  attachLifecycleListeners();
  if (document.hidden) {
    suspendGlobeForBackground();
  } else {
    const ok = initChart({
      silent: false,
      preserveLiveView: false,
      forceRegenerateTexture: false,
      setErrorOnFail: false,
    });
    if (ok) {
      contextRecovery.scheduleHealthCheck();
    } else {
      contextRecovery.reportInitFailure('initial-init');
    }
  }
  window.addEventListener('resize', scheduleHandleResize);

  if (typeof ResizeObserver !== 'undefined' && chartContainer.value) {
    resizeObserver = new ResizeObserver(() => scheduleHandleResize());
    resizeObserver.observe(chartContainer.value);
  }
});

onActivated(() => {
  isActivated.value = true;
  updateViewportMode();
  contextRecovery.setGuardsActive(true);

  nextTick(() => {
    resumeGlobeFromBackground('activated');
  });
});

onDeactivated(() => {
  clearInteractionSettleTimer();
  clearFocusBubble();
  isActivated.value = false;
  suspendGlobeForBackground();
  contextRecovery.setGuardsActive(false);
});

onUnmounted(() => {
  isActivated.value = false;
  camera.flushPersistGlobeView();
  camera.cleanupCamera();

  contextRecovery.teardown();
  window.removeEventListener('resize', scheduleHandleResize);
  stopLocalTimeTicker();
  detachLifecycleListeners();

  if (pendingResizeRaf) {
    cancelAnimationFrame(pendingResizeRaf);
    pendingResizeRaf = null;
  }

  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }

  teardownChartInstance({ releaseParticleCanvas: true });
  clearFocusBubble();
});
</script>

<style lang="scss" scoped>
.globe-earth {
  width: 100%;
  height: 100%;
  position: relative;
}

.globe-container {
  width: 100%;
  height: 100%;
  position: relative;
  z-index: 1;
  touch-action: none;

  :deep(canvas) {
    display: block;
    outline: none;
    touch-action: none;
  }
}

.globe-stage-fallback {
  position: absolute;
  inset: 0;
  z-index: 0;
  background: var(--globe-stage-bg);
  pointer-events: none;
}

.globe-particle-layer {
  position: absolute;
  inset: 0;
  z-index: 2;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.marker-layer {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  overflow: hidden;
}

.popup-layer {
  position: absolute;
  z-index: 5;
  transition:
    opacity 0.24s ease,
    transform 0.24s ease;

  &.hidden {
    opacity: 0;
    pointer-events: none;
    transform: translateY(6px) scale(0.985);
  }

  &.mobile {
    inset: auto 16px 16px 16px;
    z-index: 22;
  }
}

.globe-loading {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  background-color: var(--bg-primary);
  color: var(--text-secondary);
  font-size: 14px;
  text-shadow: 0 0 24px rgba(15, 23, 42, 0.08);

  .empty-icon {
    width: 32px;
    height: 32px;
    color: var(--empty-icon-color-soft);
  }

  .spin {
    animation: spin 1s linear infinite;
  }

  &.is-error {
    // Keep the terminal error card and retry button above mobile popups.
    z-index: 23;
  }

  .globe-retry-btn {
    padding: 8px 16px;
    border: 1px solid var(--button-subtle-border);
    border-radius: 8px;
    background: var(--button-subtle-bg);
    color: var(--accent-primary);
    font: inherit;
    font-size: 13px;
    line-height: 1.4;
    cursor: pointer;
    transition:
      border-color 0.18s ease,
      background-color 0.18s ease,
      color 0.18s ease;

    &:hover {
      border-color: var(--accent-primary);
    }

    &:focus-visible {
      outline: 2px solid var(--accent-primary);
      outline-offset: 2px;
    }
  }
}

.globe-loading-fade-leave-active {
  transition: opacity 0.25s ease;
}

.globe-loading-fade-leave-to {
  opacity: 0;
}

.globe-popup-fade-enter-active,
.globe-popup-fade-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}

.globe-popup-fade-enter-from,
.globe-popup-fade-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

.marker-tooltip {
  position: absolute;
  z-index: 4;
  pointer-events: none;
  padding: 10px 14px;
  border-radius: 16px;
  background: var(--globe-popup-bg);
  border: 1px solid var(--globe-popup-border);
  box-shadow: var(--globe-popup-shadow);
  backdrop-filter: blur(16px) saturate(145%);
  color: var(--text-primary);
  max-width: 260px;
  opacity: 0;
  transform: translateY(6px);
  transition:
    opacity 0.18s ease,
    transform 0.18s ease;

  &.is-visible {
    opacity: 1;
    transform: translateY(0);
  }

  .tooltip-title {
    font-size: 13px;
    font-weight: 700;
    line-height: 1.3;
    margin-bottom: 2px;
  }

  .tooltip-meta {
    font-size: 12px;
    color: var(--text-secondary);
  }

  .tooltip-time {
    margin-top: 4px;
    font-size: 11px;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--accent-primary);
  }
}

.marker-focus-bubble {
  .tooltip-title {
    margin-bottom: 0;
  }
}

// Outer marker handles instant 3D→2D translate3d positioning with no transform
// transition so markers stay locked to the rotating globe surface.
// Interactive scale lives on the inner `.marker-hit` so inline `translate3d`
// never overrides hover/selected zoom.
:deep(.globe-marker) {
  position: absolute;
  top: 0;
  left: 0;
  width: var(--marker-hit-size);
  height: var(--marker-hit-size);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  cursor: pointer;
  outline: none;
  pointer-events: auto;
  touch-action: none;
  will-change: transform;
  transition: opacity 0.12s ease;

  &.is-hidden {
    opacity: 0;
    pointer-events: none;
    transition: none;
  }

  &.is-hovered .marker-hit {
    transform: scale(1.18);
  }

  &.is-selected .marker-hit {
    transform: scale(1.26);
  }

  &:focus-visible .marker-hit {
    transform: scale(1.18);
  }
}

:deep(.marker-hit) {
  position: relative;
  width: var(--marker-hit-size);
  height: var(--marker-hit-size);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1);
}

:deep(.marker-dots) {
  width: var(--marker-visual-size);
  height: var(--marker-visual-size);
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

:deep(.marker-dot) {
  position: absolute;
  width: var(--marker-dot-size);
  height: var(--marker-dot-size);
  border-radius: 999px;
  background: var(--marker-core-color);
  box-shadow: 0 0 6px color-mix(in srgb, var(--marker-core-color) 55%, transparent);
  transition: box-shadow 0.16s ease;
}

:deep(.marker-dot--single) {
  position: static;
}

:deep(.marker-cluster--large) {
  width: var(--marker-visual-size);
  height: var(--marker-visual-size);
  border-radius: 999px;
  background: var(--marker-core-color);
  box-shadow:
    0 0 0 3px var(--marker-shell-color),
    0 0 12px color-mix(in srgb, var(--marker-core-color) 55%, transparent);
  transition: box-shadow 0.16s ease;
}

:deep(.marker-pulse) {
  position: absolute;
  width: calc(var(--marker-visual-size) + 8px);
  height: calc(var(--marker-visual-size) + 8px);
  border-radius: 999px;
  border: 2px solid var(--marker-core-color);
  opacity: 0.45;
  animation: marker-pulse 2.4s ease-out infinite;
}

:deep(.globe-marker.is-offline .marker-cluster--large) {
  opacity: 0.58;
}

:deep(.marker-dot.is-offline) {
  background: var(--marker-offline-color);
  opacity: 0.65;
  box-shadow: none;
}

.globe-earth.theme-dark {
  :deep(.marker-dot) {
    box-shadow: 0 0 7px color-mix(in srgb, var(--marker-core-color) 42%, transparent);
  }

  :deep(.globe-marker.is-hovered .marker-dot),
  :deep(.globe-marker.is-selected .marker-dot) {
    box-shadow: 0 0 11px color-mix(in srgb, var(--marker-core-color) 75%, transparent);
  }

  :deep(.marker-cluster--large) {
    box-shadow:
      0 0 0 1px rgba(255, 250, 224, 0.24),
      0 0 0 5px color-mix(in srgb, var(--marker-core-color) 12%, transparent),
      0 0 18px 2px color-mix(in srgb, var(--marker-core-color) 58%, transparent);
  }

  :deep(.marker-pulse) {
    border-width: 1.5px;
    border-color: var(--marker-core-color);
    opacity: 0.3;
    box-shadow: none;
  }
}

.globe-earth.is-interacting {
  :deep(.globe-marker) {
    transition: none;
  }

  :deep(.marker-hit),
  :deep(.marker-dots),
  :deep(.marker-dot),
  :deep(.marker-cluster--large) {
    transition: none;
  }

  :deep(.marker-pulse) {
    animation-play-state: paused;
    opacity: 0;
  }
}

.globe-earth.theme-light {
  :deep(.marker-dot) {
    box-shadow:
      0 0 0 1px rgba(255, 255, 255, 0.7),
      0 0 7px color-mix(in srgb, var(--marker-core-color) 36%, transparent);
  }

  :deep(.globe-marker.is-hovered .marker-dot),
  :deep(.globe-marker.is-selected .marker-dot) {
    box-shadow:
      0 0 0 1.5px rgba(255, 255, 255, 0.9),
      0 0 12px color-mix(in srgb, var(--marker-core-color) 65%, transparent);
  }

  :deep(.marker-cluster--large) {
    box-shadow:
      0 0 0 1px rgba(255, 255, 255, 0.76),
      0 0 0 7px color-mix(in srgb, var(--marker-core-color) 14%, transparent),
      0 0 16px 4px color-mix(in srgb, var(--marker-core-color) 24%, transparent);
  }

  :deep(.marker-pulse) {
    border-width: 1.5px;
    border-color: var(--marker-core-color);
    opacity: 0.24;
    box-shadow: none;
  }
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@keyframes marker-pulse {
  0% {
    transform: scale(0.86);
    opacity: 0.42;
  }
  55% {
    opacity: 0.12;
  }
  100% {
    transform: scale(1.68);
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  :deep(.marker-pulse) {
    animation: none;
    opacity: 0;
  }

  :deep(.marker-hit),
  .marker-tooltip,
  .popup-layer {
    transition: none;
  }
}

@media screen and (max-width: 768px) {
  .popup-layer.mobile {
    inset: auto 12px 12px 12px;
  }
}
</style>
