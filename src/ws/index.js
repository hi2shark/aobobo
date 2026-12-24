import config from '@/config';
import MessageSubscribe from '@/utils/subscribe';
import v1TransformV0 from '@/utils/transform-v1-2-v0';
import stzTransformV0 from '@/utils/transform-stz-2-v0';
import WSService, { WS_CONNECTION_STATUS } from './service';

function getWsApiPath() {
  let url = config?.aobobo?.wsPath;
  if (config?.aobobo?.nezhaVersion === 'v1') {
    url = config?.aobobo?.v1WsPath;
  } else if (config?.aobobo?.nezhaVersion === 'santaizi') {
    url = config?.aobobo?.stzWsPath;
  }
  const a = document.createElement('a');
  a.href = url;
  return a.href.replace(/^http/, 'ws');
}

const msg = new MessageSubscribe();
let wsService;
let wsGeneration = 0;
let reconnectAttempt = 0;
let reconnectTimer = null;
let connectTimer = null;
let pendingReconnect = false;
let lifecycleListenersRegistered = false;
let wasDocumentHidden = false;

const RECONNECT_DELAYS = [1000, 2000, 4000, 8000, 15000, 30000];
const CONNECT_TIMEOUT_MS = 20000;

function clearReconnectTimer() {
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function clearConnectTimer() {
  if (connectTimer !== null) {
    window.clearTimeout(connectTimer);
    connectTimer = null;
  }
}

function armConnectTimeout(service) {
  clearConnectTimer();
  if (
    typeof window === 'undefined'
    || document.hidden
    || service.connected !== WS_CONNECTION_STATUS.CONNECTING
    || service.isOpen
  ) {
    return;
  }
  connectTimer = window.setTimeout(() => {
    connectTimer = null;
    if (
      service !== wsService
      || service.isOpen
      || service.connected !== WS_CONNECTION_STATUS.CONNECTING
    ) {
      return;
    }
    if (document.hidden) {
      pendingReconnect = true;
      return;
    }
    // A socket can remain CONNECTING forever after a network-path failure.
    // Mark it pending so the normal resume path force-replaces this attempt.
    pendingReconnect = true;
    reconnectNow();
  }, CONNECT_TIMEOUT_MS);
}

function createWsService(generation) {
  return new WSService({
    wsUrl: getWsApiPath(),
    onConnect: () => {
      if (generation !== wsGeneration) {
        return;
      }
      reconnectAttempt = 0;
      pendingReconnect = false;
      clearConnectTimer();
      clearReconnectTimer();
      msg.emit('connect');
    },
    onClose: (event, { manual } = {}) => {
      if (generation !== wsGeneration) {
        return;
      }
      clearConnectTimer();
      clearReconnectTimer();
      if (manual) {
        pendingReconnect = false;
      } else if (document.hidden) {
        pendingReconnect = true;
      } else {
        pendingReconnect = false;
        scheduleReconnect();
      }
      msg.emit('close', event);
    },
    onError: (error) => {
      if (generation === wsGeneration) {
        msg.emit('error', error);
        clearConnectTimer();
        if (!wsService?.ws && !wsService?.manualClose) {
          scheduleReconnect();
        }
      }
    },
    onMessage: (data) => {
      if (generation !== wsGeneration) {
        return;
      }
      if (data?.now) {
        if (config.aobobo.nezhaVersion === 'v1') {
          msg.emit('servers', {
            now: data.now,
            servers: data?.servers?.map?.((server) => v1TransformV0(server)) || [],
          });
        } else if (config.aobobo.nezhaVersion === 'santaizi') {
          msg.emit('servers', {
            now: data.now,
            servers: data?.servers?.map?.((server) => stzTransformV0(server)) || [],
          });
        } else {
          msg.emit('servers', data);
        }
      } else {
        msg.emit('message', data);
      }
    },
  });
}

function ensureWsService() {
  const url = getWsApiPath();
  if (!wsService || wsService.$wsUrl !== url) {
    wsGeneration += 1;
    if (wsService) {
      pendingReconnect = false;
      clearConnectTimer();
      clearReconnectTimer();
      wsService.close();
      WSService.instance = null;
    }
    wsService = createWsService(wsGeneration);
  }
  return wsService;
}

function reconnectNow() {
  clearReconnectTimer();
  const service = ensureWsService();
  if (
    service.connected === WS_CONNECTION_STATUS.CONNECTING
    && !service.manualClose
    && !pendingReconnect
  ) {
    return;
  }
  pendingReconnect = false;
  if (service.connected > WS_CONNECTION_STATUS.DISCONNECTED && !service.manualClose) {
    service.close();
  }
  service.active();
  armConnectTimeout(service);
}

function scheduleReconnect() {
  if (document.hidden) {
    pendingReconnect = true;
    return;
  }
  if (reconnectTimer !== null) {
    return;
  }
  const baseDelay = RECONNECT_DELAYS[Math.min(reconnectAttempt, RECONNECT_DELAYS.length - 1)];
  reconnectAttempt += 1;
  const delay = Math.round(baseDelay * (0.9 + Math.random() * 0.2));
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    if (document.hidden) {
      pendingReconnect = true;
      return;
    }
    const service = ensureWsService();
    if (service.isOpen || service.connected === WS_CONNECTION_STATUS.CONNECTING) {
      return;
    }
    reconnectNow();
  }, delay);
}

function handleResume(returnedFromBackground) {
  const service = ensureWsService();
  const shouldReconnect = pendingReconnect
    || (!service.isOpen && service.connected !== WS_CONNECTION_STATUS.CONNECTING)
    || (returnedFromBackground && service.isStale(20000));
  if (shouldReconnect) {
    reconnectNow();
  }
}

function handleVisibilityChange() {
  if (document.hidden) {
    wasDocumentHidden = true;
    clearConnectTimer();
    if (wsService && !wsService.isOpen) {
      pendingReconnect = true;
      clearReconnectTimer();
    }
    return;
  }
  const returnedFromBackground = wasDocumentHidden;
  wasDocumentHidden = false;
  handleResume(returnedFromBackground);
}

function handlePageShow() {
  if (document.hidden) {
    wasDocumentHidden = true;
    return;
  }
  wasDocumentHidden = false;
  handleResume(true);
}

function handleOnline() {
  if (document.hidden) {
    if (wsService && !wsService.isOpen) {
      pendingReconnect = true;
    }
    return;
  }
  // A restored network path can leave an apparently OPEN socket half-open.
  handleResume(true);
}

function ensureLifecycleListeners() {
  if (lifecycleListenersRegistered || typeof document === 'undefined' || typeof window === 'undefined') {
    return;
  }
  wasDocumentHidden = document.hidden;
  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('pageshow', handlePageShow);
  window.addEventListener('online', handleOnline);
  lifecycleListenersRegistered = true;
}

export function restart() {
  ensureLifecycleListeners();
  reconnectAttempt = 0;
  pendingReconnect = false;
  clearConnectTimer();
  clearReconnectTimer();
  const service = ensureWsService();
  if (service.connected !== WS_CONNECTION_STATUS.DISCONNECTED) {
    service.close();
  }
  service.active();
  armConnectTimeout(service);
}

export { msg };

export default function wsInit(actived) {
  ensureLifecycleListeners();
  const service = ensureWsService();
  if (service.isOpen) {
    if (actived) actived();
    return;
  }
  msg.once('connect', () => {
    if (actived) actived();
  });
  if (service.connected === WS_CONNECTION_STATUS.CONNECTING) return;
  if (service.connected === WS_CONNECTION_STATUS.CONNECTED) {
    service.close();
  }
  service.active();
  armConnectTimeout(service);
}
