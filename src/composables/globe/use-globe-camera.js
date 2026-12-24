import {
  loadGlobeView,
  persistGlobeView,
  clearGlobeView,
} from '@/utils/globe-view';

const PERSIST_DEBOUNCE_MS = 800;
const FOCUS_ANIMATION_DURATION = 920;
const DRAG_ZOOM_COOLDOWN_MS = 260;

export function normalizeLng(delta) {
  return ((delta + 540) % 360) - 180;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Manages globe camera state (plain non-reactive fields for zero 60fps Vue
 * proxy overhead), cancellable fly-to animations, view persistence (including
 * wheel zoom), and window-level pointer release tracking so dragging outside
 * the globe container can never leave interaction state stuck.
 */
export function useGlobeCamera({
  globeRadius,
  initialPov,
  getOrbitControl,
  onAnimationFrame,
  onDragStart,
  onDragEnd,
}) {
  const currentTargetCoord = [initialPov.lng, initialPov.lat];
  let currentDistance = globeRadius * initialPov.altitude;
  let currentAutoRotate = true;

  let persistOnNextSettle = false;
  let persistFlushTimer = null;

  let activeAnimRafId = null;
  let activeAnimResolve = null;

  let windowReleaseBound = false;
  let isPointerDragging = false;
  let lastDragEndAt = 0;

  function resetOrbitZoomVelocity() {
    const control = getOrbitControl();
    if (control) {
      control._zoomSpeed = 0;
    }
  }

  function isZoomBlocked() {
    if (isPointerDragging) {
      return true;
    }
    return lastDragEndAt > 0 && (performance.now() - lastDragEndAt) < DRAG_ZOOM_COOLDOWN_MS;
  }

  function syncCameraState() {
    const control = getOrbitControl();
    if (!control) {
      return null;
    }
    const lat = control.getAlpha();
    const lng = normalizeLng(control.getBeta() - 90);
    const distance = control.getDistance() - globeRadius;
    currentTargetCoord[0] = lng;
    currentTargetCoord[1] = lat;
    currentDistance = distance;
    return { lat, lng, distance };
  }

  function clearPersistFlushTimer() {
    if (persistFlushTimer) {
      window.clearTimeout(persistFlushTimer);
      persistFlushTimer = null;
    }
  }

  function schedulePersistGlobeView(markDirty = false) {
    if (markDirty) {
      persistOnNextSettle = true;
    }
    if (!persistOnNextSettle) {
      return;
    }
    clearPersistFlushTimer();
    persistFlushTimer = window.setTimeout(() => {
      persistFlushTimer = null;
      const view = syncCameraState();
      if (view) {
        persistGlobeView(view);
      }
      persistOnNextSettle = false;
    }, PERSIST_DEBOUNCE_MS);
  }

  function flushPersistGlobeView() {
    clearPersistFlushTimer();
    if (!persistOnNextSettle) {
      return;
    }
    const view = syncCameraState();
    if (view) {
      persistGlobeView(view);
    }
    persistOnNextSettle = false;
  }

  function restoreOrInitCamera(
    defaultCoord,
    fitDistance,
    minDistance = 0,
    maxDistance = Infinity,
    options = {},
  ) {
    const { preserveLiveView = false } = options;
    const [liveLng, liveLat] = currentTargetCoord;
    const hasValidLiveView = Number.isFinite(liveLng)
      && liveLng >= -180 && liveLng <= 180
      && Number.isFinite(liveLat)
      && liveLat >= -90 && liveLat <= 90
      && Number.isFinite(currentDistance) && currentDistance > 0;

    if (preserveLiveView && hasValidLiveView) {
      currentDistance = Math.max(minDistance, Math.min(maxDistance, currentDistance));
    } else {
      const saved = loadGlobeView();
      if (saved) {
        currentTargetCoord[0] = saved.lng;
        currentTargetCoord[1] = saved.lat;
        currentDistance = Math.max(minDistance, Math.min(maxDistance, saved.distance));
      } else {
        const [defaultLng, defaultLat] = defaultCoord;
        currentTargetCoord[0] = defaultLng;
        currentTargetCoord[1] = defaultLat;
        currentDistance = Math.max(minDistance, Math.min(maxDistance, fitDistance));
      }
    }
    persistOnNextSettle = false;
    clearPersistFlushTimer();
  }

  function cancelViewAnimation() {
    if (activeAnimRafId !== null) {
      cancelAnimationFrame(activeAnimRafId);
      activeAnimRafId = null;
    }
    if (activeAnimResolve) {
      const resolve = activeAnimResolve;
      activeAnimResolve = null;
      resolve(false);
    }
  }

  function animateView({ targetCoord, distance, duration = FOCUS_ANIMATION_DURATION }) {
    cancelViewAnimation();

    return new Promise((resolve) => {
      const control = getOrbitControl();
      if (!control) {
        resolve(false);
        return;
      }

      syncCameraState();
      const [startLng, startLat] = currentTargetCoord;
      const startDistance = currentDistance;

      const lngDelta = normalizeLng(targetCoord[0] - startLng);
      const latDelta = targetCoord[1] - startLat;
      const distanceDelta = distance - startDistance;

      const effectiveDuration = prefersReducedMotion() ? 0 : duration;

      const applyProgress = (eased) => {
        const nextLng = normalizeLng(startLng + lngDelta * eased);
        const nextLat = startLat + latDelta * eased;
        const nextDistance = startDistance + distanceDelta * eased;

        currentTargetCoord[0] = nextLng;
        currentTargetCoord[1] = nextLat;
        currentDistance = nextDistance;

        control.setAlpha(nextLat);
        control.setBeta(nextLng + 90);
        control.setDistance(globeRadius + nextDistance);
        control._needsUpdate = true;

        onAnimationFrame?.();
      };

      if (effectiveDuration <= 0) {
        applyProgress(1);
        resolve(true);
        return;
      }

      const startTime = performance.now();
      activeAnimResolve = resolve;

      const step = (now) => {
        activeAnimRafId = null;
        const elapsed = now - startTime;
        const progress = Math.min(elapsed / effectiveDuration, 1);
        const eased = 1 - (1 - progress) ** 3;

        applyProgress(eased);

        if (progress < 1) {
          activeAnimRafId = requestAnimationFrame(step);
        } else {
          activeAnimResolve = null;
          resolve(true);
        }
      };

      activeAnimRafId = requestAnimationFrame(step);
    });
  }

  function resetPersistedView() {
    clearPersistFlushTimer();
    clearGlobeView();
    persistOnNextSettle = false;
  }

  function handleWindowPointerRelease() {
    unbindWindowPointerRelease();
    isPointerDragging = false;
    lastDragEndAt = performance.now();
    resetOrbitZoomVelocity();
    onDragEnd?.();
  }

  function bindWindowPointerRelease() {
    if (windowReleaseBound || typeof window === 'undefined') {
      return;
    }
    window.addEventListener('pointerup', handleWindowPointerRelease, true);
    window.addEventListener('pointercancel', handleWindowPointerRelease, true);
    window.addEventListener('blur', handleWindowPointerRelease);
    windowReleaseBound = true;
  }

  function unbindWindowPointerRelease() {
    isPointerDragging = false;
    if (!windowReleaseBound || typeof window === 'undefined') {
      windowReleaseBound = false;
      return;
    }
    window.removeEventListener('pointerup', handleWindowPointerRelease, true);
    window.removeEventListener('pointercancel', handleWindowPointerRelease, true);
    window.removeEventListener('blur', handleWindowPointerRelease);
    windowReleaseBound = false;
  }

  function handleContainerPointerDown() {
    // Manual drag immediately yields control to the user and cancels any
    // residual wheel/trackpad zoom momentum before OrbitControl begins orbiting.
    cancelViewAnimation();
    resetOrbitZoomVelocity();
    isPointerDragging = true;
    bindWindowPointerRelease();
    onDragStart?.();
  }

  function cleanupCamera() {
    cancelViewAnimation();
    isPointerDragging = false;
    unbindWindowPointerRelease();
    clearPersistFlushTimer();
  }

  return {
    getTargetCoord: () => [currentTargetCoord[0], currentTargetCoord[1]],
    getDistance: () => currentDistance,
    setDistance: (distance) => {
      currentDistance = distance;
    },
    getAutoRotate: () => currentAutoRotate,
    setAutoRotate: (value) => {
      currentAutoRotate = Boolean(value);
    },
    isZoomBlocked,
    resetOrbitZoomVelocity,
    syncCameraState,
    schedulePersistGlobeView,
    flushPersistGlobeView,
    clearPersistFlushTimer,
    restoreOrInitCamera,
    animateView,
    cancelViewAnimation,
    resetPersistedView,
    handleContainerPointerDown,
    unbindWindowPointerRelease,
    cleanupCamera,
  };
}

export default useGlobeCamera;
