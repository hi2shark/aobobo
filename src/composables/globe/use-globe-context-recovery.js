import {
  getGlobeGLCanvas,
  isGlobeGLContextLost,
} from '@/utils/globe-gl';

const CONTEXT_LOSS_CHECK_INTERVAL_MOBILE = 2500;
const CONTEXT_LOSS_CHECK_INTERVAL_DESKTOP = 6000;
const REINIT_MIN_INTERVAL = 1500;

/**
 * Watches the echarts-gl offscreen WebGL canvas for context loss (common on
 * mobile after backgrounding / memory pressure) and schedules a debounced,
 * non-reentrant chart recreation. Properly clears all timers on deactivation
 * and unmount.
 */
export function useGlobeContextRecovery({
  isMobile,
  isReady,
  isUserInteracting,
  getChart,
  onRecover,
}) {
  let glCanvas = null;
  let contextLostHandler = null;
  let contextRestoredHandler = null;
  let healthCheckTimer = null;
  let reinitTimer = null;
  let lastReinitAt = 0;
  let reinitPending = false;
  let guardsActive = false;

  function detachContextLossListeners() {
    if (glCanvas && contextLostHandler) {
      glCanvas.removeEventListener('webglcontextlost', contextLostHandler);
    }
    if (glCanvas && contextRestoredHandler) {
      glCanvas.removeEventListener('webglcontextrestored', contextRestoredHandler);
    }
    glCanvas = null;
    contextLostHandler = null;
    contextRestoredHandler = null;
  }

  function clearReinitTimer() {
    if (reinitTimer) {
      window.clearTimeout(reinitTimer);
      reinitTimer = null;
    }
    reinitPending = false;
  }

  function scheduleReinit(reason) {
    if (reinitPending) {
      return;
    }
    reinitPending = true;
    const now = performance.now();
    const wait = Math.max(0, REINIT_MIN_INTERVAL - (now - lastReinitAt));
    reinitTimer = window.setTimeout(() => {
      reinitTimer = null;
      reinitPending = false;
      if (!guardsActive) {
        return;
      }
      const chart = getChart();
      const lost = chart ? isGlobeGLContextLost(chart) : true;
      if (!lost && reason !== 'context-lost') {
        return;
      }
      lastReinitAt = performance.now();
      onRecover(reason);
    }, wait);
  }

  function attachContextLossListeners() {
    detachContextLossListeners();
    const chart = getChart();
    if (!chart) {
      return;
    }
    const canvas = getGlobeGLCanvas(chart);
    if (!canvas) {
      return;
    }
    glCanvas = canvas;
    contextLostHandler = (event) => {
      event.preventDefault();
      scheduleReinit('context-lost');
    };
    contextRestoredHandler = () => {
      scheduleReinit('context-restored');
    };
    canvas.addEventListener('webglcontextlost', contextLostHandler);
    canvas.addEventListener('webglcontextrestored', contextRestoredHandler);
  }

  function stopHealthCheck() {
    if (healthCheckTimer) {
      window.clearInterval(healthCheckTimer);
      healthCheckTimer = null;
    }
  }

  function runHealthCheck() {
    const chart = getChart();
    if (!guardsActive || !chart || !isReady.value) {
      return;
    }
    if (isUserInteracting.value || document.hidden) {
      return;
    }
    if (isGlobeGLContextLost(chart)) {
      scheduleReinit('health-check');
    }
  }

  function scheduleHealthCheck() {
    stopHealthCheck();
    if (typeof window === 'undefined') {
      return;
    }
    const interval = isMobile.value
      ? CONTEXT_LOSS_CHECK_INTERVAL_MOBILE
      : CONTEXT_LOSS_CHECK_INTERVAL_DESKTOP;
    healthCheckTimer = window.setInterval(runHealthCheck, interval);
  }

  function setGuardsActive(active) {
    guardsActive = Boolean(active);
    if (!guardsActive) {
      stopHealthCheck();
      clearReinitTimer();
    }
  }

  function checkAndRecoverIfLost(reason) {
    const chart = getChart();
    if (chart && isGlobeGLContextLost(chart)) {
      scheduleReinit(reason);
      return true;
    }
    return false;
  }

  function teardown() {
    guardsActive = false;
    stopHealthCheck();
    clearReinitTimer();
    detachContextLossListeners();
  }

  return {
    attachContextLossListeners,
    detachContextLossListeners,
    scheduleHealthCheck,
    stopHealthCheck,
    scheduleReinit,
    setGuardsActive,
    checkAndRecoverIfLost,
    teardown,
  };
}

export default useGlobeContextRecovery;
