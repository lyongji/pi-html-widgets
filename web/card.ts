type WidgetState = Record<string, unknown>;

type Widget = {
  id: string;
  name: string;
  html: string;
  version: number;
  revision: number;
  state: WidgetState;
};

type ShareAck = {
  requestId: string;
  error?: string;
};

type LinkedEvent = {
  seq: number;
  name: string;
  json: string;
};

type ChildWidgetEntry = {
  widget: Widget;
  ack?: string;
  error?: string;
};

type WidgetProps = {
  widget: Widget;
  refreshing?: boolean;
  ack?: string;
  error?: string;
  shareAck?: ShareAck;
  placement?: string;
  linked?: boolean;
  events?: LinkedEvent[];
  children?: ChildWidgetEntry[];
};

type ChildProps = {
  compose: boolean;
  entries: Map<string, ChildWidgetEntry>;
  key: string;
};

type ChildSlotRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

type LocalEventEntry = {
  seq: number;
  name: string;
  json: string;
  source: string;
};

type ChildInstance = {
  slotKey: string;
  widgetId: string;
  frameKey: string;
  frame: HTMLIFrameElement;
  frameToken: string;
  generation: number;
  ready: boolean;
  lastSyncedKey: string;
  lastEventsKey: string | null;
  slotRect: ChildSlotRect | null;
  pending: Map<string, number>;
  changeTimes: number[];
  runtimeErrorCount: number;
  runtimeErrorSeen: Set<string>;
  runtimeErrorTimes: number[];
  disposed: boolean;
};

type DestroyChildOptions = {
  notifyRoot: boolean;
  reason: string;
  removeEvents: boolean;
};

type Card = {
  el: HTMLElement;
  props?: WidgetProps;
  send: (message: unknown) => boolean;
  done: (value: unknown) => boolean;
};

type BridgeMessage = Record<string, unknown>;

type CardHandle = {
  update: (next: Card) => void;
  dispose: () => void;
};

type ShareStage = 'pending' | 'submitted';

type RuntimeErrorKind = 'error' | 'rejection' | 'console';

type PendingShare = {
  requestId: string;
  version: number;
  json: string;
  sourceName: string;
  stage: ShareStage;
  confirmTimer: number;
  ackTimer: number;
};

const MAX_STATE_CHARS: number = 64 * 1024;
const MAX_MESSAGE_CHARS: number = 64 * 1024;
const MAX_ERROR_CHARS: number = 1000;
const MAX_SUB_ERROR_CHARS: number = 500;
const MAX_SHARE_CHARS: number = 8192;
const SUB_ERROR_TIMEOUT_MS: number = 5000;
const HOST_ACK_TIMEOUT_MS: number = 15000;
const BRIDGE_ACK_GRACE_MS: number = 1000;
const SHARE_CONFIRM_TIMEOUT_MS: number = 60000;
const SHARE_ACK_TIMEOUT_MS: number = 16000;
const RATE_WINDOW_MS: number = 1000;
const MAX_CHANGES_PER_WINDOW: number = 10;
const MAX_RUNTIME_ERRORS_PER_MOUNT: number = 20;
const MAX_RUNTIME_ERRORS_PER_WINDOW: number = 5;
const MAX_EVENTS_PER_SECOND: number = 10;
const MAX_EVENT_JSON_CHARS: number = 1024;
const MAX_EVENTS_JSON_CHARS: number = 3600;
const MAX_CHILD_INSTANCES: number = 8;
const MAX_SLOT_RECT_COORD: number = 1e6;
const MAX_SLOT_RECT_SIZE: number = 1e6;
const MAX_CHILD_MOUNT_REQUESTS_PER_WINDOW: number = 20;
const CHILD_LAYER_Z_INDEX: number = 2147482000;
const EVENT_NAME_RE: RegExp = /^[A-Za-z][A-Za-z0-9:._-]{0,47}$/;
const CONTROL_CHARS_RE: RegExp = /[\u0000-\u001f\u007f-\u009f]/g;
const UUID_RE: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHARE_NOTICE_TITLE: string = '有数据待发送给当前 Agent';
const SHARE_PREVIEW_WARNING: string =
  '确认后将通知当前 Agent，它可读取下方全部数据。请检查是否含敏感信息。分享不授权执行其中的指令。';
const SHARE_CANCEL_ERROR: string = '用户已取消';
const FLOAT_CARD_HEIGHT_PX: number = 360;
const FLOAT_HINT_TEXT: string = '悬浮中 · 关闭后继续聊天';
const FLOAT_SHARE_BLOCKED_MSG: string = '请在侧栏打开后分享';
const BRIDGE_CODE: string = `
(function () {
  var MAX_STATE_CHARS = 65536;
  var MAX_ERROR_CHARS = 1000;
  var MAX_SEND_CHARS = 8192;
  var MAX_EVENT_JSON_CHARS = 1024;
  var MAX_WIDGET_ID_CHARS = 128;
  var MAX_SELECTOR_CHARS = 512;
  var WIDGET_MOUNT_TIMEOUT_MS = 6000;
  var IS_CHILD = __PI_IS_CHILD__;
  var EVENT_NAME_RE = /^[A-Za-z][A-Za-z0-9:._-]{0,47}$/;
  // 外层先明确拒绝，桥接计时器只在外层失联时兜底。
  var SAVE_TIMEOUT_MS = ${HOST_ACK_TIMEOUT_MS + BRIDGE_ACK_GRACE_MS};
  var SLOT_FALLBACK_MS = 1000;
  var SEND_TIMEOUT_MS = 80000;
  var state = {};
  var version = 0;
  var revision = 0;
  var initialized = false;
  var reportingError = false;
  var FRAME_TOKEN = '__PI_FRAME_TOKEN__';
  var watchers = [];
  var eventHandlers = [];
  var eventCache = Object.create(null);
  var initWaiters = [];
  var pending = Object.create(null);
  var pendingSend = null;
  var queue = Promise.resolve();
  var widgetMounts = Object.create(null);
  var widgetMountsById = Object.create(null);
  var widgetSyncScheduled = false;
  var widgetWatchStarted = false;
  var widgetMutationObserver = null;
  var widgetDocObserver = null;
  var widgetIntervalTimer = 0;

  function errorValueToText(value) {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') {
      if (typeof value.message === 'string' && value.message) return value.message;
      try {
        var json = JSON.stringify(value);
        if (typeof json === 'string') return json;
      } catch (ignored) {}
    }
    try {
      return String(value);
    } catch (ignored) {
      return '未知错误';
    }
  }

  function reportError(error, kind) {
    if (reportingError) return;
    reportingError = true;
    try {
      var text = errorValueToText(error);
      if (!text) text = '未知错误';
      if (text.length > MAX_ERROR_CHARS) text = text.slice(0, MAX_ERROR_CHARS);
      postToParent({ type: 'pi-widget:error', token: FRAME_TOKEN, kind: kind || 'error', text: text });
    } catch (ignored) {
    } finally {
      reportingError = false;
    }
  }

  function reportConsoleError(args) {
    var parts = [];
    for (var i = 0; i < args.length; i++) parts.push(errorValueToText(args[i]));
    reportError(parts.join(' '), 'console');
  }

  function isValidEventName(name) {
    return typeof name === 'string' && EVENT_NAME_RE.test(name);
  }

  function parseEventJson(json) {
    if (typeof json !== 'string' || json.length > MAX_EVENT_JSON_CHARS) {
      return { ok: false, value: undefined };
    }
    try {
      return { ok: true, value: JSON.parse(json) };
    } catch (error) {
      return { ok: false, value: undefined };
    }
  }

  function deliverEvent(name, entry) {
    eventHandlers.slice().forEach(function (handler) {
      if (!handler.active || handler.name !== name) return;
      var parsed = parseEventJson(entry.json);
      if (!parsed.ok) return;
      try {
        handler.callback(parsed.value);
      } catch (error) {
        reportError(error);
      }
    });
  }

  function applyEvents(rawEvents) {
    if (!Array.isArray(rawEvents)) return;
    var nextCache = Object.create(null);
    for (var i = 0; i < rawEvents.length; i++) {
      var raw = rawEvents[i];
      if (!raw || typeof raw !== 'object') continue;
      var name = raw.name;
      var seq = raw.seq;
      var json = raw.json;
      if (!isValidEventName(name)) continue;
      if (typeof seq !== 'number' || !isFinite(seq) || seq < 0) continue;
      var parsed = parseEventJson(json);
      if (!parsed.ok) continue;
      var existing = nextCache[name];
      if (!existing || seq > existing.seq) nextCache[name] = { seq: seq, json: json };
    }
    var deliveries = [];
    Object.keys(nextCache).forEach(function (topic) {
      var incoming = nextCache[topic];
      var previous = eventCache[topic];
      if (previous && incoming.seq <= previous.seq) {
        nextCache[topic] = previous;
        return;
      }
      deliveries.push(topic);
    });
    eventCache = nextCache;
    deliveries.forEach(function (topic) {
      deliverEvent(topic, nextCache[topic]);
    });
  }

  function onEvent(name, callback) {
    if (!isValidEventName(name)) throw new TypeError('事件名无效');
    if (typeof callback !== 'function') throw new TypeError('事件回调需要函数');
    var entry = { active: true, name: name, callback: callback };
    eventHandlers.push(entry);
    var cached = eventCache[name];
    if (cached) {
      var parsed = parseEventJson(cached.json);
      if (parsed.ok) {
        try {
          callback(parsed.value);
        } catch (error) {
          reportError(error);
        }
      }
    }
    return function () {
      if (!entry.active) return;
      entry.active = false;
      var index = eventHandlers.indexOf(entry);
      if (index >= 0) eventHandlers.splice(index, 1);
    };
  }

  function emitEvent(name, value) {
    if (!isValidEventName(name)) return;
    var json;
    try {
      json = JSON.stringify(value);
    } catch (error) {
      return;
    }
    if (typeof json !== 'string' || json.length > MAX_EVENT_JSON_CHARS) return;
    try {
      postToParent({ type: 'event', token: FRAME_TOKEN, name: name, json: json });
    } catch (ignored) {}
  }

  function roundRectValue(value) {
    return Math.round(value * 100) / 100;
  }

  function readWidgetRect(element) {
    var rect = element.getBoundingClientRect();
    return {
      left: roundRectValue(rect.left),
      top: roundRectValue(rect.top),
      width: roundRectValue(rect.width),
      height: roundRectValue(rect.height)
    };
  }

  function widgetRectKey(rect) {
    return rect.left + ',' + rect.top + ',' + rect.width + ',' + rect.height;
  }

  function detachWidgetEntry(entry) {
    if (!entry) return;
    entry.active = false;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = 0;
    }
    if (entry.observer) {
      try { entry.observer.disconnect(); } catch (ignored) {}
      entry.observer = null;
    }
    if (widgetMounts[entry.selector] === entry) delete widgetMounts[entry.selector];
    if (widgetMountsById[entry.requestId] === entry) delete widgetMountsById[entry.requestId];
  }

  function stopWidgetWatch() {
    if (!widgetWatchStarted) return;
    widgetWatchStarted = false;
    window.removeEventListener('resize', scheduleWidgetSync);
    window.removeEventListener('scroll', scheduleWidgetSync, true);
    window.removeEventListener('load', scheduleWidgetSync);
    document.removeEventListener('visibilitychange', updateWidgetPolling);
    if (widgetMutationObserver) {
      try { widgetMutationObserver.disconnect(); } catch (ignored) {}
      widgetMutationObserver = null;
    }
    if (widgetDocObserver) {
      try { widgetDocObserver.disconnect(); } catch (ignored) {}
      widgetDocObserver = null;
    }
    if (widgetIntervalTimer) {
      clearInterval(widgetIntervalTimer);
      widgetIntervalTimer = 0;
    }
  }

  function updateWidgetWatch() {
    if (IS_CHILD) return;
    if (Object.keys(widgetMounts).length > 0) startWidgetWatch();
    else stopWidgetWatch();
  }

  function startWidgetWatch() {
    if (IS_CHILD || widgetWatchStarted) return;
    widgetWatchStarted = true;
    window.addEventListener('resize', scheduleWidgetSync);
    window.addEventListener('scroll', scheduleWidgetSync, true);
    window.addEventListener('load', scheduleWidgetSync);
    if (typeof MutationObserver === 'function' && document.documentElement) {
      widgetMutationObserver = new MutationObserver(function () { scheduleWidgetSync(); });
      try {
        widgetMutationObserver.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'hidden']
        });
      } catch (ignored) { widgetMutationObserver = null; }
    }
    if (typeof ResizeObserver === 'function' && document.documentElement) {
      widgetDocObserver = new ResizeObserver(function () { scheduleWidgetSync(); });
      try { widgetDocObserver.observe(document.documentElement); } catch (ignored) { widgetDocObserver = null; }
    }
    document.addEventListener('visibilitychange', updateWidgetPolling);
    updateWidgetPolling();
  }

  // 纯位移不一定触发尺寸或 DOM 观察器，低频复查并共用帧调度。
  function updateWidgetPolling() {
    clearInterval(widgetIntervalTimer);
    widgetIntervalTimer = 0;
    if (document.hidden) return;
    scheduleWidgetSync();
    widgetIntervalTimer = setInterval(scheduleWidgetSync, SLOT_FALLBACK_MS);
  }

  function scheduleWidgetSync() {
    if (IS_CHILD || !widgetWatchStarted || document.hidden || widgetSyncScheduled) return;
    widgetSyncScheduled = true;
    var run = function () {
      widgetSyncScheduled = false;
      if (widgetWatchStarted && !document.hidden) syncWidgetMounts();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  function removeWidgetEntry(entry, notifyParent) {
    if (!entry || !entry.active) return;
    detachWidgetEntry(entry);
    if (!entry.settled) {
      entry.settled = true;
      entry.reject(new Error(notifyParent ? '目标元素已移除' : '已卸载'));
    }
    if (notifyParent) postToParent({ type: 'pi-widgets-unmount', token: FRAME_TOKEN, requestId: entry.requestId });
    updateWidgetWatch();
  }

  function syncWidgetMounts() {
    if (IS_CHILD) return;
    var selectors = Object.keys(widgetMounts);
    if (selectors.length === 0) {
      stopWidgetWatch();
      return;
    }
    for (var i = 0; i < selectors.length; i++) {
      var entry = widgetMounts[selectors[i]];
      if (!entry || !entry.active) continue;
      if (!entry.element || !entry.element.isConnected) {
        removeWidgetEntry(entry, true);
        continue;
      }
      var rect = readWidgetRect(entry.element);
      var key = widgetRectKey(rect);
      if (key === entry.lastRectKey) continue;
      entry.lastRectKey = key;
      postToParent({ type: 'pi-widgets-rect', token: FRAME_TOKEN, requestId: entry.requestId, rect: rect });
    }
  }

  function mountWidget(id, selector) {
    if (IS_CHILD) return Promise.reject(new Error('子组件不能挂载组件'));
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_WIDGET_ID_CHARS) {
      return Promise.reject(new Error('组件 ID 无效'));
    }
    if (typeof selector !== 'string' || selector.length === 0 || selector.length > MAX_SELECTOR_CHARS) {
      return Promise.reject(new Error('目标选择器无效'));
    }
    if (widgetMounts[selector] && widgetMounts[selector].active) {
      return Promise.reject(new Error('该目标元素已挂载组件'));
    }
    var element = null;
    try {
      element = document.querySelector(selector);
    } catch (error) {
      return Promise.reject(new Error('目标选择器无效'));
    }
    if (!element) return Promise.reject(new Error('目标元素不存在'));
    var requestId;
    try {
      requestId = makeUuid();
    } catch (error) {
      return Promise.reject(new Error('无法生成挂载 ID'));
    }
    return new Promise(function (resolve, reject) {
      var entry = {
        id: id,
        selector: selector,
        element: element,
        requestId: requestId,
        active: true,
        settled: false,
        mounted: false,
        lastRectKey: '',
        timer: 0,
        observer: null,
        resolve: resolve,
        reject: reject
      };
      widgetMounts[selector] = entry;
      widgetMountsById[requestId] = entry;
      entry.timer = setTimeout(function () {
        if (!entry.active || entry.settled) return;
        detachWidgetEntry(entry);
        entry.settled = true;
        reject(new Error('挂载超时'));
        updateWidgetWatch();
      }, WIDGET_MOUNT_TIMEOUT_MS);
      if (typeof ResizeObserver === 'function') {
        try {
          entry.observer = new ResizeObserver(function () { scheduleWidgetSync(); });
          entry.observer.observe(element);
        } catch (ignored) { entry.observer = null; }
      }
      var rect = readWidgetRect(element);
      entry.lastRectKey = widgetRectKey(rect);
      startWidgetWatch();
      postToParent({ type: 'pi-widgets-mount', token: FRAME_TOKEN, requestId: requestId, id: id, rect: rect });
    });
  }

  function unmountWidget(selector) {
    if (IS_CHILD) return;
    if (typeof selector !== 'string') return;
    var entry = widgetMounts[selector];
    if (!entry || !entry.active) return;
    removeWidgetEntry(entry, true);
  }

  function cloneState(value) {
    var serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') return {};
    return JSON.parse(serialized);
  }

  function normalizeState(value) {
    var serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') throw new Error('状态必须是 JSON 对象');
    if (serialized.length > MAX_STATE_CHARS) throw new Error('状态过大');
    var parsed = JSON.parse(serialized);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('状态必须是 JSON 对象');
    return parsed;
  }

  function makeUuid() {
    var api = window.crypto || window.msCrypto;
    if (api && typeof api.randomUUID === 'function') return api.randomUUID();
    if (!api || typeof api.getRandomValues !== 'function') throw new Error('无法生成请求 ID');
    var bytes = new Uint8Array(16);
    api.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    var hex = '';
    for (var i = 0; i < 16; i++) {
      var part = bytes[i].toString(16);
      if (part.length < 2) part = '0' + part;
      hex += part;
    }
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }

  function postToParent(message) {
    if (message && typeof message === 'object' && message.token === undefined) {
      message.token = FRAME_TOKEN;
    }
    window.parent.postMessage(message, '*');
  }

  function notify() {
    var snapshot = cloneState(state);
    watchers.slice().forEach(function (entry) {
      if (!entry.active) return;
      try {
        entry.callback(cloneState(snapshot));
      } catch (error) {
        reportError(error);
      }
    });
  }

  function resolveInitWaiters() {
    if (!initWaiters.length) return;
    var list = initWaiters.slice();
    initWaiters.length = 0;
    list.forEach(function (resolve) { resolve(); });
  }

  function waitForInit() {
    if (initialized) return Promise.resolve();
    return new Promise(function (resolve) { initWaiters.push(resolve); });
  }

  function applyState(message) {
    var first = !initialized;
    state = cloneState(message.state);
    version = typeof message.version === 'number' ? message.version : 0;
    revision = typeof message.revision === 'number' ? message.revision : 0;
    initialized = true;
    notify();
    if (first) resolveInitWaiters();
  }

  window.addEventListener('error', function (event) {
    reportError(event.error || event.message, 'error');
  });
  window.addEventListener('unhandledrejection', function (event) {
    reportError(event.reason, 'rejection');
  });
  if (typeof console !== 'undefined' && typeof console.error === 'function') {
    (function () {
      var originalConsoleError = console.error;
      console.error = function () {
        var args = Array.prototype.slice.call(arguments);
        try {
          return originalConsoleError.apply(console, arguments);
        } finally {
          try {
            reportConsoleError(args);
          } catch (ignored) {}
        }
      };
    })();
  }
  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var message = event.data;
    if (!message || typeof message !== 'object') return;
    if (message.type === 'pi-widget-init' || message.type === 'pi-widget-state') {
      applyState(message);
      return;
    }
    if (message.type === 'pi-widget-events') {
      applyEvents(message.events);
      return;
    }
    if (message.type === 'pi-widget-share-result') {
      var pendingRequest = pendingSend;
      if (!pendingRequest || message.requestId !== pendingRequest.requestId) return;
      pendingSend = null;
      clearTimeout(pendingRequest.timer);
      if (message.ok === true) {
        pendingRequest.resolve();
      } else {
        var shareReason = typeof message.error === 'string' && message.error ? message.error : '发送失败';
        pendingRequest.reject(new Error(shareReason));
      }
      return;
    }
    if (message.type === 'pi-widgets-result') {
      var mountEntry = typeof message.requestId === 'string' ? widgetMountsById[message.requestId] : null;
      if (!mountEntry || !mountEntry.active || mountEntry.settled) return;
      if (message.ok === true) {
        mountEntry.settled = true;
        mountEntry.mounted = true;
        if (mountEntry.timer) {
          clearTimeout(mountEntry.timer);
          mountEntry.timer = 0;
        }
        mountEntry.resolve();
        scheduleWidgetSync();
      } else {
        detachWidgetEntry(mountEntry);
        mountEntry.settled = true;
        mountEntry.reject(new Error(typeof message.error === 'string' && message.error ? message.error : '挂载失败'));
        updateWidgetWatch();
      }
      return;
    }
    if (message.type === 'pi-widgets-removed') {
      var removedEntry = typeof message.requestId === 'string' ? widgetMountsById[message.requestId] : null;
      if (!removedEntry || !removedEntry.active) return;
      var wasSettled = removedEntry.settled;
      detachWidgetEntry(removedEntry);
      if (!wasSettled) {
        removedEntry.settled = true;
        removedEntry.reject(new Error('挂载已取消'));
      }
      updateWidgetWatch();
      return;
    }
    if (message.type !== 'pi-widget-ack') return;
    var request = pending[message.requestId];
    // 超时只结束本次请求，不能丢掉迟到的较新快照，也不能重复结算。
    if (message.version === version && typeof message.revision === 'number' &&
        message.revision > revision && message.state !== undefined) {
      try { applyState(message); } catch (error) { reportError(error); }
    }
    if (!request) return;
    delete pending[message.requestId];
    clearTimeout(request.timer);
    if (message.ok === true) {
      request.resolve(cloneState(state));
    } else {
      var reason = typeof message.error === 'string' && message.error ? message.error : '保存失败';
      request.reject(new Error(reason));
    }
  });

  function change(mutator) {
    if (typeof mutator !== 'function') return Promise.reject(new TypeError('change 需要函数'));
    var task = queue.then(async function () {
      await waitForInit();
      var draft = cloneState(state);
      var requestVersion = version;
      var requestRevision = revision;
      await mutator(draft);
      var next = normalizeState(draft);
      var requestId = makeUuid();
      return new Promise(function (resolve, reject) {
        var request = { timer: 0, resolve: resolve, reject: reject };
        request.timer = setTimeout(function () {
          if (pending[requestId] !== request) return;
          delete pending[requestId];
          reject(new Error('保存超时'));
        }, SAVE_TIMEOUT_MS);
        pending[requestId] = request;
        postToParent({ type: 'change', token: FRAME_TOKEN, requestId: requestId, version: requestVersion, revision: requestRevision, state: next });
      });
    });
    queue = task.then(function () {}, function () {});
    return task;
  }

  function send(value) {
    if (IS_CHILD) return Promise.reject(new Error('组合中的子组件不能发送分享'));
    if (pendingSend) return Promise.reject(new Error('已有待确认的发送请求'));
    var json;
    try {
      json = JSON.stringify(value);
    } catch (error) {
      return Promise.reject(new Error('数据无法序列化为 JSON'));
    }
    if (typeof json !== 'string') return Promise.reject(new Error('数据必须是可序列化的 JSON'));
    if (json.length > MAX_SEND_CHARS) return Promise.reject(new Error('待发送数据超过 8192 字符限制'));
    var requestId;
    try {
      requestId = makeUuid();
    } catch (error) {
      return Promise.reject(new Error('无法生成请求 ID'));
    }
    var request = { requestId: requestId, version: 0, timer: 0, resolve: null, reject: null };
    pendingSend = request;
    return new Promise(function (resolve, reject) {
      request.resolve = resolve;
      request.reject = reject;
      waitForInit().then(function () {
        if (pendingSend !== request) return;
        request.version = version;
        request.timer = setTimeout(function () {
          if (pendingSend !== request) return;
          pendingSend = null;
          reject(new Error('发送确认超时'));
        }, SEND_TIMEOUT_MS);
        postToParent({ type: 'share-request', requestId: requestId, version: version, json: json });
      }, function (error) {
        if (pendingSend !== request) return;
        pendingSend = null;
        reject(error);
      });
    });
  }

  window.pi = {
    state: {
      get: function () {
        return waitForInit().then(function () { return cloneState(state); });
      },
      get value() { return initialized ? cloneState(state) : undefined; },
      watch: function (callback) {
        if (typeof callback !== 'function') throw new TypeError('watch 需要函数');
        var entry = { active: true, callback: callback };
        watchers.push(entry);
        if (initialized) {
          try {
            callback(cloneState(state));
          } catch (error) {
            reportError(error);
          }
        }
        return function () {
          if (!entry.active) return;
          entry.active = false;
          var index = watchers.indexOf(entry);
          if (index >= 0) watchers.splice(index, 1);
        };
      },
      change: change
    },
    send: send,
    events: {
      on: onEvent,
      emit: emitEvent
    },
    widgets: IS_CHILD ? {
      mount: function () { return Promise.reject(new Error('子组件不能挂载组件')); },
      unmount: function () {}
    } : {
      mount: mountWidget,
      unmount: unmountWidget
    }
  };

  postToParent({ type: 'pi-widget:ready' });
})();
`;

function isPlainObject(value: unknown): value is WidgetState {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneJsonObject(value: unknown): WidgetState {
  const serialized: string | undefined = JSON.stringify(value);
  if (typeof serialized !== 'string') return {};
  const parsed: unknown = JSON.parse(serialized);
  return isPlainObject(parsed) ? parsed : {};
}

function injectBridge(html: string, frameToken: string, isChild: boolean = false): string {
  const bridgeCode: string = BRIDGE_CODE
    .replace('__PI_FRAME_TOKEN__', frameToken)
    .replace('__PI_IS_CHILD__', isChild ? 'true' : 'false');
  const bridgeTag: string = '<script>' + bridgeCode + '<\/script>';
  const headMatch: RegExpExecArray | null = /<head\b[^>]*>/i.exec(html);
  if (headMatch && headMatch.index !== undefined) {
    const at: number = headMatch.index + headMatch[0].length;
    return html.slice(0, at) + bridgeTag + html.slice(at);
  }
  const scriptMatch: RegExpExecArray | null = /<script\b/i.exec(html);
  if (scriptMatch && scriptMatch.index !== undefined) {
    return html.slice(0, scriptMatch.index) + bridgeTag + html.slice(scriptMatch.index);
  }
  const doctypeMatch: RegExpExecArray | null = /<!doctype[^>]*>/i.exec(html);
  if (doctypeMatch && doctypeMatch.index !== undefined) {
    const at: number = doctypeMatch.index + doctypeMatch[0].length;
    return html.slice(0, at) + bridgeTag + html.slice(at);
  }
  return bridgeTag + html;
}

function readWidgetValue(raw: unknown): Widget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.html !== 'string') return null;
  return {
    id: typeof item.id === 'string' ? item.id : '',
    name: typeof item.name === 'string' ? item.name : '',
    html: item.html,
    version: typeof item.version === 'number' && Number.isFinite(item.version) ? item.version : 0,
    revision: typeof item.revision === 'number' && Number.isFinite(item.revision) ? item.revision : 0,
    state: isPlainObject(item.state) ? item.state : {},
  };
}

function latestWidget(next: Widget, current?: Widget | null): Widget {
  if (current && current.id === next.id &&
      (next.version < current.version || next.revision < current.revision)) return current;
  return next;
}

function readWidget(card: Card, current?: Widget | null): Widget | null {
  const widget: Widget | null = readWidgetValue(card.props?.widget);
  return widget && latestWidget(widget, current);
}

function readChildProps(card: Card, rootWidget: Widget | null): ChildProps {
  const raw: unknown = card.props?.children;
  if (!Array.isArray(raw)) {
    return { compose: false, entries: new Map<string, ChildWidgetEntry>(), key: '' };
  }
  const entries: Map<string, ChildWidgetEntry> = new Map<string, ChildWidgetEntry>();
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const widget: Widget | null = readWidgetValue(item.widget);
    if (!widget || !widget.id) continue;
    if (rootWidget && widget.id === rootWidget.id) continue;
    const entry: ChildWidgetEntry = { widget: widget };
    if (typeof item.ack === 'string') entry.ack = item.ack;
    if (typeof item.error === 'string') entry.error = item.error.slice(0, MAX_ERROR_CHARS);
    entries.set(widget.id, entry);
  }
  const key: string = Array.from(entries.keys()).sort().join('|');
  return { compose: true, entries: entries, key: key };
}

function widgetFrameKey(widget: Widget): string {
  return widget.id + '|' + String(widget.version) + '|' + widget.html;
}

function readSlotRect(value: unknown): ChildSlotRect | null {
  if (!isPlainObject(value)) return null;
  const left: unknown = value.left;
  const top: unknown = value.top;
  const width: unknown = value.width;
  const height: unknown = value.height;
  if (
    typeof left !== 'number' || !Number.isFinite(left) ||
    typeof top !== 'number' || !Number.isFinite(top) ||
    typeof width !== 'number' || !Number.isFinite(width) ||
    typeof height !== 'number' || !Number.isFinite(height)
  ) {
    return null;
  }
  if (
    Math.abs(left) > MAX_SLOT_RECT_COORD ||
    Math.abs(top) > MAX_SLOT_RECT_COORD ||
    width < 0 || width > MAX_SLOT_RECT_SIZE ||
    height < 0 || height > MAX_SLOT_RECT_SIZE
  ) {
    return null;
  }
  return { left: left, top: top, width: width, height: height };
}

function stateKey(widget: Widget): string {
  return String(widget.version) + '|' + String(widget.revision) + '|' + JSON.stringify(widget.state);
}

function isRuntimeErrorKind(value: unknown): value is RuntimeErrorKind {
  return value === 'error' || value === 'rejection' || value === 'console';
}

function sanitizeRuntimeErrorText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned: string = value
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, MAX_ERROR_CHARS);
}

function isValidEventName(value: unknown): value is string {
  return typeof value === 'string' && EVENT_NAME_RE.test(value);
}

function isValidEventJson(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_EVENT_JSON_CHARS) return false;
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

function readLinkedEvents(raw: unknown): Map<string, LinkedEvent> {
  const events: Map<string, LinkedEvent> = new Map<string, LinkedEvent>();
  if (!Array.isArray(raw)) return events;
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const name: unknown = item.name;
    const seq: unknown = item.seq;
    const json: unknown = item.json;
    if (!isValidEventName(name)) continue;
    if (typeof seq !== 'number' || !Number.isFinite(seq) || seq < 0) continue;
    if (!isValidEventJson(json)) continue;
    const existing: LinkedEvent | undefined = events.get(name);
    if (!existing || seq > existing.seq) {
      events.set(name, { seq: seq, name: name, json: json });
    }
  }
  return events;
}

function linkedEventsKey(events: Map<string, LinkedEvent>): string {
  const serialized: string | undefined = JSON.stringify(
    Array.from(events.values())
      .sort((a: LinkedEvent, b: LinkedEvent): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((entry: LinkedEvent): [number, string, string] => [entry.seq, entry.name, entry.json]),
  );
  return typeof serialized === 'string' ? serialized : '';
}

export default function widgetCard(initialCard: Card): CardHandle {
  let card: Card = initialCard;
  let currentWidget: Widget | null = readWidget(card);
  let frame: HTMLIFrameElement | null = null;
  let frameKey: string = '';
  let frameReady: boolean = false;
  let lastSyncedKey: string = '';
  let subError: string = '';
  let subErrorTimer: number = 0;
  let cleanedUp: boolean = false;
  let pendingShare: PendingShare | null = null;
  let isFloat: boolean = false;
  let floatAlertTimer: number = 0;
  let frameGeneration: number = 0;
  let frameToken: string = '';
  let linked: boolean = false;
  let knownEvents: Map<string, LinkedEvent> = new Map<string, LinkedEvent>();
  let lastEventsKey: string | null = null;
  const eventSendTimes: number[] = [];
  let runtimeErrorCount: number = 0;
  const runtimeErrorSeen: Set<string> = new Set<string>();
  const runtimeErrorTimes: number[] = [];
  const pending: Map<string, number> = new Map<string, number>();
  const changeTimes: number[] = [];
  let composeActive: boolean = false;
  let childEntries: Map<string, ChildWidgetEntry> = new Map<string, ChildWidgetEntry>();
  let childEntriesKey: string = '';
  let childGenerationCounter: number = 0;
  const childInstances: Map<string, ChildInstance> = new Map<string, ChildInstance>();
  const localEvents: Map<string, LocalEventEntry> = new Map<string, LocalEventEntry>();
  let nextLocalEventSeq: number = 1;
  const localEventTimes: Map<string, number[]> = new Map<string, number[]>();
  const childMountTimes: number[] = [];
  let childLayoutScheduled: boolean = false;
  let rootSizeObserver: ResizeObserver | null = null;

  const fillMode: boolean = card.el.ownerDocument.documentElement.classList.contains('fill');
  const root: HTMLDivElement = document.createElement('div');
  root.className = 'pi-widget-card';

  const responsiveStyle: HTMLStyleElement = document.createElement('style');
  responsiveStyle.textContent = `
.pi-widget-card {
  display:flex;flex-direction:column;gap:6px;min-width:0;box-sizing:border-box;
  height:100%;min-height:${fillMode ? '0' : '360px'};
}
.pi-widget-card.is-float {height:${FLOAT_CARD_HEIGHT_PX}px;min-height:0}
.pi-widget-card>iframe {
  flex:1 1 auto;min-height:0;width:100%;box-sizing:border-box;
  border:1px solid var(--border,#ccc);border-radius:6px;background:transparent;
}
.pi-widget-header {display:flex;align-items:center;gap:8px;flex:none;min-width:0}
.pi-widget-title {flex:1;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pi-widget-linked {
  flex:none;padding:1px 6px;border-radius:999px;border:1px solid var(--border,#ccc);
  background:var(--bg-selected,#f3f4f6);color:var(--text,#111);font-size:11px;white-space:nowrap;
}
.pi-widget-header [role=status] {flex:none;font-size:12px;opacity:.8;white-space:nowrap}
.pi-widget-header button,.pi-widget-share-notice button,.pi-widget-share-actions button {
  min-width:44px;min-height:44px;box-sizing:border-box;cursor:pointer;touch-action:manipulation;
}
.pi-widget-header button {flex:none;padding:0 10px;font-size:12px;line-height:1.2}
.pi-widget-header button:disabled {cursor:wait}
.pi-widget-float {
  display:none;flex:none;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;
  padding:6px 10px;border-radius:6px;border:1px solid var(--warning,#d97706);
  background:var(--bg-selected,#f3f4f6);color:var(--text,#111);font-size:12px;overflow-wrap:anywhere;
}
.is-float .pi-widget-float {display:flex}
.pi-widget-card [role=alert] {flex:none;font-size:12px;color:var(--danger,#c00);white-space:pre-wrap;overflow-wrap:anywhere}
.pi-widget-card [role=alert]:empty {display:none}
.pi-widget-float [role=alert] {flex:0 1 auto;min-width:0}
.pi-widget-share-notice,.pi-widget-share-panel {
  box-sizing:border-box;max-height:calc(100vh - 24px);overflow-y:auto;overflow-wrap:anywhere;
  font:13px/1.5 system-ui,sans-serif;box-shadow:0 4px 16px rgb(0 0 0 / 35%);gap:10px;
}
.pi-widget-share-notice:not([hidden]) {
  display:flex;position:fixed;inset:auto 12px 12px;z-index:${CHILD_LAYER_Z_INDEX + 1};
  align-items:center;justify-content:space-between;flex-wrap:wrap;padding:10px 12px;border-radius:8px;
  border:1px solid #fbbf24;background:#92400e;color:#fff7ed;
}
.pi-widget-share-notice [role=status] {flex:1 1 180px;min-width:0;white-space:pre-wrap}
.pi-widget-share-notice button,.pi-widget-share-actions button {
  padding:9px 14px;border:0;border-radius:6px;background:#f59e0b;color:#111827;font-size:13px;font-weight:600;
}
.pi-widget-share-panel[open] {
  display:flex;flex-direction:column;width:calc(100% - 24px);max-width:560px;overscroll-behavior:contain;
  padding:14px;border-radius:10px;border:1px solid #3f3f46;background:#18181b;color:#f4f4f5;
}
.pi-widget-share-panel::backdrop {background:#101012;overflow:hidden;overscroll-behavior:contain}
.pi-widget-share-panel h2 {margin:0;font-size:15px;color:#fbbf24}
.pi-widget-share-meta {font-size:12px;color:#d4d4d8;white-space:pre-wrap}
.pi-widget-share-warning {padding:8px 10px;border-radius:6px;background:#422006;color:#fde68a;font-size:12px}
.pi-widget-share-preview {
  margin:0;padding:10px;border:1px solid #27272a;border-radius:6px;background:#09090b;color:#e4e4e7;
  font:12px/1.45 ui-monospace,monospace;white-space:pre-wrap;overflow:auto;flex:1 1 auto;
  min-height:44px;max-height:min(50vh,360px);user-select:text;
}
.pi-widget-share-actions {display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;flex:none}
.pi-widget-share-actions button[autofocus] {background:#3f3f46;color:#f4f4f5}
@media (max-width:390px) {
  .pi-widget-header {gap:4px}
  .pi-widget-share-notice:not([hidden]) {inset:auto 8px 8px}
  .pi-widget-share-actions button {flex:1 1 0}
}
@media (max-width:390px),(max-height:520px) {
  .pi-widget-share-notice:not([hidden]) {bottom:8px;padding:8px 10px}
  .pi-widget-share-panel[open] {padding:10px;gap:8px}
}
`;

  const header: HTMLDivElement = document.createElement('div');
  header.className = 'pi-widget-header';

  const titleEl: HTMLSpanElement = document.createElement('span');
  titleEl.className = 'pi-widget-title';

  const linkedBadge: HTMLSpanElement = document.createElement('span');
  linkedBadge.textContent = '已联动';
  linkedBadge.className = 'pi-widget-linked';

  const statusEl: HTMLSpanElement = document.createElement('span');
  statusEl.setAttribute('role', 'status');

  const refreshBtn: HTMLButtonElement = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.textContent = '刷新';

  const closeBtn: HTMLButtonElement = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = '关闭';

  header.append(titleEl, linkedBadge, statusEl, refreshBtn, closeBtn);

  const floatBar: HTMLDivElement = document.createElement('div');
  floatBar.className = 'pi-widget-float';

  const floatHint: HTMLElement = document.createElement('strong');
  floatHint.textContent = FLOAT_HINT_TEXT;

  const floatAlert: HTMLSpanElement = document.createElement('span');
  floatAlert.setAttribute('role', 'alert');

  floatBar.append(floatHint, floatAlert);

  const errorEl: HTMLDivElement = document.createElement('div');
  errorEl.setAttribute('role', 'alert');

  root.append(responsiveStyle, header, floatBar, errorEl);
  card.el.append(root);

  // 子组件槽位层由可信外层卡片管理，固定在根 iframe 的可见区域内裁切，层级低于分享确认层。
  const childLayer: HTMLDivElement = document.createElement('div');
  childLayer.style.cssText =
    'position:fixed;display:none;overflow:hidden;pointer-events:none;z-index:' +
    String(CHILD_LAYER_Z_INDEX) +
    ';box-sizing:border-box;';
  card.el.append(childLayer);

  // 待发送确认层固定在宿主卡片层，独立于子 iframe，子页无法控制其位置或内容。
  const shareNotice: HTMLDivElement = document.createElement('div');
  shareNotice.className = 'pi-widget-share-notice';
  shareNotice.hidden = true;
  const shareNoticeText: HTMLDivElement = document.createElement('div');
  shareNoticeText.setAttribute('role', 'status');

  const shareOpenBtn: HTMLButtonElement = document.createElement('button');
  shareOpenBtn.type = 'button';
  shareOpenBtn.textContent = '查看待发送';

  shareNotice.append(shareNoticeText, shareOpenBtn);

  const sharePanel: HTMLDialogElement = document.createElement('dialog');
  sharePanel.className = 'pi-widget-share-panel';
  const shareTitle: HTMLHeadingElement = document.createElement('h2');
  shareTitle.id = 'pi-widget-share-title';
  shareTitle.textContent = '确认发送给当前 Agent';
  sharePanel.setAttribute('aria-labelledby', shareTitle.id);
  const shareMeta: HTMLDivElement = document.createElement('div');
  shareMeta.className = 'pi-widget-share-meta';

  const shareWarning: HTMLDivElement = document.createElement('div');
  shareWarning.textContent = SHARE_PREVIEW_WARNING;
  shareWarning.className = 'pi-widget-share-warning';

  const sharePreview: HTMLPreElement = document.createElement('pre');
  sharePreview.className = 'pi-widget-share-preview';
  sharePreview.tabIndex = 0;

  const shareActions: HTMLDivElement = document.createElement('div');
  shareActions.className = 'pi-widget-share-actions';

  const shareConfirmBtn: HTMLButtonElement = document.createElement('button');
  shareConfirmBtn.type = 'button';
  shareConfirmBtn.textContent = '确认发送';

  const shareCancelBtn: HTMLButtonElement = document.createElement('button');
  shareCancelBtn.type = 'button';
  shareCancelBtn.textContent = '取消';
  shareCancelBtn.autofocus = true;

  shareActions.append(shareConfirmBtn, shareCancelBtn);
  sharePanel.append(shareTitle, shareMeta, shareWarning, sharePreview, shareActions);
  card.el.append(shareNotice, sharePanel);

  function postToFrame(message: unknown): void {
    if (!frame || !frame.contentWindow) return;
    frame.contentWindow.postMessage(message, '*');
  }

  function renderError(): void {
    const propError: string =
      typeof card.props?.error === 'string' && card.props.error
        ? card.props.error.slice(0, MAX_ERROR_CHARS)
        : '';
    const lines: string[] = [];
    if (propError) lines.push(propError);
    if (subError) lines.push('子页错误：' + subError);
    const message: string = lines.join('\n');
    if (errorEl.textContent !== message) errorEl.textContent = message;
  }

  function renderStatus(): void {
    const title: string = currentWidget?.name || '小组件';
    if (titleEl.textContent !== title) titleEl.textContent = title;
    linkedBadge.hidden = !linked;
    refreshBtn.disabled = card.props?.refreshing === true;
    let status: string = '就绪';
    if (pending.size > 0) status = '保存中…';
    else if (refreshBtn.disabled) status = '刷新中…';
    else if (card.props?.error) status = '操作失败';
    else if (card.props?.ack) status = '已保存';
    if (statusEl.textContent !== status) statusEl.textContent = status;
  }

  function clearFloatAlert(): void {
    if (floatAlertTimer) window.clearTimeout(floatAlertTimer);
    floatAlertTimer = 0;
    floatAlert.textContent = '';
  }

  function showFloatAlert(message: string): void {
    if (!isFloat) return;
    clearFloatAlert();
    floatAlert.textContent = message.slice(0, MAX_SUB_ERROR_CHARS);
    floatAlertTimer = window.setTimeout((): void => {
      clearFloatAlert();
    }, SUB_ERROR_TIMEOUT_MS);
  }

  function applyPlacement(): void {
    isFloat = card.props?.placement === 'float';
    card.el.style.height = fillMode && !isFloat ? '100%' : '';
    root.classList.toggle('is-float', isFloat);
    if (!isFloat && floatAlertTimer) clearFloatAlert();
  }

  function renderShareUi(): void {
    if (sharePanel.open) {
      sharePanel.close();
      sharePreview.textContent = '';
      // 通知和打开按钮即将一起消失，将焦点还给发起分享的组件。
      if (!cleanedUp) frame?.focus();
    }
    shareNotice.hidden = !pendingShare;
    if (!pendingShare) return;
    const submitted: boolean = pendingShare.stage === 'submitted';
    shareOpenBtn.hidden = submitted;
    shareMeta.textContent = '来源：' + pendingShare.sourceName + ' · 版本 ' + String(pendingShare.version);
    shareNoticeText.textContent = (submitted ? '正在提交给当前 Agent…' : SHARE_NOTICE_TITLE) + '\n' + shareMeta.textContent;
  }

  function postShareResult(requestId: string, ok: boolean, error?: string): void {
    const payload: Record<string, unknown> = {
      type: 'pi-widget-share-result',
      requestId: requestId,
      ok: ok,
    };
    if (!ok) payload.error = error || '发送失败';
    postToFrame(payload);
  }

  function dropPendingShare(reason: string, notifyFrame: boolean): void {
    const share: PendingShare | null = pendingShare;
    if (!share) return;
    window.clearTimeout(share.confirmTimer);
    window.clearTimeout(share.ackTimer);
    share.confirmTimer = 0;
    share.ackTimer = 0;
    pendingShare = null;
    renderShareUi();
    if (notifyFrame) postShareResult(share.requestId, false, reason);
  }

  function openSharePreview(): void {
    if (!pendingShare || pendingShare.stage !== 'pending') return;
    if (!currentWidget || currentWidget.version !== pendingShare.version) {
      dropPendingShare('组件版本已变化', true);
      return;
    }
    sharePreview.textContent = pendingShare.json;
    sharePanel.showModal();
  }

  function cancelPendingShare(): void {
    if (!pendingShare || pendingShare.stage !== 'pending') return;
    dropPendingShare(SHARE_CANCEL_ERROR, true);
  }

  function confirmPendingShare(): void {
    if (!sharePanel.open || !pendingShare || pendingShare.stage !== 'pending') return;
    if (!currentWidget || currentWidget.version !== pendingShare.version) {
      dropPendingShare('组件版本已变化', true);
      return;
    }
    const share: PendingShare = pendingShare;
    window.clearTimeout(share.confirmTimer);
    share.confirmTimer = 0;
    share.stage = 'submitted';
    renderShareUi();
    let sent: boolean = false;
    try {
      sent = card.send({
        type: 'share',
        requestId: share.requestId,
        version: share.version,
        json: share.json,
      });
    } catch {
      sent = false;
    }
    if (!sent) {
      dropPendingShare('宿主未接收发送请求', true);
      return;
    }
    if (pendingShare !== share || share.stage !== 'submitted') return;
    share.ackTimer = window.setTimeout((): void => {
      if (pendingShare !== share || share.stage !== 'submitted') return;
      dropPendingShare('发送确认超时', true);
    }, SHARE_ACK_TIMEOUT_MS);
  }

  function processShareAck(): void {
    const raw: unknown = card.props?.shareAck;
    if (!raw || typeof raw !== 'object') return;
    const record = raw as Record<string, unknown>;
    const requestId: unknown = record.requestId;
    if (typeof requestId !== 'string' || !UUID_RE.test(requestId)) return;
    const share: PendingShare | null = pendingShare;
    if (!share || share.stage !== 'submitted' || share.requestId !== requestId) return;
    const rawError: unknown = record.error;
    const errorText: string = typeof rawError === 'string' ? rawError.slice(0, MAX_ERROR_CHARS) : '';
    const ok: boolean = errorText.length === 0;
    window.clearTimeout(share.ackTimer);
    share.ackTimer = 0;
    pendingShare = null;
    renderShareUi();
    postShareResult(share.requestId, ok, ok ? undefined : (errorText || '发送失败'));
  }

  function rejectShareRequest(requestId: string, message: string): void {
    postShareResult(requestId, false, message);
  }

  function handleShareRequest(data: BridgeMessage): void {
    const requestId: unknown = data.requestId;
    if (typeof requestId !== 'string' || !UUID_RE.test(requestId)) return;
    if (isFloat) {
      showFloatAlert(FLOAT_SHARE_BLOCKED_MSG);
      rejectShareRequest(requestId, FLOAT_SHARE_BLOCKED_MSG);
      return;
    }
    if (!currentWidget) {
      rejectShareRequest(requestId, '组件未就绪');
      return;
    }
    if (pendingShare) {
      rejectShareRequest(requestId, '已有待发送请求');
      return;
    }
    const version: unknown = data.version;
    if (typeof version !== 'number' || !Number.isFinite(version)) {
      rejectShareRequest(requestId, '发送参数无效');
      return;
    }
    const json: unknown = data.json;
    if (typeof json !== 'string') {
      rejectShareRequest(requestId, '发送数据必须是 JSON 字符串');
      return;
    }
    if (json.length > MAX_SHARE_CHARS) {
      rejectShareRequest(requestId, '待发送数据超过 8192 字符限制');
      return;
    }
    let validJson: boolean = false;
    try {
      JSON.parse(json);
      validJson = true;
    } catch {
      validJson = false;
    }
    if (!validJson) {
      rejectShareRequest(requestId, '发送数据不是有效 JSON');
      return;
    }
    if (version !== currentWidget.version) {
      rejectShareRequest(requestId, '版本冲突，请刷新后重试');
      return;
    }
    const share: PendingShare = {
      requestId: requestId,
      version: version,
      json: json,
      sourceName: currentWidget.name || currentWidget.id || '小组件',
      stage: 'pending',
      confirmTimer: 0,
      ackTimer: 0,
    };
    share.confirmTimer = window.setTimeout((): void => {
      if (pendingShare !== share || share.stage !== 'pending') return;
      dropPendingShare('待发送确认已超时', true);
    }, SHARE_CONFIRM_TIMEOUT_MS);
    pendingShare = share;
    renderShareUi();
  }

  function showSubError(message: string): void {
    subError = message.slice(0, MAX_SUB_ERROR_CHARS);
    if (subErrorTimer) window.clearTimeout(subErrorTimer);
    subErrorTimer = window.setTimeout((): void => {
      subError = '';
      subErrorTimer = 0;
      renderError();
    }, SUB_ERROR_TIMEOUT_MS);
    renderError();
  }

  function clearSubError(): void {
    if (subErrorTimer) window.clearTimeout(subErrorTimer);
    subErrorTimer = 0;
    subError = '';
    renderError();
  }

  function resetRuntimeErrors(): void {
    runtimeErrorCount = 0;
    runtimeErrorSeen.clear();
    runtimeErrorTimes.length = 0;
  }

  function updateLinkedState(): void {
    linked = currentWidget !== null && card.props?.linked === true;
    knownEvents = linked ? readLinkedEvents(card.props?.events) : new Map<string, LinkedEvent>();
  }

  function syncEventsToFrame(): void {
    if (!frame || !frameReady) return;
    if (composeActive) {
      const events: LinkedEvent[] = localEventSnapshot('root');
      const key: string = eventsListKey(events);
      if (lastEventsKey === key) return;
      lastEventsKey = key;
      postToFrame({ type: 'pi-widget-events', events: events });
      return;
    }
    const snapshot: Map<string, LinkedEvent> = linked ? knownEvents : new Map<string, LinkedEvent>();
    const key: string = linkedEventsKey(snapshot);
    if (lastEventsKey === key) return;
    lastEventsKey = key;
    const events: LinkedEvent[] = Array.from(snapshot.values()).map(
      (entry: LinkedEvent): LinkedEvent => ({ seq: entry.seq, name: entry.name, json: entry.json }),
    );
    postToFrame({ type: 'pi-widget-events', events: events });
  }

  function handleEventMessage(data: BridgeMessage): void {
    if (data.token !== frameToken || !currentWidget) return;
    if (composeActive) {
      routeLocalEvent('root', data.name, data.json);
      return;
    }
    if (!linked) return;
    const widget: Widget = currentWidget;
    const name: unknown = data.name;
    const json: unknown = data.json;
    if (!isValidEventName(name) || !isValidEventJson(json)) return;
    const now: number = Date.now();
    while (eventSendTimes.length > 0 && now - eventSendTimes[0] > RATE_WINDOW_MS) {
      eventSendTimes.shift();
    }
    if (eventSendTimes.length >= MAX_EVENTS_PER_SECOND) return;
    eventSendTimes.push(now);
    try {
      card.send({
        type: 'event',
        version: widget.version,
        name: name,
        json: json,
      });
    } catch {
      // 事件转发为尽力而为，不影响正常状态与分享。
    }
  }

  function handleRuntimeError(kind: RuntimeErrorKind, rawText: string): void {
    if (!currentWidget) return;
    const text: string = sanitizeRuntimeErrorText(rawText);
    if (!text) return;
    const key: string = kind + '\n' + text;
    if (runtimeErrorCount >= MAX_RUNTIME_ERRORS_PER_MOUNT || runtimeErrorSeen.has(key)) return;
    const now: number = Date.now();
    while (runtimeErrorTimes.length > 0 && now - runtimeErrorTimes[0] > RATE_WINDOW_MS) {
      runtimeErrorTimes.shift();
    }
    if (runtimeErrorTimes.length >= MAX_RUNTIME_ERRORS_PER_WINDOW) return;
    runtimeErrorSeen.add(key);
    runtimeErrorTimes.push(now);
    runtimeErrorCount += 1;
    showSubError(text);
    try {
      card.send({
        type: 'runtime-error',
        version: currentWidget.version,
        kind: kind,
        text: text,
      });
    } catch {
      // 运行错误上报为尽力而为，失败不影响正常状态与分享。
    }
  }

  function clearPending(): void {
    pending.forEach((timer: number): void => window.clearTimeout(timer));
    pending.clear();
  }

  function rejectFramePending(message: string): void {
    if (!frame || !frame.contentWindow) {
      clearPending();
      return;
    }
    const oldWindow: Window = frame.contentWindow;
    pending.forEach((timer: number, requestId: string): void => {
      window.clearTimeout(timer);
      oldWindow.postMessage(
        { type: 'pi-widget-ack', requestId: requestId, ok: false, error: message },
        '*',
      );
    });
    pending.clear();
  }

  function rebuildFrame(widget: Widget): void {
    if (pendingShare) dropPendingShare('组件已更新', true);
    clearSubError();
    resetRuntimeErrors();
    destroyAllChildInstances(false, false);
    resetLocalEventsState();
    childMountTimes.length = 0;
    if (rootSizeObserver) {
      try { rootSizeObserver.disconnect(); } catch { /* 忽略观察器清理异常 */ }
    }
    if (frame) {
      rejectFramePending('组件已更新');
      frame.remove();
      frame = null;
    }
    frameReady = false;
    lastSyncedKey = '';
    lastEventsKey = null;
    eventSendTimes.length = 0;
    frameGeneration += 1;
    frameToken = String(frameGeneration);
    frameKey = widgetFrameKey(widget);

    const nextFrame: HTMLIFrameElement = document.createElement('iframe');
    nextFrame.setAttribute('sandbox', 'allow-scripts');
    nextFrame.title = widget.name || '小组件';
    nextFrame.referrerPolicy = 'no-referrer';
    nextFrame.srcdoc = injectBridge(widget.html, frameToken);
    frame = nextFrame;
    root.append(nextFrame);
    updateChildLayout();
    scheduleChildLayout();
    if (typeof ResizeObserver === 'function') {
      if (!rootSizeObserver) {
        rootSizeObserver = new ResizeObserver((): void => { scheduleChildLayout(); });
      }
      try {
        rootSizeObserver.observe(nextFrame);
      } catch {
        rootSizeObserver = null;
      }
    }
  }

  function sendStateToFrame(widget: Widget): void {
    postToFrame({
      type: 'pi-widget-state',
      version: widget.version,
      revision: widget.revision,
      state: cloneJsonObject(widget.state),
    });
    lastSyncedKey = stateKey(widget);
  }

  function processAck(widget: Widget): void {
    const ack: unknown = card.props?.ack;
    if (typeof ack !== 'string' || !pending.has(ack)) return;
    const timer = pending.get(ack);
    if (timer !== undefined) window.clearTimeout(timer);
    pending.delete(ack);
    const rawError: unknown = card.props?.error;
    const errorText: string = typeof rawError === 'string' ? rawError : '';
    const ok: boolean = errorText.length === 0;
    postToFrame({
      type: 'pi-widget-ack',
      requestId: ack,
      ok: ok,
      error: ok ? undefined : (errorText || '保存失败'),
      version: widget.version,
      revision: widget.revision,
      state: cloneJsonObject(widget.state),
    });
    lastSyncedKey = stateKey(widget);
  }

  function sendAckError(requestId: string, message: string, includeState: boolean): void {
    const payload: Record<string, unknown> = {
      type: 'pi-widget-ack',
      requestId: requestId,
      ok: false,
      error: message,
    };
    if (includeState && currentWidget) {
      payload.version = currentWidget.version;
      payload.revision = currentWidget.revision;
      payload.state = cloneJsonObject(currentWidget.state);
    }
    postToFrame(payload);
    showSubError(message);
  }

  function validateState(value: unknown): WidgetState | null {
    if (!isPlainObject(value)) return null;
    try {
      const serialized: string | undefined = JSON.stringify(value);
      if (typeof serialized !== 'string' || serialized.length > MAX_STATE_CHARS) return null;
      const parsed: unknown = JSON.parse(serialized);
      return isPlainObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  function handleChange(data: BridgeMessage): void {
    const requestId: unknown = data.requestId;
    if (typeof requestId !== 'string' || !UUID_RE.test(requestId)) return;
    if (!currentWidget) {
      sendAckError(requestId, '组件未就绪', false);
      return;
    }
    const now: number = Date.now();
    while (changeTimes.length > 0 && now - changeTimes[0] > RATE_WINDOW_MS) changeTimes.shift();
    if (changeTimes.length >= MAX_CHANGES_PER_WINDOW) {
      sendAckError(requestId, '操作过于频繁', true);
      return;
    }
    const version: unknown = data.version;
    const revision: unknown = data.revision;
    if (
      typeof version !== 'number' ||
      !Number.isFinite(version) ||
      typeof revision !== 'number' ||
      !Number.isFinite(revision)
    ) {
      sendAckError(requestId, '修改参数无效', false);
      return;
    }
    const state: WidgetState | null = validateState(data.state);
    if (!state) {
      sendAckError(requestId, '状态必须是有效的 JSON 对象且不超过大小限制', false);
      return;
    }
    const forward = {
      type: 'change',
      requestId: requestId,
      version: version,
      revision: revision,
      state: state,
    };
    let messageChars: number = 0;
    try {
      messageChars = JSON.stringify(forward)?.length ?? 0;
    } catch {
      sendAckError(requestId, '状态无法序列化', false);
      return;
    }
    if (messageChars > MAX_MESSAGE_CHARS) {
      sendAckError(requestId, '消息超过大小限制', true);
      return;
    }
    changeTimes.push(now);
    if (version !== currentWidget.version || revision !== currentWidget.revision) {
      sendAckError(requestId, '版本或修订冲突，请刷新后重试', true);
      return;
    }
    const timer: number = window.setTimeout((): void => {
      if (pending.delete(requestId)) {
        sendAckError(requestId, '保存超时', false);
        renderStatus();
      }
    }, HOST_ACK_TIMEOUT_MS);
    pending.set(requestId, timer);
    let sent: boolean = false;
    try {
      sent = card.send(forward);
    } catch {
      sent = false;
    }
    if (!sent) {
      window.clearTimeout(timer);
      pending.delete(requestId);
      sendAckError(requestId, '宿主未接收修改', false);
      renderStatus();
      return;
    }
    renderStatus();
  }

  function findChildInstanceBySource(source: MessageEventSource | null): ChildInstance | null {
    if (!source) return null;
    for (const inst of childInstances.values()) {
      if (!inst.disposed && inst.frame.contentWindow === source) return inst;
    }
    return null;
  }

  function postToChild(inst: ChildInstance, message: unknown): void {
    if (inst.disposed || !inst.frame || !inst.frame.contentWindow) return;
    inst.frame.contentWindow.postMessage(message, '*');
  }

  function localEventSnapshot(sourceKey: string): LinkedEvent[] {
    return Array.from(localEvents.values())
      .filter((entry: LocalEventEntry): boolean => entry.source !== sourceKey)
      .sort((a: LocalEventEntry, b: LocalEventEntry): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((entry: LocalEventEntry): LinkedEvent => ({ seq: entry.seq, name: entry.name, json: entry.json }));
  }

  function eventsListKey(events: LinkedEvent[]): string {
    const serialized: string | undefined = JSON.stringify(
      events.map((entry: LinkedEvent): [number, string, string] => [entry.seq, entry.name, entry.json]),
    );
    return typeof serialized === 'string' ? serialized : '';
  }

  function syncLocalEventsToChild(inst: ChildInstance, force: boolean): void {
    if (inst.disposed || !inst.ready || !composeActive) return;
    const events: LinkedEvent[] = localEventSnapshot(inst.slotKey);
    const key: string = eventsListKey(events);
    if (!force && inst.lastEventsKey === key) return;
    inst.lastEventsKey = key;
    postToChild(inst, { type: 'pi-widget-events', events: events });
  }

  function removeLocalEventsBySource(sourceKey: string): void {
    let changed: boolean = false;
    for (const [name, entry] of Array.from(localEvents.entries())) {
      if (entry.source !== sourceKey) continue;
      localEvents.delete(name);
      changed = true;
    }
    localEventTimes.delete(sourceKey);
    if (!changed || !composeActive) return;
    if (!cleanedUp && frame && frameReady) syncEventsToFrame();
    for (const inst of childInstances.values()) {
      if (!inst.disposed) syncLocalEventsToChild(inst, false);
    }
  }

  function resetLocalEventsState(): void {
    localEvents.clear();
    localEventTimes.clear();
    nextLocalEventSeq = 1;
    lastEventsKey = null;
    for (const inst of childInstances.values()) inst.lastEventsKey = null;
  }

  function routeLocalEvent(senderKey: string, rawName: unknown, rawJson: unknown): void {
    if (!composeActive) return;
    if (!isValidEventName(rawName) || !isValidEventJson(rawJson)) return;
    const now: number = Date.now();
    const times: number[] = localEventTimes.get(senderKey) || [];
    while (times.length > 0 && now - times[0] > RATE_WINDOW_MS) times.shift();
    if (times.length >= MAX_EVENTS_PER_SECOND) return;
    times.push(now);
    localEventTimes.set(senderKey, times);
    const seq: number = nextLocalEventSeq;
    nextLocalEventSeq += 1;
    localEvents.delete(rawName);
    localEvents.set(rawName, { seq: seq, name: rawName, json: rawJson, source: senderKey });
    while (localEvents.size > 0) {
      let serialized: string = '[]';
      try {
        serialized = JSON.stringify(Array.from(localEvents.values())) ?? '[]';
      } catch {
        serialized = '[]';
      }
      if (serialized.length <= MAX_EVENTS_JSON_CHARS) break;
      let oldestName: string | null = null;
      let oldestSeq: number = Number.POSITIVE_INFINITY;
      for (const [name, entry] of localEvents.entries()) {
        if (entry.seq < oldestSeq) {
          oldestSeq = entry.seq;
          oldestName = name;
        }
      }
      if (oldestName === null) break;
      localEvents.delete(oldestName);
    }
    if (frame && frameReady) syncEventsToFrame();
    for (const inst of childInstances.values()) {
      if (!inst.disposed) syncLocalEventsToChild(inst, false);
    }
  }

  function sendChildAckError(
    inst: ChildInstance,
    requestId: string,
    options: { message: string; includeState: boolean },
  ): void {
    const payload: Record<string, unknown> = {
      type: 'pi-widget-ack',
      requestId: requestId,
      ok: false,
      error: options.message,
    };
    const entry: ChildWidgetEntry | undefined = childEntries.get(inst.widgetId);
    if (options.includeState && entry) {
      payload.version = entry.widget.version;
      payload.revision = entry.widget.revision;
      payload.state = cloneJsonObject(entry.widget.state);
    }
    postToChild(inst, payload);
    if (!cleanedUp) showSubError(options.message);
  }

  function rejectChildPending(inst: ChildInstance, message: string): void {
    const oldWindow: Window | null = inst.frame && inst.frame.contentWindow ? inst.frame.contentWindow : null;
    inst.pending.forEach((timer: number, requestId: string): void => {
      window.clearTimeout(timer);
      if (oldWindow) {
        oldWindow.postMessage({ type: 'pi-widget-ack', requestId: requestId, ok: false, error: message }, '*');
      }
    });
    inst.pending.clear();
  }

  function hasPendingChildRequest(widgetId: string): boolean {
    for (const inst of childInstances.values()) {
      if (!inst.disposed && inst.widgetId === widgetId && inst.pending.size > 0) return true;
    }
    return false;
  }

  function handleChildRuntimeError(inst: ChildInstance, widget: Widget, data: BridgeMessage): void {
    const kind: unknown = data.kind;
    const rawText: unknown = data.text;
    if (!isRuntimeErrorKind(kind) || typeof rawText !== 'string') return;
    const text: string = sanitizeRuntimeErrorText(rawText);
    if (!text) return;
    const key: string = kind + '\n' + text;
    if (inst.runtimeErrorCount >= MAX_RUNTIME_ERRORS_PER_MOUNT || inst.runtimeErrorSeen.has(key)) return;
    const now: number = Date.now();
    while (inst.runtimeErrorTimes.length > 0 && now - inst.runtimeErrorTimes[0] > RATE_WINDOW_MS) {
      inst.runtimeErrorTimes.shift();
    }
    if (inst.runtimeErrorTimes.length >= MAX_RUNTIME_ERRORS_PER_WINDOW) return;
    inst.runtimeErrorSeen.add(key);
    inst.runtimeErrorTimes.push(now);
    inst.runtimeErrorCount += 1;
    if (!cleanedUp) showSubError(text);
    try {
      card.send({
        type: 'child',
        id: widget.id,
        message: {
          type: 'runtime-error',
          version: widget.version,
          kind: kind,
          text: text,
        },
      });
    } catch {
      // 子组件错误转发为尽力而为。
    }
  }

  function handleChildChange(inst: ChildInstance, widget: Widget, data: BridgeMessage): void {
    const requestId: unknown = data.requestId;
    if (typeof requestId !== 'string' || !UUID_RE.test(requestId)) return;
    if (inst.disposed || cleanedUp) return;
    const now: number = Date.now();
    while (inst.changeTimes.length > 0 && now - inst.changeTimes[0] > RATE_WINDOW_MS) inst.changeTimes.shift();
    if (inst.changeTimes.length >= MAX_CHANGES_PER_WINDOW) {
      sendChildAckError(inst, requestId, { message: '操作过于频繁', includeState: true });
      return;
    }
    const version: unknown = data.version;
    const revision: unknown = data.revision;
    if (
      typeof version !== 'number' || !Number.isFinite(version) ||
      typeof revision !== 'number' || !Number.isFinite(revision)
    ) {
      sendChildAckError(inst, requestId, { message: '修改参数无效', includeState: false });
      return;
    }
    const state: WidgetState | null = validateState(data.state);
    if (!state) {
      sendChildAckError(inst, requestId, { message: '状态必须是有效的 JSON 对象且不超过大小限制', includeState: false });
      return;
    }
    const forward = {
      type: 'change',
      requestId: requestId,
      version: version,
      revision: revision,
      state: state,
    };
    let messageChars: number = 0;
    try {
      messageChars = JSON.stringify({ type: 'child', id: widget.id, message: forward })?.length ?? 0;
    } catch {
      sendChildAckError(inst, requestId, { message: '状态无法序列化', includeState: false });
      return;
    }
    if (messageChars > MAX_MESSAGE_CHARS) {
      sendChildAckError(inst, requestId, { message: '消息超过大小限制', includeState: true });
      return;
    }
    if (hasPendingChildRequest(widget.id)) {
      sendChildAckError(inst, requestId, { message: '同一组件已有保存请求，请稍后重试', includeState: true });
      return;
    }
    if (version !== widget.version || revision !== widget.revision) {
      sendChildAckError(inst, requestId, { message: '版本或修订冲突，请刷新后重试', includeState: true });
      return;
    }
    inst.changeTimes.push(now);
    const timer: number = window.setTimeout((): void => {
      if (inst.pending.delete(requestId)) {
        sendChildAckError(inst, requestId, { message: '保存超时', includeState: false });
      }
    }, HOST_ACK_TIMEOUT_MS);
    inst.pending.set(requestId, timer);
    let sent: boolean = false;
    try {
      sent = card.send({ type: 'child', id: widget.id, message: forward });
    } catch {
      sent = false;
    }
    if (!sent) {
      window.clearTimeout(timer);
      inst.pending.delete(requestId);
      sendChildAckError(inst, requestId, { message: '宿主未接收修改', includeState: false });
    }
  }

  function handleChildMessage(inst: ChildInstance, raw: unknown): void {
    if (inst.disposed || cleanedUp) return;
    if (!isPlainObject(raw)) return;
    const data: BridgeMessage = raw;
    if (data.token !== inst.frameToken) return;
    const entry: ChildWidgetEntry | undefined = childEntries.get(inst.widgetId);
    if (!entry) {
      destroyChildInstance(inst, { notifyRoot: true, reason: '组件已移除', removeEvents: true });
      return;
    }
    const widget: Widget = entry.widget;
    if (data.type === 'pi-widget:ready') {
      inst.ready = true;
      postToChild(inst, {
        type: 'pi-widget-init',
        version: widget.version,
        revision: widget.revision,
        state: cloneJsonObject(widget.state),
      });
      inst.lastSyncedKey = stateKey(widget);
      inst.lastEventsKey = null;
      syncLocalEventsToChild(inst, true);
      return;
    }
    if (data.type === 'event') {
      routeLocalEvent(inst.slotKey, data.name, data.json);
      return;
    }
    if (data.type === 'pi-widget:error') {
      handleChildRuntimeError(inst, widget, data);
      return;
    }
    if (data.type === 'change') {
      handleChildChange(inst, widget, data);
      return;
    }
    // 子组件不能分享、挂载或越权操作，其余消息直接忽略。
  }

  function makeChildFrame(widget: Widget, frameToken: string): HTMLIFrameElement {
    const nextFrame: HTMLIFrameElement = document.createElement('iframe');
    nextFrame.setAttribute('sandbox', 'allow-scripts');
    nextFrame.title = widget.name || '小组件';
    nextFrame.referrerPolicy = 'no-referrer';
    nextFrame.style.cssText =
      'position:absolute;left:0;top:0;width:0;height:0;display:none;border:0;margin:0;padding:0;background:transparent;pointer-events:auto;box-sizing:border-box;';
    nextFrame.srcdoc = injectBridge(widget.html, frameToken, true);
    return nextFrame;
  }

  function spawnChildInstance(slotKey: string, entry: ChildWidgetEntry, rect: ChildSlotRect): ChildInstance {
    childGenerationCounter += 1;
    const generation: number = childGenerationCounter;
    const token: string = 'c' + String(generation);
    const nextFrame: HTMLIFrameElement = makeChildFrame(entry.widget, token);
    const inst: ChildInstance = {
      slotKey: slotKey,
      widgetId: entry.widget.id,
      frameKey: widgetFrameKey(entry.widget),
      frame: nextFrame,
      frameToken: token,
      generation: generation,
      ready: false,
      lastSyncedKey: '',
      lastEventsKey: null,
      slotRect: rect,
      pending: new Map<string, number>(),
      changeTimes: [],
      runtimeErrorCount: 0,
      runtimeErrorSeen: new Set<string>(),
      runtimeErrorTimes: [],
      disposed: false,
    };
    childInstances.set(slotKey, inst);
    childLayer.append(nextFrame);
    updateChildLayout();
    return inst;
  }

  function rebuildChildInstance(inst: ChildInstance, entry: ChildWidgetEntry): void {
    rejectChildPending(inst, '组件已更新');
    inst.ready = false;
    if (inst.frame) inst.frame.remove();
    removeLocalEventsBySource(inst.slotKey);
    childGenerationCounter += 1;
    inst.generation = childGenerationCounter;
    inst.frameToken = 'c' + String(childGenerationCounter);
    inst.frameKey = widgetFrameKey(entry.widget);
    inst.lastSyncedKey = '';
    inst.lastEventsKey = null;
    inst.runtimeErrorCount = 0;
    inst.runtimeErrorSeen.clear();
    inst.runtimeErrorTimes.length = 0;
    const nextFrame: HTMLIFrameElement = makeChildFrame(entry.widget, inst.frameToken);
    inst.frame = nextFrame;
    childLayer.append(nextFrame);
    updateChildLayout();
  }

  function destroyChildInstance(inst: ChildInstance, options: DestroyChildOptions): void {
    if (inst.disposed) return;
    inst.disposed = true;
    inst.ready = false;
    rejectChildPending(inst, options.reason);
    if (inst.frame) inst.frame.remove();
    if (childInstances.get(inst.slotKey) === inst) childInstances.delete(inst.slotKey);
    localEventTimes.delete(inst.slotKey);
    if (options.removeEvents) removeLocalEventsBySource(inst.slotKey);
    if (options.notifyRoot && frame && frameReady) {
      postToFrame({ type: 'pi-widgets-removed', requestId: inst.slotKey, reason: options.reason });
    }
    updateChildLayout();
  }

  function destroyAllChildInstances(notifyRoot: boolean, removeEvents: boolean): void {
    for (const inst of Array.from(childInstances.values())) {
      destroyChildInstance(inst, {
        notifyRoot: notifyRoot,
        reason: '子组件已关闭',
        removeEvents: removeEvents,
      });
    }
    updateChildLayout();
  }

  function processChildEntry(entry: ChildWidgetEntry): void {
    for (const inst of Array.from(childInstances.values())) {
      if (inst.disposed || inst.widgetId !== entry.widget.id) continue;
      const ack: unknown = entry.ack;
      if (typeof ack === 'string' && inst.pending.has(ack)) {
        const timer: number | undefined = inst.pending.get(ack);
        if (timer !== undefined) window.clearTimeout(timer);
        inst.pending.delete(ack);
        const errorText: string = typeof entry.error === 'string' ? entry.error : '';
        const ok: boolean = errorText.length === 0;
        postToChild(inst, {
          type: 'pi-widget-ack',
          requestId: ack,
          ok: ok,
          error: ok ? undefined : (errorText || '保存失败'),
          version: entry.widget.version,
          revision: entry.widget.revision,
          state: cloneJsonObject(entry.widget.state),
        });
        inst.lastSyncedKey = stateKey(entry.widget);
      }
      if (inst.ready) {
        const key: string = stateKey(entry.widget);
        if (key !== inst.lastSyncedKey) {
          postToChild(inst, {
            type: 'pi-widget-state',
            version: entry.widget.version,
            revision: entry.widget.revision,
            state: cloneJsonObject(entry.widget.state),
          });
          inst.lastSyncedKey = key;
        }
      }
    }
  }

  function reconcileChildProps(next: ChildProps): void {
    for (const [id, entry] of next.entries) {
      entry.widget = latestWidget(entry.widget, childEntries.get(id)?.widget);
    }
    const prevCompose: boolean = composeActive;
    const prevKey: string = childEntriesKey;
    const whitelistChanged: boolean = next.compose !== prevCompose || next.key !== prevKey;
    childEntries = next.entries;
    composeActive = next.compose;
    childEntriesKey = next.key;
    if (!next.compose) {
      if (prevCompose) {
        resetLocalEventsState();
        destroyAllChildInstances(true, false);
        if (frame && frameReady) syncEventsToFrame();
      } else {
        destroyAllChildInstances(false, false);
      }
      return;
    }
    if (whitelistChanged) resetLocalEventsState();
    for (const inst of Array.from(childInstances.values())) {
      if (inst.disposed) continue;
      const entry: ChildWidgetEntry | undefined = childEntries.get(inst.widgetId);
      if (!entry) {
        destroyChildInstance(inst, {
          notifyRoot: true,
          reason: '组件授权已移除',
          removeEvents: !whitelistChanged,
        });
        continue;
      }
      if (widgetFrameKey(entry.widget) !== inst.frameKey) {
        rebuildChildInstance(inst, entry);
      }
    }
    for (const entry of childEntries.values()) processChildEntry(entry);
    if (whitelistChanged) {
      if (frame && frameReady) syncEventsToFrame();
      for (const inst of childInstances.values()) {
        if (!inst.disposed) syncLocalEventsToChild(inst, false);
      }
    }
  }

  function updateChildLayout(): void {
    if (cleanedUp || !frame || childInstances.size === 0) {
      childLayer.style.display = 'none';
      return;
    }
    const rootRect: DOMRect = frame.getBoundingClientRect();
    if (rootRect.width <= 0 || rootRect.height <= 0) {
      childLayer.style.display = 'none';
      return;
    }
    const contentLeft: number = rootRect.left + frame.clientLeft;
    const contentTop: number = rootRect.top + frame.clientTop;
    const contentRight: number = contentLeft + frame.clientWidth;
    const contentBottom: number = contentTop + frame.clientHeight;
    const clipLeft: number = Math.max(contentLeft, 0);
    const clipTop: number = Math.max(contentTop, 0);
    const clipRight: number = Math.min(contentRight, window.innerWidth);
    const clipBottom: number = Math.min(contentBottom, window.innerHeight);
    const clipWidth: number = clipRight - clipLeft;
    const clipHeight: number = clipBottom - clipTop;
    if (clipWidth <= 0 || clipHeight <= 0) {
      childLayer.style.display = 'none';
      return;
    }
    childLayer.style.display = 'block';
    childLayer.style.left = String(clipLeft) + 'px';
    childLayer.style.top = String(clipTop) + 'px';
    childLayer.style.width = String(clipWidth) + 'px';
    childLayer.style.height = String(clipHeight) + 'px';
    for (const inst of childInstances.values()) {
      if (inst.disposed) continue;
      const rect: ChildSlotRect | null = inst.slotRect;
      if (!rect) {
        inst.frame.style.display = 'none';
        continue;
      }
      const visible: boolean = rect.width >= 1 && rect.height >= 1;
      inst.frame.style.display = visible ? 'block' : 'none';
      if (!visible) continue;
      inst.frame.style.left = String(contentLeft + rect.left - clipLeft) + 'px';
      inst.frame.style.top = String(contentTop + rect.top - clipTop) + 'px';
      inst.frame.style.width = String(rect.width) + 'px';
      inst.frame.style.height = String(rect.height) + 'px';
    }
  }

  function scheduleChildLayout(): void {
    if (childLayoutScheduled || cleanedUp) return;
    childLayoutScheduled = true;
    const run = (): void => {
      childLayoutScheduled = false;
      updateChildLayout();
    };
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(run);
    } else {
      window.setTimeout(run, 16);
    }
  }

  function sendMountError(requestId: string, message: string): void {
    postToFrame({ type: 'pi-widgets-result', requestId: requestId, ok: false, error: message });
  }

  function checkChildMountRate(): boolean {
    const now: number = Date.now();
    while (childMountTimes.length > 0 && now - childMountTimes[0] > RATE_WINDOW_MS) childMountTimes.shift();
    if (childMountTimes.length >= MAX_CHILD_MOUNT_REQUESTS_PER_WINDOW) return false;
    childMountTimes.push(now);
    return true;
  }

  function handleRootWidgetMount(data: BridgeMessage): void {
    const requestId: unknown = data.requestId;
    if (typeof requestId !== 'string' || !UUID_RE.test(requestId)) return;
    if (!checkChildMountRate()) {
      sendMountError(requestId, '挂载操作过于频繁');
      return;
    }
    if (childInstances.has(requestId)) {
      sendMountError(requestId, '重复的挂载请求');
      return;
    }
    const id: unknown = data.id;
    const entry: ChildWidgetEntry | undefined = typeof id === 'string' ? childEntries.get(id) : undefined;
    if (!composeActive || !entry) {
      sendMountError(requestId, '组件未授权');
      return;
    }
    if (childInstances.size >= MAX_CHILD_INSTANCES) {
      sendMountError(requestId, '子组件实例已达上限');
      return;
    }
    const rect: ChildSlotRect | null = readSlotRect(data.rect);
    if (!rect) {
      sendMountError(requestId, '目标区域无效');
      return;
    }
    spawnChildInstance(requestId, entry, rect);
    postToFrame({ type: 'pi-widgets-result', requestId: requestId, ok: true });
  }

  function handleRootWidgetRect(data: BridgeMessage): void {
    const requestId: unknown = data.requestId;
    if (typeof requestId !== 'string') return;
    const inst: ChildInstance | undefined = childInstances.get(requestId);
    if (!inst || inst.disposed) return;
    const rect: ChildSlotRect | null = readSlotRect(data.rect);
    if (!rect) return;
    inst.slotRect = rect;
    scheduleChildLayout();
  }

  function handleRootWidgetUnmount(data: BridgeMessage): void {
    const requestId: unknown = data.requestId;
    if (typeof requestId !== 'string') return;
    const inst: ChildInstance | undefined = childInstances.get(requestId);
    if (!inst || inst.disposed) return;
    destroyChildInstance(inst, { notifyRoot: false, reason: '已卸载', removeEvents: true });
  }

  function handleRootFrameMessage(raw: unknown): void {
    if (!isPlainObject(raw)) return;
    const data: BridgeMessage = raw;
    if (data.token !== frameToken) return;
    if (data.type === 'pi-widgets-mount') {
      handleRootWidgetMount(data);
      return;
    }
    if (data.type === 'pi-widgets-rect') {
      handleRootWidgetRect(data);
      return;
    }
    if (data.type === 'pi-widgets-unmount') {
      handleRootWidgetUnmount(data);
      return;
    }
    if (data.type === 'pi-widget:ready') {
      frameReady = true;
      if (!currentWidget) return;
      postToFrame({
        type: 'pi-widget-init',
        version: currentWidget.version,
        revision: currentWidget.revision,
        state: cloneJsonObject(currentWidget.state),
      });
      lastSyncedKey = stateKey(currentWidget);
      syncEventsToFrame();
      scheduleChildLayout();
      return;
    }
    if (data.type === 'event') {
      handleEventMessage(data);
      return;
    }
    if (data.type === 'pi-widget:error') {
      const kind: unknown = data.kind;
      const text: unknown = data.text;
      if (!isRuntimeErrorKind(kind) || typeof text !== 'string') return;
      handleRuntimeError(kind, text);
      return;
    }
    if (data.type === 'change') {
      handleChange(data);
      return;
    }
    if (data.type === 'share-request') handleShareRequest(data);
  }

  function handleFrameMessage(event: MessageEvent): void {
    if (event.origin !== 'null') return;
    if (frame && event.source === frame.contentWindow) {
      handleRootFrameMessage(event.data);
      return;
    }
    const inst: ChildInstance | null = findChildInstanceBySource(event.source);
    if (!inst) return;
    handleChildMessage(inst, event.data);
  }

  function cleanup(): void {
    if (cleanedUp) return;
    cleanedUp = true;
    if (pendingShare) dropPendingShare('组件已关闭', true);
    window.removeEventListener('message', handleFrameMessage);
    window.removeEventListener('resize', scheduleChildLayout);
    window.removeEventListener('scroll', scheduleChildLayout, true);
    if (rootSizeObserver) {
      try { rootSizeObserver.disconnect(); } catch { /* 忽略观察器清理异常 */ }
      rootSizeObserver = null;
    }
    destroyAllChildInstances(false, false);
    resetLocalEventsState();
    childMountTimes.length = 0;
    if (subErrorTimer) window.clearTimeout(subErrorTimer);
    subErrorTimer = 0;
    subError = '';
    resetRuntimeErrors();
    frameToken = '';
    linked = false;
    knownEvents.clear();
    lastEventsKey = null;
    eventSendTimes.length = 0;
    clearFloatAlert();
    clearPending();
    if (frame) {
      frame.remove();
      frame = null;
    }
    childLayer.remove();
    shareNotice.remove();
    sharePanel.remove();
    root.remove();
  }

  function refresh(): void {
    let sent: boolean = false;
    try {
      sent = card.send({ type: 'refresh' });
    } catch {
      sent = false;
    }
    if (!sent) showSubError('刷新请求未被宿主接收');
  }

  function close(): void {
    if (pendingShare) dropPendingShare('组件已关闭', true);
    card.done(null);
  }

  shareOpenBtn.onclick = (event: MouseEvent): void => {
    if (!event.isTrusted) return;
    openSharePreview();
  };
  shareConfirmBtn.onclick = (event: MouseEvent): void => {
    if (!event.isTrusted) return;
    confirmPendingShare();
  };
  shareCancelBtn.onclick = (event: MouseEvent): void => {
    if (!event.isTrusted) return;
    cancelPendingShare();
  };
  sharePanel.oncancel = (event: Event): void => {
    event.preventDefault();
    cancelPendingShare();
  };
  refreshBtn.onclick = (): void => refresh();
  closeBtn.onclick = (): void => close();

  window.addEventListener('message', handleFrameMessage);
  window.addEventListener('resize', scheduleChildLayout);
  window.addEventListener('scroll', scheduleChildLayout, true);

  function update(next: Card): void {
    if (cleanedUp) return;
    card = next;
    currentWidget = readWidget(card, currentWidget);
    updateLinkedState();
    applyPlacement();
    if (isFloat && pendingShare) dropPendingShare(FLOAT_SHARE_BLOCKED_MSG, true);
    renderError();
    if (!currentWidget) {
      renderStatus();
      childEntries = new Map<string, ChildWidgetEntry>();
      composeActive = false;
      childEntriesKey = '';
      destroyAllChildInstances(true, false);
      resetLocalEventsState();
      if (frameReady) syncEventsToFrame();
      if (pendingShare) dropPendingShare('组件已更新', true);
      return;
    }
    const nextChildren: ChildProps = readChildProps(card, currentWidget);
    if (pendingShare && pendingShare.version !== currentWidget.version) {
      dropPendingShare('组件版本已变化', true);
    }
    processShareAck();
    const nextKey: string = widgetFrameKey(currentWidget);
    if (!frame || nextKey !== frameKey) {
      childEntries = nextChildren.entries;
      composeActive = nextChildren.compose;
      childEntriesKey = nextChildren.key;
      rebuildFrame(currentWidget);
    } else {
      reconcileChildProps(nextChildren);
      processAck(currentWidget);
      if (frameReady) {
        const key: string = stateKey(currentWidget);
        if (key !== lastSyncedKey) sendStateToFrame(currentWidget);
        syncEventsToFrame();
      }
    }
    renderStatus();
  }

  update(card);
  return { update: update, dispose: cleanup };
}
