import { getGlobeGLCanvas, inspectGlobeGLHealth } from '@/utils/globe-gl';

const CONTEXT_LOSS_CHECK_INTERVAL_MOBILE = 2500;
const CONTEXT_LOSS_CHECK_INTERVAL_DESKTOP = 6000;
const REINIT_MIN_INTERVAL = 800;
const MOBILE_BACKGROUND_REBUILD_MS = 60000;
const POST_RESUME_CHECK_DELAYS = [300, 1500];
const RETRY_BACKOFF_DELAYS = [500, 1500, 3500];

/**
 * Watches the real echarts-gl WebGL canvas and owns the complete recovery
 * lifecycle: context events, foreground-only rebuilds, post-resume texture
 * validation and bounded exponential retries. Every timer is cleared when the
 * globe is hidden, deactivated or unmounted.
 */
export function useGlobeContextRecovery({
  isMobile,
  isReady,
  isUserInteracting,
  getChart,
  onRecover,
  onRetriesExhausted = () => {},
}) {
  let glCanvas = null;
  let contextLostHandler = null;
  let contextRestoredHandler = null;
  let healthCheckTimer = null;
  let reinitTimer = null;
  let retryTimer = null;
  let lastReinitAt = 0;
  let retryCount = 0;
  let retriesExhausted = false;
  let pendingRebuildReason = null;
  let hiddenAt = null;
  let guardsActive = false;
  let reinitPending = false;
  let recoveryInProgress = false;
  const postResumeTimers = new Set();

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

  function clearPostResumeTimers() {
    postResumeTimers.forEach((timer) => window.clearTimeout(timer));
    postResumeTimers.clear();
  }

  function clearReinitTimer() {
    if (reinitTimer) {
      window.clearTimeout(reinitTimer);
      reinitTimer = null;
    }
    reinitPending = false;
  }

  function clearRetryTimer() {
    if (retryTimer) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function deferRebuild(reason) {
    pendingRebuildReason = reason || pendingRebuildReason || 'manual';
  }

  function stopHealthCheck() {
    if (healthCheckTimer) {
      window.clearInterval(healthCheckTimer);
      healthCheckTimer = null;
    }
  }

  function schedulePostResumeChecks() {
    clearPostResumeTimers();
    if (!guardsActive || document.hidden || typeof window === 'undefined') {
      return;
    }

    POST_RESUME_CHECK_DELAYS.forEach((delay) => {
      const timer = window.setTimeout(() => {
        postResumeTimers.delete(timer);
        if (!guardsActive || document.hidden || isUserInteracting.value) {
          return;
        }
        checkHealthAndRecover('post-resume', { requireTexture: isReady.value });
      }, delay);
      postResumeTimers.add(timer);
    });
  }

  function handleRecoveryFailure(reason) {
    deferRebuild(reason);
    if (!guardsActive || document.hidden) {
      return;
    }

    if (retryCount < RETRY_BACKOFF_DELAYS.length) {
      const delay = RETRY_BACKOFF_DELAYS[retryCount];
      retryCount += 1;
      clearRetryTimer();
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        triggerRecoveryNow(pendingRebuildReason || reason);
      }, delay);
      return;
    }

    retriesExhausted = true;
    stopHealthCheck();
    onRetriesExhausted(reason);
  }

  function reportInitFailure(reason) {
    if (document.hidden || !guardsActive) {
      deferRebuild(reason);
      return;
    }
    handleRecoveryFailure(reason);
  }

  function triggerRecoveryNow(reason) {
    if (retriesExhausted) {
      return;
    }
    // Focus/resume/health signals must not consume an in-flight backoff. The
    // retry callback clears this handle before invoking recovery, and explicit
    // user retry or a fresh context event may preempt it.
    if (retryTimer !== null) {
      return;
    }
    if (document.hidden || !guardsActive) {
      deferRebuild(reason);
      return;
    }
    if (recoveryInProgress) {
      deferRebuild(reason);
      return;
    }

    stopHealthCheck();
    clearPostResumeTimers();
    clearReinitTimer();
    clearRetryTimer();
    recoveryInProgress = true;
    lastReinitAt = performance.now();

    const effectiveReason = pendingRebuildReason || reason;
    pendingRebuildReason = null;
    let recovered = false;
    try {
      recovered = onRecover(effectiveReason) === true;
    } catch {
      recovered = false;
    }
    recoveryInProgress = false;

    if (recovered) {
      if (!guardsActive || document.hidden) {
        return;
      }
      retryCount = 0;
      retriesExhausted = false;
      lastReinitAt = performance.now();
      if (pendingRebuildReason) {
        scheduleReinit(pendingRebuildReason);
        return;
      }
      scheduleHealthCheck();
      schedulePostResumeChecks();
      return;
    }

    handleRecoveryFailure(pendingRebuildReason || effectiveReason);
  }

  function scheduleReinit(reason) {
    if (retriesExhausted) {
      deferRebuild(reason);
      return;
    }
    if (document.hidden || !guardsActive) {
      deferRebuild(reason);
      return;
    }
    if (reinitPending || recoveryInProgress) {
      deferRebuild(reason);
      return;
    }

    stopHealthCheck();
    clearPostResumeTimers();
    reinitPending = true;
    const wait = Math.max(0, REINIT_MIN_INTERVAL - (performance.now() - lastReinitAt));
    reinitTimer = window.setTimeout(() => {
      reinitTimer = null;
      reinitPending = false;
      triggerRecoveryNow(pendingRebuildReason || reason);
    }, wait);
  }

  function retryNow() {
    clearReinitTimer();
    clearRetryTimer();
    retryCount = 0;
    retriesExhausted = false;
    pendingRebuildReason = null;
    triggerRecoveryNow('manual');
  }

  function attachContextLossListeners() {
    detachContextLossListeners();
    const canvas = getGlobeGLCanvas(getChart());
    if (!canvas) {
      return;
    }

    glCanvas = canvas;
    contextLostHandler = (event) => {
      event.preventDefault();
      // A restored context can still hold invalid claygl GPU handles, so both
      // events must rebuild; never short-circuit on isContextLost() === false.
      retriesExhausted = false;
      retryCount = 0;
      clearRetryTimer();
      scheduleReinit('context-lost');
    };
    contextRestoredHandler = () => {
      retriesExhausted = false;
      retryCount = 0;
      clearRetryTimer();
      scheduleReinit('context-restored');
    };
    canvas.addEventListener('webglcontextlost', contextLostHandler);
    canvas.addEventListener('webglcontextrestored', contextRestoredHandler);
  }

  function runHealthCheck() {
    if (!guardsActive || document.hidden || !isReady.value || isUserInteracting.value) {
      return;
    }
    checkHealthAndRecover('health-check', { requireTexture: isReady.value });
  }

  function scheduleHealthCheck() {
    stopHealthCheck();
    if (!guardsActive || document.hidden || typeof window === 'undefined') {
      return;
    }

    const interval = isMobile.value
      ? CONTEXT_LOSS_CHECK_INTERVAL_MOBILE
      : CONTEXT_LOSS_CHECK_INTERVAL_DESKTOP;
    healthCheckTimer = window.setInterval(runHealthCheck, interval);
  }

  function noteHidden() {
    if (hiddenAt === null) {
      hiddenAt = Date.now();
    }
    stopHealthCheck();
    clearPostResumeTimers();
    clearReinitTimer();
    clearRetryTimer();
  }

  function consumeHiddenDuration() {
    const duration = hiddenAt === null ? 0 : Date.now() - hiddenAt;
    hiddenAt = null;
    return duration;
  }

  function shouldForceMobileBackgroundRebuild(hiddenDurationMs) {
    return Boolean(isMobile.value && hiddenDurationMs >= MOBILE_BACKGROUND_REBUILD_MS);
  }

  function setGuardsActive(active) {
    guardsActive = Boolean(active);
    if (!guardsActive) {
      stopHealthCheck();
      clearPostResumeTimers();
      clearReinitTimer();
      clearRetryTimer();
    }
  }

  function checkHealthAndRecover(reason, { requireTexture = isReady.value } = {}) {
    const health = inspectGlobeGLHealth(getChart(), { requireTexture });
    if (!health.ok || pendingRebuildReason) {
      triggerRecoveryNow(pendingRebuildReason || reason);
      return true;
    }
    return false;
  }

  function hasPendingRebuild() {
    return Boolean(pendingRebuildReason);
  }

  function teardown() {
    guardsActive = false;
    stopHealthCheck();
    clearPostResumeTimers();
    clearReinitTimer();
    clearRetryTimer();
    detachContextLossListeners();
    pendingRebuildReason = null;
    hiddenAt = null;
    retryCount = 0;
    retriesExhausted = false;
    recoveryInProgress = false;
  }

  return {
    attachContextLossListeners,
    detachContextLossListeners,
    noteHidden,
    consumeHiddenDuration,
    shouldForceMobileBackgroundRebuild,
    schedulePostResumeChecks,
    triggerRecoveryNow,
    reportInitFailure,
    scheduleReinit,
    retryNow,
    checkHealthAndRecover,
    hasPendingRebuild,
    setGuardsActive,
    scheduleHealthCheck,
    stopHealthCheck,
    stopPostResumeChecks: clearPostResumeTimers,
    teardown,
  };
}

export default useGlobeContextRecovery;
