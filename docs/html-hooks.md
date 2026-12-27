# HTML 网页钩子（SDK）说明

在节目图层或输入源中添加 HTML 网页（支持单文件 `.html`、`.zip` 网页包或外部 URL）并勾选**注入通信钩子**（`enableHooks !== false`）后，系统会在网页加载时自动向 `<head>` 注入桥接脚本，提供全局对象 `window.XinYiTong`（以及简写别名 `window.xyt`）。

---

## 1. 运行方式与连接模式

钩子脚本同时支持两种运行环境，接口用法保持一致：

1. **演播舞台内嵌模式（`mode === "iframe"`）**
   - 当网页作为节目图层嵌入主控/演播/大屏窗口的 `<iframe>` 中时，URL 会带有 `xytChannel` 参数（若未禁用钩子）。
   - 脚本通过 `window.parent.postMessage` 与宿主窗口通信，获取实时状态、调用控制台动作、读取本地/服务端素材库 URL、收发广播事件和响应退出前钩子。
2. **独立打开模式（`mode === "standalone"`）**
   - 当网页通过服务端托管地址（如 `/h/<serviceSlug>/` 或配置的独立端口）在浏览器中单独打开时，脚本会自动连接主服务的 `/ws` WebSocket 通道（身份标记为 `remote`）。
   - 可以通过 URL 参数显式提示参数：
     - `xytSlug`：服务名称标记
     - `xytWs`：自定义 WebSocket 地址
     - `xytHooks=1`：在直接访问 `/api/html-bundles/:bundleId/...` 时触发服务端注入桥接脚本

> 注意：对于外部第三方 URL（`mode === "url"`），页面内容由外部站点返回，宿主仅在 URL 拼接 `xytHooks=1` 与 `xytChannel=...`；只有本地单文件、本地 ZIP 包或本机服务端托管的 HTML 文档会被直接改写注入 `<script data-xyt-bridge="true">`。

---

## 2. 基础属性与就绪回调

| 成员 | 类型 | 说明 |
| --- | --- | --- |
| `xyt.version` | string | 当前桥接脚本版本号（例如 `"1.3.31"`） |
| `xyt.mode` | `"iframe" \| "standalone"` | 只读属性，当前运行模式 |
| `xyt.ready()` | `() => Promise<PublicState>` | 返回 Promise，在首次收到宿主状态快照后 resolve，返回当前公开状态对象 |

---

## 3. 节目与 PPT 演播控制

以下方法用于遥控当前演播列表与 PPT 页面，均返回 `Promise<boolean>`：

| 方法 | 参数 | 说明 |
| --- | --- | --- |
| `xyt.play()` | 无 | 开始或恢复当前节目播放（同时解除黑屏） |
| `xyt.pause()` | 无 | 暂停当前节目 |
| `xyt.standby()` | 无 | 切回待机画面 |
| `xyt.nextCue()` | 无 | 切换并播放下一节目 |
| `xyt.prevCue()` | 无 | 切换并播放上一节目 |
| `xyt.goToCue(indexOrId)` | `number \| string` | 跳转到指定节目。传入数字表示从 `0` 开始的节目索引；传入字符串则按节目 `id` 或 `name` 匹配 |
| `xyt.seek(seconds)` | `number` | 跳转当前节目播放时间（秒） |
| `xyt.pptNext()` | 无 | 当前为 PPT 节目时，触发下一步动画或下一页 |
| `xyt.pptPrev()` | 无 | 当前为 PPT 节目时，返回上一步动画或上一页 |
| `xyt.pptGoToSlide(slideNumber)` | `number` | 跳转到 PPT 指定页码（从 `1` 开始） |

---

## 4. 主控输出调节

以下方法同样返回 `Promise<boolean>`：

| 方法 | 参数 | 说明 |
| --- | --- | --- |
| `xyt.setVolume(volume)` | `number` | 设置主控音量，范围 `0` - `100` |
| `xyt.setMuted(muted)` | `boolean` | 设置主控全局静音状态 |
| `xyt.setBrightness(brightness)` | `number` | 设置大屏亮度百分比，范围 `20` - `150` |
| `xyt.setBlackout(blackout)` | `boolean` | 开启或关闭黑屏 |
| `xyt.setFallback(active)` | `boolean` | 开启或关闭兜底画面 |
| `xyt.setFitMode(fitMode)` | `"auto" \| "contain" \| "cover"` | 覆盖画面适配模式 |

---

## 5. 状态、节目单与词轴读取及订阅

### 5.1 同步读取方法

- `xyt.getState()`：返回当前公开状态对象（`PublicState`）：
  ```ts
  {
    status: 'standby' | 'playing' | 'paused',
    isPlaying: boolean,
    isStandby: boolean,
    isBlackout: boolean,
    projectId: string | null,
    projectName: string,
    cueIndex: number,
    cueId: string | null,
    currentCue: ProgramItem | null,
    masterVolume: number,
    muted: boolean,
    brightness: number,
    fallbackActive: boolean,
    fitModeOverride: 'auto' | 'contain' | 'cover',
    pptState: PptLiveState | null,
    liveState: LiveControlState
  }
  ```
- `xyt.getProgramList()`：返回当前方案简化节目单数组，每项为 `{ id, index, name, type, duration }`。
- `xyt.getLyrics()`：返回当前词轴曲目数组（`LyricSong[]`）。
- `xyt.getCurrentLyric()`：返回当前正在演播/同步的歌词状态：
  ```ts
  {
    song: LyricSong | null,       // 当前匹配到的曲目（优先从 lyricSync.songId 查找，其次从当前节目歌词图层提取）
    lines: LyricLine[],           // 歌词行数组
    lineIndex: number,            // 当前激活行索引，无激活行时为 -1
    activeLine: LyricLine | null, // 当前激活行对象
    timeSec: number,              // 当前歌词同步时间戳（秒）
    sync: LyricSyncSnapshot | null
  }
  ```

### 5.2 订阅方法

所有订阅方法都会返回一个用于取消订阅的函数 `() => void`：

- `xyt.onStateChange(cb)`：当公开状态或节目单发生变化时触发 `cb(publicState)`。
- `xyt.onCueChange(cb)`：当切换节目（`currentCue.id` 改变）时触发 `cb(currentCue, currentIndex, programList)`。
- `xyt.onLyricChange(cb)`：当歌词进度（`lyricSync`）或词轴列表更新时触发 `cb(currentLyric, allLyrics)`。

---

## 6. 素材库读取

HTML 页面可以直接读取宿主素材库中已有的视频、音频、图片或歌曲信息：

| 方法 | 参数 | 返回值 | 说明 |
| --- | --- | --- | --- |
| `xyt.listAssets(typeFilter?)` | `"all" \| "video" \| "image" \| "audio" \| "song"` | `MediaAsset[]` | 列出素材库条目，不传或传 `"all"` 返回全部 |
| `xyt.getAsset(idOrNameOrMediaId)` | `string` | `MediaAsset \| null` | 按素材 `id`、`mediaId`、`name` 或 `fileName` 查找单个素材元信息 |
| `xyt.getAssetUrl(idOrNameOrMediaId)` | `string` | `Promise<string>` | 解析可直接给 `<video>`、`<audio>`、`<img>` 或 `fetch` 使用的访问地址；iframe 模式下优先返回本地 IndexedDB Object URL，找不到时回退服务端 `/api/media/file/:mediaId`；standalone 模式直接返回服务端地址 |

---

## 7. 跨端自定义事件与共享状态

用于在演播大屏、导播台预览、手机端或独立打开的 HTML 页面之间同步自定义数据：

### 7.1 自定义事件广播

- `xyt.emit(eventName, payload?)`：发送自定义事件（`Promise<boolean>`），通过服务端 WebSocket 广播给其他端与页面。
- `xyt.on(eventName, cb)`：监听指定名称的事件，返回取消监听函数。
  - 传入 `"*"` 可监听全部自定义事件。
  - 回调签名为 `cb(payload, meta)`，其中 `meta` 包含 `{ event, senderId, ts }`。

### 7.2 共享键值状态（`sharedState`）

服务端在内存中维护一份键值对象，所有页面和客户端连接时都会自动同步最新值：

- `xyt.getSharedState(key?)`：不传 `key` 时返回整个共享对象浅拷贝；传入 `key` 时返回对应字段值。
- `xyt.setSharedState(key, value)`：设置单个字段并同步到其他端（内部调用 `patchSharedState`）。
- `xyt.patchSharedState(partial)`：传入一个对象补丁，合并更新多个字段并向其他端广播。
- `xyt.onSharedStateChange(cb)`：共享状态变化时触发 `cb(sharedState)`，返回取消监听函数。

---

## 8. 向遥控器和导播端注册控制项

HTML 页面可以通过以下方法在**遥控器**和**导播端**的同一操作界面中生成多种控制项（按钮、开关、滑块、数值步进、选项切换、文本发送、颜色选择），操作后会实时通知大屏上的 HTML 页面：

### 8.1 支持的控件类型（`type`）

调用 `xyt.setControls(controls, options?)` 时，数组每项最多 24 个，均支持公共字段 `id`（唯一标识，默认自动生成）、`label`（显示文字，最多 40 字）、`disabled`（是否禁用），不同 `type` 对应的专属字段如下：

| `type` | 说明 | 专属字段 | 触发时 `meta.value` |
| --- | --- | --- | --- |
| `"button"`（默认） | 普通点击按钮 | `variant`（`"default" \| "primary" \| "danger" \| "success"`）、`active`（是否高亮） | `true` |
| `"toggle"` | 开关切换 | `value`（`boolean`，初始开关状态） | `boolean`（切换后的新状态） |
| `"slider"` | 连续滑块 | `value`、`min`（默认 `0`）、`max`（默认 `100`）、`step`（默认 `1`）、`unit`（单位后缀，如 `"%"`、`"x"`） | `number` |
| `"stepper"` | 数值加减步进 | `value`、`min`、`max`、`step`、`unit` | `number` |
| `"select"` | 单选分段项 | `value`（当前值）、`options`（字符串数组或 `{ value, label }[]`，最多 16 项） | `string`（选中的 `value`） |
| `"text"` | 文本输入发送 | `value`（初始内容）、`placeholder`（占位提示）、`submitLabel`（发送按钮文字，默认 `"发送"`）、`maxLength`（默认 `200`，上限 `500`） | `string`（发送时的文本） |
| `"color"` | 纯色选择 | `value`（6 位十六进制颜色，如 `"#2563EB"`）、`presets`（预设色值数组，最多 8 个） | `string`（大写十六进制色值） |

### 8.2 注册、更新与读取方法

- `xyt.setControls(controls, options?)`：注册或覆盖一组控制项（返回 `Promise<boolean>`）。
  - `options`（可选对象）：
    - `title` (`string`)：分组标题；不传时内嵌模式默认使用当前图层名称，独立模式默认使用服务标识或页面标题
    - `scope` (`"cue" | "global"`，可选)：内嵌模式默认为 `"cue"`，仅当前节目正在大屏演播（且未切到待机）时显示；设为 `"global"` 或在独立模式下调用时长期显示
    - `groupId` (`string`，可选)：分组标识，默认 `"default"`。同一网页需要拆分多个控制卡片时，可分别传入不同 `groupId`
- `xyt.updateControl(controlId, patch, groupId?)`：局部更新已注册的某一项属性（例如修改 `label`、`value`、`active` 或 `disabled`）并同步刷新到遥控器和导播端，无需每次重写整组数组。
- `xyt.getControls(groupId?)`：读取当前页面在指定分组中注册的控制项列表副本。
- `xyt.getControlValue(controlId, groupId?)`：读取指定控制项当前的最新值（包含来自遥控器或导播端最近一次操作同步后的值）。
- `xyt.clearControls(groupId?)`：清空指定分组的控制项；不传 `groupId` 时清空本页面注册的全部控制分组。

### 8.3 接收操作事件

- `xyt.onControl(cb)`：注册监听函数，返回取消监听函数 `() => void`。
  - 回调签名为 `cb(controlId, meta)`：
    - `controlId` (`string`)：触发控件的 `id`
    - `meta` 对象包含：`{ controlId, type, label, value, scopeKey, cueId, layerId, issuedBy, ts }`，其中 `issuedBy` 表示触发来源（`"remote"` 为遥控器，`"director"` 为导播端）

> 说明：当遥控器或导播端操作开关、滑块、步进、单选、文本发送或颜色时，系统会自动把最新 `value` 同步给其他控制端，并触发大屏（以及导播实播预览）的 `onControl` 回调。如果 HTML 页面内部需要覆盖或修正某个值，调用 `xyt.updateControl` 或 `xyt.setControls` 即可覆盖同步。

---

## 9. 退出按钮与退出生命周期钩子

当 HTML 图层开启了**强制界面退出按钮**（`forceExitButton: true`）时，舞台右上角会渲染一个悬浮按钮（根据 `exitAction` 显示为“退出”或“下一节目”）。

| 方法 / 机制 | 参数 / 行为 | 说明 |
| --- | --- | --- |
| `xyt.onBeforeExit(cb)` | `cb: () => void \| Promise<void>` | 注册退出前钩子，返回取消注册函数。点击界面退出按钮时，若启用了钩子，宿主会先通知页面执行 `onBeforeExit` 回调并等待收尾完成再切走（支持异步 Promise；宿主最长等待 420ms，SDK 内部最长等待 500ms） |
| `xyt.requestExit(actionOverride?)` | `"standby" \| "next"`（可选） | HTML 页面主动向宿主请求退出当前页面。不传参数时默认使用图层配置中的 `exitAction`（默认 `"standby"` 退回待机）；传入 `"next"` 则切到下一节目（若已是最后一页则退回待机） |

---

## 10. 浏览器原生 `window` 事件

除回调注册方法外，SDK 还会在 `window` 上派发以下 `CustomEvent`（数据在 `event.detail` 中）：

| 事件名 | `event.detail` 内容 | 触发时机 |
| --- | --- | --- |
| `xyt:ready` | 初始完整内部快照对象 | 首次收到状态快照完成初始化时 |
| `xyt:state` | `PublicState`（同 `getState()`） | 演播状态、当前节目或节目单变化时 |
| `xyt:lyric` | `CurrentLyric`（同 `getCurrentLyric()`） | 歌词同步进度或词轴更新时 |
| `xyt:sharedState` | 当前共享状态对象 | 共享状态变化时 |
| `xyt:event` | `{ event, payload, meta }` | 收到自定义事件广播时 |
| `xyt:control` | `{ controlId, type, label, value, scopeKey, cueId, layerId, issuedBy, ts }` | 遥控器或导播端操作本页面注册的控制项时 |
| `xyt:beforeExit` | 无 | 宿主触发退出前钩子时 |

---

## 11. 使用示例

```html
<script>
  async function initPage() {
    if (!window.xyt) return;

    // 1. 等待与宿主/服务端建立连接并获取初始状态
    const state = await xyt.ready();
    console.log('当前方案：', state.projectName, '节目索引：', state.cueIndex);

    // 2. 向遥控器和导播端注册多种大屏控制项
    let timerRunning = false;
    xyt.setControls(
      [
        { id: 'toggle', label: '开始计时', variant: 'primary', active: false },
        { id: 'reset', label: '计时归零' },
        { id: 'showTips', type: 'toggle', label: '显示提示栏', value: true },
        { id: 'speed', type: 'slider', label: '动画速度', min: 0.5, max: 3, step: 0.1, value: 1, unit: 'x' },
        { id: 'scoreA', type: 'stepper', label: '一队得分', min: 0, max: 999, step: 1, value: 0, unit: '分' },
        {
          id: 'layout',
          type: 'select',
          label: '排版布局',
          value: 'center',
          options: [
            { value: 'center', label: '居中' },
            { value: 'split', label: '双栏' },
            { value: 'full', label: '全屏' }
          ]
        },
        { id: 'banner', type: 'text', label: '滚动横幅', placeholder: '输入要显示的话', submitLabel: '更新' },
        { id: 'accent', type: 'color', label: '主题色', value: '#2563EB' }
      ],
      { title: '互动控制台' }
    );

    xyt.onControl((controlId, meta) => {
      if (controlId === 'toggle') {
        timerRunning = !timerRunning;
        xyt.updateControl('toggle', {
          label: timerRunning ? '暂停计时' : '开始计时',
          variant: timerRunning ? 'danger' : 'primary',
          active: timerRunning
        });
      } else if (controlId === 'reset') {
        timerRunning = false;
        xyt.updateControl('toggle', { label: '开始计时', variant: 'primary', active: false });
      } else if (controlId === 'showTips') {
        document.getElementById('tips').hidden = !meta.value;
      } else if (controlId === 'speed') {
        window.animSpeed = Number(meta.value) || 1;
      } else if (controlId === 'scoreA') {
        document.getElementById('score-a').textContent = String(meta.value);
      } else if (controlId === 'layout') {
        document.body.dataset.layout = String(meta.value);
      } else if (controlId === 'banner') {
        document.getElementById('banner').textContent = String(meta.value || '');
      } else if (controlId === 'accent') {
        document.documentElement.style.setProperty('--accent', String(meta.value));
      }
    });

    // 3. 监听歌词行变化
    xyt.onLyricChange((cur) => {
      if (cur.activeLine) {
        const text = cur.activeLine.chars.map((c) => c.text).join('');
        console.log('当前歌词：', text);
      }
    });

    // 4. 从素材库加载一张图片
    const imgAsset = xyt.listAssets('image')[0];
    if (imgAsset) {
      const url = await xyt.getAssetUrl(imgAsset.id);
      document.getElementById('bg').src = url;
    }

    // 5. 跨设备广播自定义事件与同步共享状态
    xyt.on('quiz:answer', (payload) => {
      console.log('收到选项：', payload);
    });
    await xyt.setSharedState('round', 1);

    // 6. 退出前保存或播放收尾动画，结束后主动退出
    xyt.onBeforeExit(async () => {
      await xyt.setSharedState('finished', true);
    });

    document.getElementById('btn-next').onclick = () => {
      xyt.requestExit('next');
    };
  }

  initPage();
</script>
```
