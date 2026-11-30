import { projectLatLngWithFrame } from '@/utils/globe-projection';

const TAP_MOVE_THRESHOLD_PX = 8;

function buildMarkerVisualSignature(marker) {
  const base = [
    marker.isLarge ? 1 : 0,
    marker.hasOnline ? 1 : 0,
    marker.totalCount,
    marker.visualSize,
    marker.hitSize,
    marker.dotSize,
    marker.markerColor,
    marker.markerColorSoft,
    marker.markerOfflineColor,
    marker.label || '',
  ].join('|');

  if (marker.isLarge) {
    return base;
  }

  const statuses = marker.servers
    .map((server) => (server?.online === 1 ? '1' : '0'))
    .join('');
  return `${base}|${statuses}`;
}

function buildMarkerBadgeHTML(marker) {
  if (marker.isLarge) {
    return '<span class="marker-cluster marker-cluster--large" aria-hidden="true"></span>';
  }

  if (marker.totalCount > 6) {
    const centerServer = marker.servers[0];
    const centerIsOffline = !centerServer || centerServer.online !== 1;
    const centerOfflineClass = centerIsOffline ? ' is-offline' : '';
    const radius = (marker.visualSize - marker.dotSize) / 2 - 1;
    const surroundingCount = marker.totalCount - 1;
    const dots = Array.from({ length: surroundingCount }, (_, index) => {
      const server = marker.servers[index + 1];
      const isOffline = !server || server.online !== 1;
      const offlineClass = isOffline ? ' is-offline' : '';
      const angle = (Math.PI * 2 * index) / surroundingCount - (Math.PI / 2);
      const x = Math.round(Math.cos(angle) * radius * 100) / 100;
      const y = Math.round(Math.sin(angle) * radius * 100) / 100;
      return `<span class="marker-dot${offlineClass}" style="transform: translate(${x}px, ${y}px)"></span>`;
    }).join('');
    return `
      <span class="marker-dots" aria-hidden="true">
        <span class="marker-dot marker-dot--single${centerOfflineClass}"></span>
        ${dots}
      </span>
    `;
  }

  if (marker.totalCount > 1) {
    const radius = (marker.visualSize - marker.dotSize) / 2 - 1;
    const dots = Array.from({ length: marker.totalCount }, (_, index) => {
      const server = marker.servers[index];
      const isOffline = !server || server.online !== 1;
      const offlineClass = isOffline ? ' is-offline' : '';
      const angle = (Math.PI * 2 * index) / marker.totalCount - (Math.PI / 2);
      const x = Math.round(Math.cos(angle) * radius * 100) / 100;
      const y = Math.round(Math.sin(angle) * radius * 100) / 100;
      return `<span class="marker-dot${offlineClass}" style="transform: translate(${x}px, ${y}px)"></span>`;
    }).join('');
    return `<span class="marker-dots" aria-hidden="true">${dots}</span>`;
  }

  const server = marker.servers[0];
  const isOffline = !server || server.online !== 1;
  const offlineClass = isOffline ? ' is-offline' : '';
  return `<span class="marker-dot marker-dot--single${offlineClass}" aria-hidden="true"></span>`;
}

function applyMarkerVisuals(element, marker) {
  element.classList.toggle('is-online', marker.hasOnline);
  element.classList.toggle('is-offline', !marker.hasOnline);
  element.dataset.key = marker.key;
  element.setAttribute('aria-label', `${marker.label}，${marker.totalCount}台服务器`);

  element.innerHTML = `
    <span class="marker-hit">
      ${marker.hasOnline ? '<span class="marker-pulse"></span>' : ''}
      ${buildMarkerBadgeHTML(marker)}
    </span>
  `;

  element.style.setProperty('--marker-visual-size', `${marker.visualSize}px`);
  element.style.setProperty('--marker-hit-size', `${marker.hitSize}px`);
  element.style.setProperty('--marker-dot-size', `${marker.dotSize}px`);
  element.style.setProperty('--marker-core-color', marker.markerColor);
  element.style.setProperty('--marker-shell-color', marker.markerColorSoft);
  element.style.setProperty('--marker-shadow-color', marker.markerColorSoft);
  element.style.setProperty('--marker-offline-color', marker.markerOfflineColor);
}

/**
 * Manages globe HTML markers with keyed incremental DOM diffing, delegated
 * interaction listeners, and allocation-free per-frame screen projection.
 */
export function useGlobeMarkers({
  markerLayerRef,
  markerData,
  hoveredMarkerKey,
  selectedMarker,
  onSelectMarker,
  onHoverMarker,
  onClearHoverMarker,
}) {
  // Map<key, { element: HTMLButtonElement, marker: object, visualSig: string, hidden: boolean }>
  const entries = new Map();
  const projScratch = { x: 0, y: 0, visible: false };

  let listenersAttached = false;
  let tapHandled = false;
  let tapHandledTimer = null;
  let pendingTap = null;

  function resolveEntryFromTarget(target) {
    const markerElement = target?.closest?.('.globe-marker');
    if (!markerElement) {
      return null;
    }
    const { key } = markerElement.dataset;
    return entries.get(key) || null;
  }

  function handleLayerClick(event) {
    if (tapHandled) {
      return;
    }

    const entry = resolveEntryFromTarget(event.target);
    if (!entry) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    onSelectMarker(entry.marker);
  }

  function handleLayerPointerDown(event) {
    const entry = resolveEntryFromTarget(event.target);
    if (!entry) {
      pendingTap = null;
      return;
    }

    pendingTap = {
      x: event.clientX,
      y: event.clientY,
      key: entry.marker.key,
    };
  }

  function handleLayerPointerUp(event) {
    if (!pendingTap) {
      return;
    }

    const dx = event.clientX - pendingTap.x;
    const dy = event.clientY - pendingTap.y;
    const { key } = pendingTap;
    pendingTap = null;

    if (Math.hypot(dx, dy) > TAP_MOVE_THRESHOLD_PX) {
      return;
    }

    const entry = entries.get(key);
    if (!entry) {
      return;
    }

    tapHandled = true;
    if (tapHandledTimer) {
      window.clearTimeout(tapHandledTimer);
    }
    tapHandledTimer = window.setTimeout(() => {
      tapHandled = false;
      tapHandledTimer = null;
    }, 50);

    event.preventDefault();
    event.stopPropagation();
    onSelectMarker(entry.marker);
  }

  function handleLayerPointerOver(event) {
    const entry = resolveEntryFromTarget(event.target);
    if (!entry) {
      return;
    }
    const fromElement = event.relatedTarget?.closest?.('.globe-marker');
    if (fromElement === entry.element) {
      return;
    }
    onHoverMarker(entry.marker.key);
  }

  function handleLayerPointerOut(event) {
    const entry = resolveEntryFromTarget(event.target);
    if (!entry) {
      return;
    }
    const toElement = event.relatedTarget?.closest?.('.globe-marker');
    if (toElement === entry.element) {
      return;
    }
    onClearHoverMarker(entry.marker.key);
  }

  function handleLayerFocusIn(event) {
    const entry = resolveEntryFromTarget(event.target);
    if (entry) {
      onHoverMarker(entry.marker.key);
    }
  }

  function handleLayerFocusOut(event) {
    const entry = resolveEntryFromTarget(event.target);
    if (!entry) {
      return;
    }
    const toElement = event.relatedTarget?.closest?.('.globe-marker');
    if (toElement === entry.element) {
      return;
    }
    onClearHoverMarker(entry.marker.key);
  }

  function attachListeners() {
    const layer = markerLayerRef.value;
    if (!layer || listenersAttached) {
      return;
    }
    layer.addEventListener('click', handleLayerClick, true);
    layer.addEventListener('pointerdown', handleLayerPointerDown, true);
    layer.addEventListener('pointerup', handleLayerPointerUp, true);
    layer.addEventListener('pointerover', handleLayerPointerOver);
    layer.addEventListener('pointerout', handleLayerPointerOut);
    layer.addEventListener('focusin', handleLayerFocusIn);
    layer.addEventListener('focusout', handleLayerFocusOut);
    listenersAttached = true;
  }

  function detachListeners() {
    if (tapHandledTimer) {
      window.clearTimeout(tapHandledTimer);
      tapHandledTimer = null;
    }
    tapHandled = false;
    pendingTap = null;

    const layer = markerLayerRef.value;
    if (!layer || !listenersAttached) {
      listenersAttached = false;
      return;
    }
    layer.removeEventListener('click', handleLayerClick, true);
    layer.removeEventListener('pointerdown', handleLayerPointerDown, true);
    layer.removeEventListener('pointerup', handleLayerPointerUp, true);
    layer.removeEventListener('pointerover', handleLayerPointerOver);
    layer.removeEventListener('pointerout', handleLayerPointerOut);
    layer.removeEventListener('focusin', handleLayerFocusIn);
    layer.removeEventListener('focusout', handleLayerFocusOut);
    listenersAttached = false;
  }

  function syncMarkerElementState() {
    const hoveredKey = hoveredMarkerKey.value;
    const selectedKey = selectedMarker.value?.key || null;

    entries.forEach((entry, key) => {
      const isHovered = hoveredKey === key;
      const isSelected = selectedKey === key;
      entry.element.classList.toggle('is-hovered', isHovered);
      entry.element.classList.toggle('is-selected', isSelected);
      entry.element.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    });
  }

  function updateMarkerPositions(frame) {
    if (!frame || entries.size === 0) {
      return;
    }

    entries.forEach((entry) => {
      const { element, marker } = entry;
      const position = projectLatLngWithFrame(
        frame,
        marker.lng,
        marker.lat,
        marker.altitude,
        projScratch,
      );

      if (!position) {
        if (!entry.hidden) {
          element.classList.add('is-hidden');
          entry.hidden = true;
        }
        return;
      }

      const halfSize = marker.hitSize / 2;
      const x = position.x - halfSize;
      const y = position.y - halfSize;
      element.style.transform = `translate3d(${x}px, ${y}px, 0)`;

      const nextHidden = !position.visible;
      if (entry.hidden !== nextHidden) {
        element.classList.toggle('is-hidden', nextHidden);
        entry.hidden = nextHidden;
      }
    });
  }

  /**
   * Keyed incremental diff: reuses existing DOM buttons across WebSocket ticks
   * so `.marker-pulse` animations never reset and active hover/focus/tap states
   * remain intact. Only mutates DOM when visual attributes genuinely change.
   */
  function syncMarkers(frame = null) {
    const layer = markerLayerRef.value;
    if (!layer) {
      return;
    }

    const nextMarkers = markerData.value || [];
    const nextKeys = new Set();

    nextMarkers.forEach((marker) => {
      const { key } = marker;
      nextKeys.add(key);
      const visualSig = buildMarkerVisualSignature(marker);
      const existing = entries.get(key);

      if (existing) {
        existing.marker = marker;
        if (existing.visualSig !== visualSig) {
          existing.visualSig = visualSig;
          applyMarkerVisuals(existing.element, marker);
        }
        return;
      }

      const element = document.createElement('button');
      element.type = 'button';
      element.className = 'globe-marker is-hidden';
      applyMarkerVisuals(element, marker);
      layer.appendChild(element);

      entries.set(key, {
        element,
        marker,
        visualSig,
        hidden: true,
      });
    });

    entries.forEach((entry, key) => {
      if (!nextKeys.has(key)) {
        entry.element.remove();
        entries.delete(key);
      }
    });

    syncMarkerElementState();
    if (frame) {
      updateMarkerPositions(frame);
    }
  }

  function clearMarkers() {
    entries.forEach((entry) => {
      entry.element.remove();
    });
    entries.clear();
    if (markerLayerRef.value) {
      markerLayerRef.value.innerHTML = '';
    }
  }

  function getMarkerElement(key) {
    if (!key) {
      return null;
    }
    return entries.get(key)?.element || null;
  }

  return {
    attachListeners,
    detachListeners,
    syncMarkers,
    syncMarkerElementState,
    updateMarkerPositions,
    clearMarkers,
    getMarkerElement,
  };
}

export default useGlobeMarkers;
