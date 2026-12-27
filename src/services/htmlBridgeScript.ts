// Pure isomorphic helper (runs in both Node server.ts and Browser MediaStage/ImportPage)
// Generates and injects the XinYiTong HTML Bridge SDK (`window.XinYiTong` / `window.xyt`).

export interface HtmlBridgeInjectOptions {
  channelId?: string;
  serverBaseUrl?: string;
  slug?: string;
  enableHooks?: boolean;
}

export function sanitizeHtmlSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned;
}

export function buildHtmlBridgeInlineScript(options: HtmlBridgeInjectOptions = {}): string {
  const serialized = JSON.stringify({
    channelId: options.channelId || '',
    serverBaseUrl: options.serverBaseUrl || '',
    slug: options.slug || '',
  }).replace(/<\/script>/gi, '<\\/script>');

  return `(function(){
  if (window.__xytBridgeInstalled) return;
  window.__xytBridgeInstalled = true;

  var cfg = ${serialized};
  var params = null;
  try { params = new URLSearchParams(window.location.search || ''); } catch(e) {}
  var channelId = (params && params.get('xytChannel')) || cfg.channelId || '';
  var slug = (params && params.get('xytSlug')) || cfg.slug || '';
  var serverOrigin = cfg.serverBaseUrl || (window.location.protocol.indexOf('http') === 0 ? window.location.origin : '');
  var wsBaseHint = (params && params.get('xytWs')) || '';

  var inIframe = false;
  try { inIframe = window.parent && window.parent !== window && !!channelId; } catch(e) { inIframe = false; }

  var isReady = false;
  var readyResolvers = [];
  var snapshot = {
    liveState: { status: 'standby', cueIndex: 0, cueId: null, projectId: null, masterVolume: 85, muted: false, brightness: 100, blackout: false, fallbackActive: false, fitModeOverride: 'auto' },
    project: null,
    programList: [],
    currentCue: null,
    currentIndex: 0,
    assets: [],
    lyrics: [],
    lyricSync: null,
    sharedState: {}
  };

  var reqSeq = 1;
  var pendingRpcs = Object.create(null);
  var stateListeners = [];
  var cueListeners = [];
  var lyricListeners = [];
  var sharedListeners = [];
  var customEventListeners = Object.create(null);
  var controlListeners = [];
  var beforeExitListeners = [];
  var myControlScopePrefix = !inIframe ? ('global:' + (slug || 'standalone')) : '';
  var pendingStandaloneControlsPatch = null;
  var registeredGroups = Object.create(null);

  var ws = null;
  var wsConnected = false;
  var wsReconnectTimer = null;
  var clientId = 'html_' + Math.random().toString(36).slice(2, 10);

  function markReady() {
    if (isReady) return;
    isReady = true;
    while (readyResolvers.length > 0) {
      var fn = readyResolvers.shift();
      try { fn(snapshot); } catch(e) {}
    }
    try { window.dispatchEvent(new CustomEvent('xyt:ready', { detail: snapshot })); } catch(e) {}
  }

  function emitLocalCustom(eventName, payload, meta) {
    var list = (customEventListeners[eventName] || []).concat(customEventListeners['*'] || []);
    for (var i = 0; i < list.length; i++) {
      try { list[i](payload, Object.assign({ event: eventName }, meta || {})); } catch(e) {}
    }
    try {
      window.dispatchEvent(new CustomEvent('xyt:event', { detail: { event: eventName, payload: payload, meta: meta || {} } }));
    } catch(e) {}
  }

  function notifyState(prevCueId) {
    for (var i = 0; i < stateListeners.length; i++) {
      try { stateListeners[i](getPublicState()); } catch(e) {}
    }
    var nextCueId = snapshot.currentCue ? snapshot.currentCue.id : null;
    if (prevCueId !== nextCueId) {
      for (var j = 0; j < cueListeners.length; j++) {
        try { cueListeners[j](snapshot.currentCue, snapshot.currentIndex, snapshot.programList); } catch(e) {}
      }
    }
    try { window.dispatchEvent(new CustomEvent('xyt:state', { detail: getPublicState() })); } catch(e) {}
  }

  function notifyLyrics() {
    var cur = getCurrentLyric();
    for (var i = 0; i < lyricListeners.length; i++) {
      try { lyricListeners[i](cur, snapshot.lyrics); } catch(e) {}
    }
    try { window.dispatchEvent(new CustomEvent('xyt:lyric', { detail: cur })); } catch(e) {}
  }

  function notifyShared() {
    for (var i = 0; i < sharedListeners.length; i++) {
      try { sharedListeners[i](Object.assign({}, snapshot.sharedState)); } catch(e) {}
    }
    try { window.dispatchEvent(new CustomEvent('xyt:sharedState', { detail: snapshot.sharedState })); } catch(e) {}
  }

  function syncTriggerIntoRegistered(detail) {
    if (!detail || !detail.controlId) return;
    var gKeys = Object.keys(registeredGroups);
    for (var g = 0; g < gKeys.length; g++) {
      var entry = registeredGroups[gKeys[g]];
      if (!entry || !Array.isArray(entry.controls)) continue;
      for (var i = 0; i < entry.controls.length; i++) {
        var c = entry.controls[i];
        if (c.id === detail.controlId) {
          if (c.type === 'toggle') {
            c.value = !!detail.value;
            c.active = !!detail.value;
          } else if (c.type && c.type !== 'button' && detail.value !== undefined) {
            c.value = detail.value;
          }
        }
      }
    }
  }

  function notifyControl(detail) {
    if (!detail || !detail.controlId) return;
    syncTriggerIntoRegistered(detail);
    for (var i = 0; i < controlListeners.length; i++) {
      try { controlListeners[i](detail.controlId, detail); } catch(e) {}
    }
    try { window.dispatchEvent(new CustomEvent('xyt:control', { detail: detail })); } catch(e) {}
  }

  function normalizeGroupId(raw) {
    if (typeof raw !== 'string') return 'default';
    var cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
    return cleaned || 'default';
  }

  function sanitizeControls(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    var seen = Object.create(null);
    var validTypes = ['button', 'toggle', 'slider', 'stepper', 'select', 'text', 'color'];
    for (var i = 0; i < raw.length && out.length < 24; i++) {
      var item = raw[i];
      if (!item || typeof item !== 'object') continue;
      var type = validTypes.indexOf(item.type) >= 0 ? item.type : 'button';
      var id = typeof item.id === 'string' ? item.id.trim().slice(0, 64) : '';
      var label = typeof item.label === 'string' ? item.label.trim().slice(0, 40) : '';
      if (!id) id = 'ctrl_' + i;
      if (!label && type !== 'select' && type !== 'text') label = id;
      if (seen[id]) continue;
      if (type === 'button' && !label) continue;
      seen[id] = true;
      var variant = (item.variant === 'primary' || item.variant === 'danger' || item.variant === 'success') ? item.variant : 'default';
      var entry = {
        id: id,
        type: type,
        label: label,
        variant: variant,
        active: !!item.active,
        disabled: !!item.disabled
      };
      if (type === 'toggle') {
        entry.value = item.value !== undefined ? !!item.value : !!item.active;
        entry.active = entry.value;
      } else if (type === 'slider' || type === 'stepper') {
        var min = (typeof item.min === 'number' && isFinite(item.min)) ? item.min : 0;
        var rawMax = (typeof item.max === 'number' && isFinite(item.max)) ? item.max : 100;
        var max = rawMax >= min ? rawMax : min + 100;
        var step = (typeof item.step === 'number' && isFinite(item.step) && item.step > 0) ? item.step : 1;
        var rawVal = (typeof item.value === 'number' && isFinite(item.value)) ? item.value : min;
        entry.min = min;
        entry.max = max;
        entry.step = step;
        entry.value = Math.max(min, Math.min(max, rawVal));
        if (typeof item.unit === 'string' && item.unit.trim()) entry.unit = item.unit.trim().slice(0, 12);
      } else if (type === 'select') {
        var opts = [];
        var seenOpt = Object.create(null);
        if (Array.isArray(item.options)) {
          for (var k = 0; k < item.options.length && opts.length < 16; k++) {
            var o = item.options[k];
            if (typeof o === 'string') {
              var sv = o.trim().slice(0, 64);
              if (sv && !seenOpt[sv]) {
                seenOpt[sv] = true;
                opts.push({ value: sv, label: sv.slice(0, 32) });
              }
            } else if (o && typeof o === 'object') {
              var ov = typeof o.value === 'string' ? o.value.trim().slice(0, 64) : String(o.value === undefined ? '' : o.value);
              var ol = typeof o.label === 'string' ? o.label.trim().slice(0, 32) : ov.slice(0, 32);
              if (ov && !seenOpt[ov]) {
                seenOpt[ov] = true;
                opts.push({ value: ov, label: ol || ov });
              }
            }
          }
        }
        if (opts.length === 0) continue;
        entry.options = opts;
        var valStr = typeof item.value === 'string' ? item.value : String(item.value === undefined ? '' : item.value);
        var hasVal = opts.some(function(op){ return op.value === valStr; });
        entry.value = hasVal ? valStr : opts[0].value;
      } else if (type === 'text') {
        var maxLen = (typeof item.maxLength === 'number' && isFinite(item.maxLength)) ? Math.max(1, Math.min(500, Math.round(item.maxLength))) : 200;
        entry.maxLength = maxLen;
        entry.value = typeof item.value === 'string' ? item.value.slice(0, maxLen) : '';
        if (typeof item.placeholder === 'string' && item.placeholder.trim()) entry.placeholder = item.placeholder.trim().slice(0, 60);
        if (typeof item.submitLabel === 'string' && item.submitLabel.trim()) entry.submitLabel = item.submitLabel.trim().slice(0, 16);
      } else if (type === 'color') {
        var rc = typeof item.value === 'string' ? item.value.trim() : '';
        entry.value = /^#[0-9a-fA-F]{6}$/.test(rc) ? rc.toUpperCase() : '#2563EB';
        if (Array.isArray(item.presets)) {
          var presets = item.presets.filter(function(c){ return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.trim()); }).map(function(c){ return c.trim().toUpperCase(); }).slice(0, 8);
          if (presets.length > 0) entry.presets = presets;
        }
      }
      out.push(entry);
    }
    return out;
  }

  function getPublicState() {
    var ls = snapshot.liveState || {};
    return {
      status: ls.status || 'standby',
      isPlaying: ls.status === 'playing',
      isStandby: ls.status === 'standby',
      isBlackout: !!ls.blackout,
      projectId: ls.projectId || null,
      projectName: snapshot.project ? snapshot.project.name : '',
      cueIndex: snapshot.currentIndex || 0,
      cueId: ls.cueId || null,
      currentCue: snapshot.currentCue || null,
      masterVolume: typeof ls.masterVolume === 'number' ? ls.masterVolume : 85,
      muted: !!ls.muted,
      brightness: typeof ls.brightness === 'number' ? ls.brightness : 100,
      fallbackActive: !!ls.fallbackActive,
      fitModeOverride: ls.fitModeOverride || 'auto',
      pptState: ls.pptState || null,
      liveState: ls
    };
  }

  function getCurrentLyric() {
    var sync = snapshot.lyricSync || null;
    var songs = snapshot.lyrics || [];
    var song = null;
    if (sync && sync.songId) {
      for (var i = 0; i < songs.length; i++) {
        if (songs[i].id === sync.songId) { song = songs[i]; break; }
      }
    }
    if (!song && snapshot.currentCue && snapshot.currentCue.layers) {
      for (var k = 0; k < snapshot.currentCue.layers.length; k++) {
        var lyr = snapshot.currentCue.layers[k];
        if (lyr.type === 'lyric' && lyr.lyricConfig) {
          var sid = lyr.lyricConfig.songId;
          for (var j = 0; j < songs.length; j++) {
            if (songs[j].id === sid) { song = songs[j]; break; }
          }
          if (!song && lyr.lyricConfig.songSnapshot) song = lyr.lyricConfig.songSnapshot;
        }
      }
    }
    var lines = song && Array.isArray(song.lines) ? song.lines : [];
    var idx = sync && typeof sync.lineIndex === 'number' ? sync.lineIndex : -1;
    var activeLine = idx >= 0 && idx < lines.length ? lines[idx] : null;
    return {
      song: song,
      lines: lines,
      lineIndex: idx,
      activeLine: activeLine,
      timeSec: sync && typeof sync.timeSec === 'number' ? sync.timeSec : 0,
      sync: sync
    };
  }

  function applySnapshotPatch(data) {
    if (!data || typeof data !== 'object') return;
    var prevCueId = snapshot.currentCue ? snapshot.currentCue.id : null;
    if (data.liveState) snapshot.liveState = data.liveState;
    if (data.project !== undefined) snapshot.project = data.project;
    if (Array.isArray(data.programList)) snapshot.programList = data.programList;
    if (data.currentCue !== undefined) snapshot.currentCue = data.currentCue;
    if (typeof data.currentIndex === 'number') snapshot.currentIndex = data.currentIndex;
    if (Array.isArray(data.assets)) snapshot.assets = data.assets;
    if (Array.isArray(data.lyrics)) snapshot.lyrics = data.lyrics;
    if (data.lyricSync !== undefined) snapshot.lyricSync = data.lyricSync;
    if (data.sharedState && typeof data.sharedState === 'object') snapshot.sharedState = data.sharedState;
    markReady();
    if (data.liveState || data.programList || data.currentCue !== undefined) notifyState(prevCueId);
    if (data.lyricSync !== undefined || data.lyrics) notifyLyrics();
    if (data.sharedState) notifyShared();
  }

  function sendPostMessageRpc(method, args) {
    return new Promise(function(resolve, reject) {
      var id = reqSeq++;
      var timer = setTimeout(function() {
        delete pendingRpcs[id];
        reject(new Error('Host RPC timeout: ' + method));
      }, 6000);
      pendingRpcs[id] = { resolve: resolve, reject: reject, timer: timer };
      try {
        window.parent.postMessage({
          __xytBridge: true,
          channelId: channelId,
          kind: 'rpc',
          reqId: id,
          method: method,
          args: args || {}
        }, '*');
      } catch(err) {
        clearTimeout(timer);
        delete pendingRpcs[id];
        reject(err);
      }
    });
  }

  function runBeforeExitHooks() {
    var tasks = [];
    for (var i = 0; i < beforeExitListeners.length; i++) {
      try {
        var r = beforeExitListeners[i]();
        if (r && typeof r.then === 'function') tasks.push(r);
      } catch(e) {}
    }
    try { window.dispatchEvent(new CustomEvent('xyt:beforeExit')); } catch(e) {}
    if (tasks.length === 0) return Promise.resolve();
    return Promise.race([
      Promise.all(tasks).catch(function(){}),
      new Promise(function(res){ setTimeout(res, 500); })
    ]);
  }

  if (inIframe) {
    window.addEventListener('message', function(ev) {
      var d = ev.data;
      if (!d || typeof d !== 'object' || !d.__xytBridge || d.channelId !== channelId) return;
      if (d.kind === 'snapshot') {
        applySnapshotPatch(d.payload);
      } else if (d.kind === 'rpc_res') {
        var entry = pendingRpcs[d.reqId];
        if (!entry) return;
        clearTimeout(entry.timer);
        delete pendingRpcs[d.reqId];
        if (d.ok) entry.resolve(d.data);
        else entry.reject(new Error(d.error || 'RPC failed'));
      } else if (d.kind === 'custom_event') {
        emitLocalCustom(d.eventName, d.payload, d.meta);
      } else if (d.kind === 'control_trigger') {
        notifyControl({
          controlId: d.controlId || '',
          type: d.type || 'button',
          label: d.label || '',
          value: d.value !== undefined ? d.value : true,
          scopeKey: d.scopeKey || '',
          cueId: d.cueId || null,
          layerId: d.layerId || null,
          issuedBy: d.issuedBy || '',
          ts: d.ts || Date.now()
        });
      } else if (d.kind === 'shared_state') {
        snapshot.sharedState = d.sharedState || {};
        notifyShared();
      } else if (d.kind === 'before_exit') {
        runBeforeExitHooks().then(function() {
          try {
            window.parent.postMessage({
              __xytBridge: true,
              channelId: channelId,
              kind: 'before_exit_ack',
              reqId: d.reqId
            }, '*');
          } catch(e) {}
        });
      }
    });
    try {
      window.parent.postMessage({ __xytBridge: true, channelId: channelId, kind: 'hello' }, '*');
    } catch(e) {}
  }

  function resolveWsEndpoint() {
    if (wsBaseHint) return wsBaseHint;
    if (!serverOrigin || serverOrigin.indexOf('http') !== 0) return '';
    try {
      var u = new URL(serverOrigin);
      var proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
      return proto + '//' + u.host + '/ws';
    } catch(e) { return ''; }
  }

  function rebuildDerivedFromInit(msg) {
    var projects = Array.isArray(msg.projects) ? msg.projects : [];
    var ls = msg.liveState || snapshot.liveState;
    var activeProj = null;
    for (var i = 0; i < projects.length; i++) {
      if (projects[i].id === ls.projectId) { activeProj = projects[i]; break; }
    }
    if (!activeProj && projects.length > 0) activeProj = projects[0];
    var items = activeProj && Array.isArray(activeProj.items) ? activeProj.items : [];
    var idx = Math.max(0, Math.min(items.length - 1, ls.cueIndex || 0));
    var list = items.map(function(it, n) {
      return { id: it.id, index: n, name: it.name, type: it.type, duration: it.duration || 0 };
    });
    var mappedAssets = (Array.isArray(msg.assets) ? msg.assets : []).map(function(a) {
      var base = serverOrigin ? serverOrigin.replace(/\\/+$/, '') : '';
      return Object.assign({}, a, {
        url: base && a.mediaId ? (base + '/api/media/file/' + encodeURIComponent(a.mediaId)) : ''
      });
    });
    applySnapshotPatch({
      liveState: ls,
      project: activeProj,
      programList: list,
      currentCue: items[idx] || null,
      currentIndex: idx,
      assets: mappedAssets,
      lyrics: Array.isArray(msg.lyrics) ? msg.lyrics : undefined,
      lyricSync: msg.lyricSync !== undefined ? msg.lyricSync : undefined,
      sharedState: msg.htmlSharedState || undefined
    });
  }

  function connectStandaloneWs() {
    var wsUrl = resolveWsEndpoint();
    if (!wsUrl) { markReady(); return; }
    try {
      ws = new WebSocket(wsUrl);
    } catch(e) { markReady(); return; }

    ws.onopen = function() {
      wsConnected = true;
      try {
        ws.send(JSON.stringify({
          type: 'hello',
          clientId: clientId,
          mode: 'remote',
          label: slug ? ('网页服务/' + slug) : '外部网页'
        }));
        if (pendingStandaloneControlsPatch) {
          ws.send(JSON.stringify({ type: 'html:shared_state_patch', patch: pendingStandaloneControlsPatch }));
          pendingStandaloneControlsPatch = null;
        }
      } catch(e) {}
    };

    ws.onmessage = function(ev) {
      var msg = null;
      try { msg = JSON.parse(ev.data); } catch(e) { return; }
      if (!msg || !msg.type) return;
      if (msg.type === 'init:state') {
        snapshot._projects = msg.projects || [];
        rebuildDerivedFromInit(msg);
      } else if (msg.type === 'sync:projects') {
        snapshot._projects = msg.projects || [];
        rebuildDerivedFromInit({ projects: snapshot._projects, liveState: snapshot.liveState, assets: snapshot.assets });
      } else if (msg.type === 'sync:live' && msg.liveState) {
        rebuildDerivedFromInit({ projects: snapshot._projects || [], liveState: msg.liveState, assets: snapshot.assets });
      } else if (msg.type === 'sync:assets') {
        rebuildDerivedFromInit({ projects: snapshot._projects || [], liveState: snapshot.liveState, assets: msg.assets || [] });
      } else if (msg.type === 'sync:lyrics') {
        applySnapshotPatch({ lyrics: msg.lyrics || [] });
      } else if (msg.type === 'lyric:tick') {
        applySnapshotPatch({ lyricSync: msg.snapshot || null });
      } else if (msg.type === 'html:custom_event') {
        if (msg.eventName === '__xytControlTrigger') {
          var p = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
          var scopeOk = !p.scopeKey || p.scopeKey === myControlScopePrefix || p.scopeKey.indexOf(myControlScopePrefix + ':') === 0;
          if (scopeOk && !p.cueId && !p.layerId) {
            notifyControl({
              controlId: p.controlId || '',
              type: p.type || 'button',
              label: p.label || '',
              value: p.value !== undefined ? p.value : true,
              scopeKey: p.scopeKey || '',
              cueId: p.cueId || null,
              layerId: p.layerId || null,
              issuedBy: p.issuedBy || '',
              ts: p.ts || msg.ts || Date.now()
            });
          }
          return;
        }
        if (msg.senderId !== clientId || msg.includeSelf !== false) {
          emitLocalCustom(msg.eventName, msg.payload, { senderId: msg.senderId, ts: msg.ts });
        }
      } else if (msg.type === 'html:shared_state') {
        snapshot.sharedState = msg.sharedState || {};
        notifyShared();
      }
    };

    ws.onclose = function() {
      wsConnected = false;
      if (!wsReconnectTimer) {
        wsReconnectTimer = setTimeout(function() {
          wsReconnectTimer = null;
          connectStandaloneWs();
        }, 2500);
      }
    };
  }

  if (!inIframe) {
    connectStandaloneWs();
  }

  function sendCommand(type, payload) {
    var cmd = Object.assign({ type: type }, payload || {});
    if (inIframe) {
      return sendPostMessageRpc('command', cmd);
    }
    return new Promise(function(resolve) {
      if (!ws || !wsConnected) { resolve(false); return; }
      var patch = null;
      var ls = snapshot.liveState || {};
      var items = snapshot.programList || [];
      if (type === 'play') patch = { status: 'playing', blackout: false };
      else if (type === 'pause') patch = { status: 'paused' };
      else if (type === 'standby') patch = { status: 'standby' };
      else if (type === 'nextCue') {
        var nextIdx = Math.min(Math.max(0, items.length - 1), (ls.cueIndex || 0) + 1);
        var nextIt = items[nextIdx];
        if (nextIt) patch = { status: 'playing', cueIndex: nextIdx, cueId: nextIt.id, blackout: false };
      } else if (type === 'prevCue') {
        var prevIdx = Math.max(0, (ls.cueIndex || 0) - 1);
        var prevIt = items[prevIdx];
        if (prevIt) patch = { status: 'playing', cueIndex: prevIdx, cueId: prevIt.id, blackout: false };
      } else if (type === 'goToCue') {
        var targetIdx = typeof cmd.target === 'number'
          ? cmd.target
          : items.findIndex(function(x){ return x.id === cmd.target || x.name === cmd.target; });
        if (targetIdx >= 0 && items[targetIdx]) {
          patch = { status: 'playing', cueIndex: targetIdx, cueId: items[targetIdx].id, blackout: false };
        }
      } else if (type === 'seek') {
        patch = { seekTime: Number(cmd.seconds) || 0, seekSeq: Date.now() };
      } else if (type === 'setVolume') patch = { masterVolume: Math.max(0, Math.min(100, Number(cmd.volume) || 0)) };
      else if (type === 'setMuted') patch = { muted: !!cmd.muted };
      else if (type === 'setBrightness') patch = { brightness: Math.max(20, Math.min(150, Number(cmd.brightness) || 100)) };
      else if (type === 'setBlackout') patch = { blackout: !!cmd.blackout };
      else if (type === 'setFallback') patch = { fallbackActive: !!cmd.active };
      else if (type === 'setFitMode') patch = { fitModeOverride: cmd.fitMode || 'auto' };
      else if (type === 'exit') {
        if (cmd.action === 'next') {
          var nIdx = Math.min(Math.max(0, items.length - 1), (ls.cueIndex || 0) + 1);
          if (items[nIdx] && nIdx !== (ls.cueIndex || 0)) {
            patch = { status: 'playing', cueIndex: nIdx, cueId: items[nIdx].id, blackout: false };
          } else {
            patch = { status: 'standby' };
          }
        } else {
          patch = { status: 'standby' };
        }
      }
      if (patch) {
        ws.send(JSON.stringify({ type: 'live:command', patch: patch }));
        resolve(true);
      } else {
        resolve(false);
      }
    });
  }

  function findAssetLocal(idOrNameOrMediaId) {
    var list = snapshot.assets || [];
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (a.id === idOrNameOrMediaId || a.mediaId === idOrNameOrMediaId || a.name === idOrNameOrMediaId || a.fileName === idOrNameOrMediaId) {
        return a;
      }
    }
    return null;
  }

  var api = {
    version: '1.3.31',
    get mode() { return inIframe ? 'iframe' : 'standalone'; },
    ready: function() {
      if (isReady) return Promise.resolve(getPublicState());
      return new Promise(function(resolve) {
        readyResolvers.push(function() { resolve(getPublicState()); });
      });
    },
    // 1. Cue & PPT navigation
    play: function() { return sendCommand('play'); },
    pause: function() { return sendCommand('pause'); },
    standby: function() { return sendCommand('standby'); },
    nextCue: function() { return sendCommand('nextCue'); },
    prevCue: function() { return sendCommand('prevCue'); },
    goToCue: function(indexOrId) { return sendCommand('goToCue', { target: indexOrId }); },
    seek: function(seconds) { return sendCommand('seek', { seconds: seconds }); },
    pptNext: function() { return sendCommand('pptNext'); },
    pptPrev: function() { return sendCommand('pptPrev'); },
    pptGoToSlide: function(slideNumber) { return sendCommand('pptGoToSlide', { slide: slideNumber }); },
    // 2. Master Controls
    setVolume: function(volume) { return sendCommand('setVolume', { volume: volume }); },
    setMuted: function(muted) { return sendCommand('setMuted', { muted: muted }); },
    setBrightness: function(brightness) { return sendCommand('setBrightness', { brightness: brightness }); },
    setBlackout: function(blackout) { return sendCommand('setBlackout', { blackout: blackout }); },
    setFallback: function(active) { return sendCommand('setFallback', { active: active }); },
    setFitMode: function(fitMode) { return sendCommand('setFitMode', { fitMode: fitMode }); },
    // 3. State / Program / Lyrics readers & subscriptions
    getState: getPublicState,
    getProgramList: function() { return (snapshot.programList || []).slice(); },
    getLyrics: function() { return (snapshot.lyrics || []).slice(); },
    getCurrentLyric: getCurrentLyric,
    onStateChange: function(cb) {
      if (typeof cb !== 'function') return function(){};
      stateListeners.push(cb);
      return function() { stateListeners = stateListeners.filter(function(f){ return f !== cb; }); };
    },
    onCueChange: function(cb) {
      if (typeof cb !== 'function') return function(){};
      cueListeners.push(cb);
      return function() { cueListeners = cueListeners.filter(function(f){ return f !== cb; }); };
    },
    onLyricChange: function(cb) {
      if (typeof cb !== 'function') return function(){};
      lyricListeners.push(cb);
      return function() { lyricListeners = lyricListeners.filter(function(f){ return f !== cb; }); };
    },
    // 4. Media Library access
    listAssets: function(typeFilter) {
      var list = snapshot.assets || [];
      if (!typeFilter || typeFilter === 'all') return list.slice();
      return list.filter(function(a) { return a.type === typeFilter; });
    },
    getAsset: function(idOrNameOrMediaId) {
      return findAssetLocal(idOrNameOrMediaId);
    },
    getAssetUrl: function(idOrNameOrMediaId) {
      if (inIframe) {
        return sendPostMessageRpc('resolveAssetUrl', { query: idOrNameOrMediaId });
      }
      var found = findAssetLocal(idOrNameOrMediaId);
      if (found && found.url) return Promise.resolve(found.url);
      if (serverOrigin && idOrNameOrMediaId) {
        return Promise.resolve(serverOrigin.replace(/\\/+$/, '') + '/api/media/file/' + encodeURIComponent(idOrNameOrMediaId));
      }
      return Promise.resolve('');
    },
    // 5. Cross-device event broadcast & shared KV state
    emit: function(eventName, payload) {
      if (!eventName) return Promise.resolve(false);
      if (inIframe) {
        return sendPostMessageRpc('emitCustomEvent', { eventName: String(eventName), payload: payload });
      }
      if (ws && wsConnected) {
        ws.send(JSON.stringify({ type: 'html:custom_event', eventName: String(eventName), payload: payload }));
        return Promise.resolve(true);
      }
      emitLocalCustom(String(eventName), payload, { senderId: clientId, ts: Date.now() });
      return Promise.resolve(true);
    },
    on: function(eventName, cb) {
      if (typeof cb !== 'function' || !eventName) return function(){};
      var key = String(eventName);
      if (!customEventListeners[key]) customEventListeners[key] = [];
      customEventListeners[key].push(cb);
      return function() {
        customEventListeners[key] = (customEventListeners[key] || []).filter(function(f){ return f !== cb; });
      };
    },
    getSharedState: function(key) {
      if (key === undefined) return Object.assign({}, snapshot.sharedState || {});
      return snapshot.sharedState ? snapshot.sharedState[key] : undefined;
    },
    setSharedState: function(key, value) {
      var patch = {};
      patch[String(key)] = value;
      return api.patchSharedState(patch);
    },
    patchSharedState: function(partial) {
      if (!partial || typeof partial !== 'object') return Promise.resolve(false);
      snapshot.sharedState = Object.assign({}, snapshot.sharedState || {}, partial);
      notifyShared();
      if (inIframe) {
        return sendPostMessageRpc('patchSharedState', { patch: partial });
      }
      if (ws && wsConnected) {
        ws.send(JSON.stringify({ type: 'html:shared_state_patch', patch: partial }));
      }
      return Promise.resolve(true);
    },
    onSharedStateChange: function(cb) {
      if (typeof cb !== 'function') return function(){};
      sharedListeners.push(cb);
      return function() { sharedListeners = sharedListeners.filter(function(f){ return f !== cb; }); };
    },
    // 6. Remote & Director Control Deck
    setControls: function(controls, options) {
      var cleaned = sanitizeControls(controls);
      var opts = options && typeof options === 'object' ? options : {};
      var groupId = normalizeGroupId(opts.groupId);
      registeredGroups[groupId] = { controls: cleaned, options: Object.assign({}, opts, { groupId: groupId }) };
      if (inIframe) {
        return sendPostMessageRpc('setControls', { controls: cleaned, options: Object.assign({}, opts, { groupId: groupId }) });
      }
      var scopeKey = groupId === 'default' ? myControlScopePrefix : (myControlScopePrefix + ':' + groupId);
      var title = (typeof opts.title === 'string' && opts.title.trim())
        ? opts.title.trim().slice(0, 40)
        : (slug || document.title || '网页控制');
      var patch = {};
      patch['__xytCtrl_' + scopeKey] = {
        scopeKey: scopeKey,
        cueId: null,
        layerId: null,
        title: title,
        controls: cleaned,
        updatedAt: Date.now()
      };
      if (!ws || !wsConnected) {
        pendingStandaloneControlsPatch = Object.assign({}, pendingStandaloneControlsPatch || {}, patch);
      }
      return api.patchSharedState(patch);
    },
    updateControl: function(controlId, patch, groupId) {
      if (!controlId || !patch || typeof patch !== 'object') return Promise.resolve(false);
      var gid = normalizeGroupId(groupId);
      var entry = registeredGroups[gid];
      if (!entry && groupId === undefined) {
        var keys = Object.keys(registeredGroups);
        for (var k = 0; k < keys.length; k++) {
          var cand = registeredGroups[keys[k]];
          if (cand && cand.controls.some(function(c){ return c.id === controlId; })) {
            gid = keys[k];
            entry = cand;
            break;
          }
        }
      }
      if (!entry || !Array.isArray(entry.controls)) return Promise.resolve(false);
      var found = false;
      var nextList = entry.controls.map(function(c) {
        if (c.id !== controlId) return c;
        found = true;
        return Object.assign({}, c, patch);
      });
      if (!found) return Promise.resolve(false);
      return api.setControls(nextList, entry.options);
    },
    getControls: function(groupId) {
      var gid = normalizeGroupId(groupId);
      var entry = registeredGroups[gid];
      return entry && Array.isArray(entry.controls) ? entry.controls.map(function(c){ return Object.assign({}, c); }) : [];
    },
    getControlValue: function(controlId, groupId) {
      var list = api.getControls(groupId);
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === controlId) return list[i].value;
      }
      return undefined;
    },
    clearControls: function(groupId) {
      if (groupId !== undefined) {
        var gid = normalizeGroupId(groupId);
        var entry = registeredGroups[gid];
        return api.setControls([], entry ? entry.options : { groupId: gid });
      }
      var keys = Object.keys(registeredGroups);
      if (keys.length === 0) return api.setControls([]);
      return Promise.all(keys.map(function(k) {
        var entry = registeredGroups[k];
        return api.setControls([], entry ? entry.options : { groupId: k });
      })).then(function(){ return true; });
    },
    onControl: function(cb) {
      if (typeof cb !== 'function') return function(){};
      controlListeners.push(cb);
      return function() { controlListeners = controlListeners.filter(function(f){ return f !== cb; }); };
    },
    // 7. Active Exit & Lifecycle Hooks
    onBeforeExit: function(cb) {
      if (typeof cb !== 'function') return function(){};
      beforeExitListeners.push(cb);
      return function() { beforeExitListeners = beforeExitListeners.filter(function(f){ return f !== cb; }); };
    },
    requestExit: function(actionOverride) {
      return sendCommand('exit', { action: actionOverride || undefined });
    }
  };

  window.XinYiTong = api;
  window.xyt = api;
})();`;
}

export function injectBridgeSdkIntoHtml(
  html: string,
  options: HtmlBridgeInjectOptions = {}
): string {
  if (options.enableHooks === false) return html;
  const scriptTag = `<script data-xyt-bridge="true">\n${buildHtmlBridgeInlineScript(options)}\n</script>`;
  if (/<head(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n${scriptTag}`);
  }
  if (/<html(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<html(\s[^>]*)?>/i, (m) => `${m}\n<head>${scriptTag}</head>`);
  }
  if (/<body(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<body(\s[^>]*)?>/i, (m) => `${scriptTag}\n${m}`);
  }
  return `${scriptTag}\n${html}`;
}
