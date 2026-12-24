export const WS_CONNECTION_STATUS = {
  DISCONNECTED: 0,
  CONNECTING: 1,
  CONNECTED: 2,
  CLOSED: -1,
};

class WSService {
  constructor(options) {
    const {
      wsUrl, onConnect, onClose, onError, onMessage, onMessageError,
    } = options || {};
    this.debug = options?.debug || false;

    if (!wsUrl.startsWith('ws')) {
      throw new Error('WebSocket URL must start with ws:// or wss://');
    }
    this.$wsUrl = wsUrl;
    this.$on = {
      close: onClose || (() => {}),
      error: onError || (() => {}),
      connect: onConnect || (() => {}),
      message: onMessage || (() => {}),
      messageError: onMessageError || (() => {}),
    };

    if (WSService.instance) {
      this.$on.error(new Error('WebSocket connection already exists'));
      return;
    }

    WSService.instance = this;
    this.connected = WS_CONNECTION_STATUS.DISCONNECTED;
    this.ws = undefined;
    this.wsListeners = null;
    this.manualClose = false;
    this.lastConnectedAt = 0;
    this.lastMessageAt = 0;
    this.evt = (event) => {
      this.lastMessageAt = Date.now();
      if (this.debug) console.log('Message from server ', event.data);
      try {
        const data = JSON.parse(event.data);
        this.$on.message(data, event);
      } catch (error) {
        console.error('socket message error', error);
        if (this.debug) console.log('message', event.data);
        this.$on.messageError(error, event);
      }
    };
  }

  get isConnected() {
    return this.connected === WS_CONNECTION_STATUS.CONNECTED;
  }

  get isOpen() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  isStale(maxIdleMs) {
    if (!this.isOpen) {
      return false;
    }
    return Date.now() - Math.max(this.lastConnectedAt, this.lastMessageAt) > maxIdleMs;
  }

  removeWsListeners() {
    if (!this.ws || !this.wsListeners) {
      return;
    }
    const { ws, wsListeners } = this;
    Object.entries(wsListeners).forEach(([type, listener]) => {
      ws.removeEventListener(type, listener);
    });
    this.wsListeners = null;
  }

  active() {
    if (!this.manualClose && this.connected > WS_CONNECTION_STATUS.DISCONNECTED) {
      console.warn('WebSocket connection already exists or is connecting');
      return;
    }
    this.removeWsListeners();
    this.manualClose = false;
    this.connected = WS_CONNECTION_STATUS.CONNECTING;
    WSService.instance = this;
    let ws;
    try {
      ws = new WebSocket(this.$wsUrl);
    } catch (error) {
      this.ws = undefined;
      this.wsListeners = null;
      this.connected = WS_CONNECTION_STATUS.CLOSED;
      if (WSService.instance === this) {
        WSService.instance = null;
      }
      this.$on.error(error);
      return;
    }
    this.ws = ws;
    this.wsListeners = {
      open: (event) => {
        if (this.ws !== ws) {
          return;
        }
        if (this.debug) console.log('socket connected', event);
        this.lastConnectedAt = Date.now();
        this.connected = WS_CONNECTION_STATUS.CONNECTED;
        this.$on.connect(event);
      },
      close: (event) => {
        if (this.ws !== ws) {
          return;
        }
        if (this.debug) console.log('socket closed', event);
        this.connected = WS_CONNECTION_STATUS.CLOSED;
        if (WSService.instance === this) {
          WSService.instance = null;
        }
        this.$on.close(event, { manual: this.manualClose });
      },
      message: (event) => {
        if (this.ws === ws) {
          this.evt(event);
        }
      },
      error: (event) => {
        if (this.ws !== ws) {
          return;
        }
        console.log('socket error', event);
        this.connected = WS_CONNECTION_STATUS.CLOSED;
        if (WSService.instance === this) {
          WSService.instance = null;
        }
        this.$on.error(event);
      },
    };
    Object.entries(this.wsListeners).forEach(([type, listener]) => {
      ws.addEventListener(type, listener);
    });
  }

  send(data) {
    this?.ws?.send?.(JSON.stringify(data));
  }

  close() {
    this.manualClose = true;
    this.ws?.close?.();
  }
}

export default WSService;
