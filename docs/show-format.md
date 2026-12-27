# `.show` 文件数据结构说明

`.show` 是本项目使用的演出方案包文件格式，本质上是一个标准 ZIP 压缩包，扩展名为 `.show`。一个文件内可以包含方案结构、节目列表、图层配置、歌词词轴、输入源、素材清单、待机配置、网页服务描述以及可选的媒体二进制文件。

---

## 1. 基本约定

- 格式标识：`xinyitong-show-package`
- 当前格式版本：`2`
- 导出模式（`packageMode`）：
  - `full`（完整包）：除了配置 JSON 外，还会把关联的视频、音频、图片、PPT 背景图、HTML 单页或 ZIP 压缩包一起打包进 `media/` 目录，并在清单中记录 SHA-256 校验值。
  - `lite`（轻量配置包）：只打包各个 JSON 配置文件，不包含 `media/` 下的二进制资源，适合目标设备或服务端已经存有相同素材的场景。

---

## 2. 压缩包内部目录结构

```text
方案名称.show
├── manifest.json        # 清单信息、导出模式、资源索引与 SHA-256 指纹
├── project.json         # 方案主体信息、全局默认设置与所有节目/图层数据
├── lyrics.json          # 关联的歌曲词轴数组
├── assets.json          # 关联的素材库条目数组
├── sources.json         # 关联的输入源条目数组
├── standby.json         # 待机画面配置
├── html-services.json   # 需要由服务端托管的 HTML 服务描述数组
└── media/               # 仅 full 模式下存在，存放关联二进制文件
    ├── <mediaId>        # 文件名经过安全字符转换，原始名称记录在 manifest.json
    └── ...
```

压缩策略：
- 所有 `.json` 文本文件使用 `DEFLATE` 压缩。
- 视频、音频、常见图片（JPEG/PNG/WebP/GIF）及 HTML ZIP 包本身已经过压缩，打包时使用 `STORE`（直接存储，不二次压缩）以加快导出导入速度。

---

## 3. `manifest.json`（清单文件）

顶层对象类型对应代码中的 `ShowPackageManifest`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `format` | string | 固定为 `"xinyitong-show-package"` |
| `version` | number | 格式版本号，当前为 `2` |
| `appVersion` | string | 导出时的软件版本号，例如 `"1.3.29"` |
| `packageMode` | `"full" \| "lite"` | 导出模式：`full` 为完整包，`lite` 为轻量包 |
| `exportedAt` | string | ISO 8601 格式的导出时间 |
| `projectId` | string | 导出时的方案 ID |
| `projectName` | string | 导出时的方案名称 |
| `counts` | object | 统计数量，包含 `cues`、`mediaAssets`、`lyrics`、`inputSources`、`htmlServices` |
| `assets` | `ShowPackageAssetEntry[]` | 二进制资源清单数组 |

### `assets` 数组元素（`ShowPackageAssetEntry`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 资源对应的 `mediaId` 或 `bundleId` |
| `kind` | `"media" \| "html_file" \| "html_zip" \| "ppt_bg"` | 资源分类 |
| `fileName` | string | 原始文件名（自动补齐扩展名） |
| `mimeType` | string | MIME 类型，例如 `video/mp4`、`audio/mpeg`、`application/zip` |
| `sizeBytes` | number | 文件字节大小 |
| `sha256` | string | 十六进制 SHA-256 摘要；`lite` 模式或资源缺失时为空字符串 `""` |
| `entryPath` | string（可选） | 压缩包内路径，例如 `"media/med_abc123"` |
| `available` | boolean | 该资源是否实际已打入包内 |

---

## 4. `project.json`（方案与节目结构）

顶层对象对应 `Project`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 方案 ID（导入时会重新生成新 ID） |
| `name` | string | 方案名称 |
| `notes` | string | 方案备注 |
| `versionTag` | `"draft" \| "rehearsal" \| "live"` | 方案状态标签 |
| `createdAt` | string | 创建时间（ISO 8601） |
| `updatedAt` | string | 更新时间（ISO 8601） |
| `defaults` | `GlobalDefaults` | 全局默认参数 |
| `items` | `ProgramItem[]` | 节目列表（按演播顺序排列） |

### 4.1 `defaults`（`GlobalDefaults`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `transitionType` | `"fade" \| "slide" \| "dissolve" \| "none"` | 默认转场方式 |
| `transitionDuration` | number | 默认转场时长（秒） |
| `imageStayDuration` | number | 图片默认停留时长（秒） |
| `volume` | number | 默认音量（0 - 100） |
| `fitMode` | `"contain" \| "cover"` | 默认画面适配方式 |
| `bgColor` | string | 默认舞台底色（十六进制颜色） |

### 4.2 `items` 元素（`ProgramItem`，单个节目/Cue）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 节目 ID |
| `name` | string | 节目名称 |
| `type` | `"video" \| "image" \| "ppt" \| "html" \| "blank"` | 节目主类型 |
| `mediaId` | string（可选） | 主媒体 ID |
| `mediaName` | string（可选） | 主媒体文件名 |
| `thumbnailDataUrl` | string（可选） | 缩略图 Data URL |
| `duration` | number | 节目总时长（秒） |
| `naturalDuration` | number（可选） | 原始素材自然时长（秒） |
| `startTime` | number | 裁剪入点（秒） |
| `endTime` | number | 裁剪出点（秒） |
| `loop` | boolean | 是否循环播放 |
| `autoNext` | boolean | 播放完成后是否自动切到下一节目 |
| `volume` | number | 节目音量（0 - 100） |
| `muted` | boolean | 是否静音 |
| `fitMode` | `"contain" \| "cover"` | 画面适配方式 |
| `bgColor` | string | 舞台背景色 |
| `inheritGlobalTransition` | boolean | 是否继承全局转场设置 |
| `transitionType` | `"fade" \| "slide" \| "dissolve" \| "none"` | 当前节目转场方式 |
| `transitionDuration` | number | 当前节目转场时长（秒） |
| `fallbackMediaId` | string（可选） | 兜底媒体 ID |
| `fallbackMediaName` | string（可选） | 兜底媒体文件名 |
| `fallbackBgColor` | string | 兜底纯色背景 |
| `notes` | string | 节目备注 |
| `layers` | `ProgramLayer[]`（可选） | 舞台图层列表（自底向上或按叠放顺序） |
| `pptDeck` | `PptDeckData`（可选） | 整套 PPT 课件数据（仅 `type === "ppt"`） |
| `pptMeta` | `PptSplitMeta`（可选） | 单页拆分 PPT 元信息（仅 `type === "ppt"`） |

### 4.3 `layers` 元素（`ProgramLayer`，舞台图层）

通用字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 图层 ID |
| `name` | string | 图层名称 |
| `type` | `LayerSourceType` | 图层类型：`video`、`image`、`color`、`audio`、`device`、`stream`、`text`、`shape`、`table`、`chart`、`testpattern`、`html`、`lyric` |
| `sourceId` | string（可选） | 关联的输入源 ID |
| `assetId` | string（可选） | 关联的素材库条目 ID |
| `mediaId` | string（可选） | 关联的媒体文件 ID |
| `mediaName` | string（可选） | 媒体文件名 |
| `thumbnailDataUrl` | string（可选） | 缩略图 |
| `x` / `y` / `width` / `height` | number | 舞台归一化坐标与宽高百分比（`0` - `100`） |
| `opacity` | number | 不透明度（`0` - `100`） |
| `visible` | boolean | 是否显示 |
| `locked` | boolean | 是否锁定编辑 |
| `fitMode` | `"contain" \| "cover"` | 图层画面适配方式 |
| `color` | string | 色块颜色或底色 |
| `crop` | `{ top, right, bottom, left }`（可选） | 四边裁切百分比（`0` - `45`） |
| `rotation` | number（可选） | 旋转角度（度） |
| `flipH` / `flipV` | boolean（可选） | 水平/垂直翻转 |
| `borderColor` / `borderWidth` / `borderRadius` / `borderStyle` / `shadow` | - | 边框与阴影样式 |
| `naturalDuration` / `startTime` / `endTime` / `customTrimmed` / `loop` | - | 音视频时间轴裁剪与循环 |
| `volume` / `muted` | number / boolean | 图层音量与静音状态 |

按图层类型附带的专用配置对象（均为可选）：

- `deviceConfig`：摄像头/麦克风等本地采集设备信息（`deviceId`、`deviceLabel`、`deviceKind`、`ownerClientId`、`ownerLabel`）。
- `streamConfig`：网络拉流配置（`url`、`protocol`: `"hls" | "webrtc" | "http"`）。
- `textConfig`：文本与字幕配置（`content`、`color`、`bgColor`、`size`、`scroll`、`alignment`、`verticalAlign`、`bold`、`italic`、`underline`、`fontFamily`、`lineHeight`、`paddingPx`、`richText`）。
- `shapeConfig`：图形配置（`preset`、`svgPath`、`pathW`、`pathH`、`fillColor`、`fillOpacity`、`fillGradient`、`strokeColor`、`strokeWidth`、`strokeDash`、`arrowStart`、`arrowEnd`、`shadow`、`roundRadius`、`text` 及富文本字段）。
- `tableConfig`：表格配置（`rows` 二维单元格数组、`colWidths`、`rowHeights`、`headerRow`、`borderColor`、`borderWidth`、`defaultFontSize`）。
- `chartConfig`：图表配置（`kind`: `"col" | "bar" | "line" | "pie" | "doughnut" | "area"`、`title`、`categories`、`series`、`showLegend`、`textColor`、`bgColor`）。
- `testPatternConfig`：测试图配置（`standard`: `"smpte"`、`enableTone`、`frequency`）。
- `htmlConfig`（`HtmlSourceConfig`）：HTML 网页配置，详见下表。
- `lyricConfig`（`LyricLayerConfig`）：歌词图层配置（`songId`、`stylePreset`、`fontSize`、`colors`、`bgTransparent`、`textStroke`、`accompanimentDisabled`、`songSnapshot`）。
- `pptBehavior`（`PptLayerBehavior`）：PPT 动画（`animations`）与点击跳转动作（`hlinkAction`）。

#### `htmlConfig`（`HtmlSourceConfig`）字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `mode` | `"file" \| "zip" \| "url"` | HTML 来源：单文件、ZIP 网页包或外部链接 |
| `url` | string（可选） | 外部网页地址（`mode === "url"`） |
| `bundleId` | string（可选） | 本地/服务端存储的 HTML 文件或 ZIP 包 ID |
| `entryPath` | string（可选） | ZIP 包入口页面路径，默认 `"index.html"` |
| `scalePct` | number（可选） | 页面缩放比例（25 - 200，默认 100） |
| `interactive` | boolean（可选） | 演播时是否允许页面接收鼠标/触摸交互 |
| `reloadSeq` | number（可选） | 重载序号 |
| `hostingMode` | `"local" \| "server"`（可选） | 本地渲染或服务端托管 |
| `serviceSlug` | string（可选） | 服务端挂载路径别名（访问路径为 `/h/<serviceSlug>/`） |
| `servicePort` | number（可选） | 服务端可选独立监听端口（1024 - 65535） |
| `enableHooks` | boolean（可选） | 是否注入网页通信钩子 SDK（默认开启） |
| `forceExitButton` | boolean（可选） | 是否在舞台右上角强制显示退出按钮 |
| `exitAction` | `"standby" \| "next"`（可选） | 点击退出按钮或调用退出接口时的默认动作 |

---

## 5. `lyrics.json`（词轴数据）

顶层为 `LyricSong[]` 数组，单个曲目对象字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 曲目 ID |
| `title` | string | 歌曲名称 |
| `artist` | string（可选） | 演唱者 |
| `mediaId` / `mediaName` | string（可选） | 伴奏音轨媒体 ID 与文件名 |
| `vocalMediaId` / `vocalMediaName` | string（可选） | 原唱音轨媒体 ID 与文件名 |
| `activeAudioTrack` | `"accompaniment" \| "vocal"`（可选） | 当前试听音轨 |
| `durationSec` | number | 曲目总时长（秒） |
| `stylePreset` | `"dual_line" \| "karaoke_center" \| "bottom_bar" \| "multi_scroll"` | 样式标识 |
| `fontSize` | number | 基准字号 |
| `colors` | `{ upcoming, active, sung, bg, bgTransparent?, textStroke? }` | 配色配置 |
| `playbackLagMs` | number | 声画延迟补偿（毫秒） |
| `lines` | `LyricLine[]` | 歌词行数组 |
| `updatedAt` | string | 更新时间 |

每行 `LyricLine` 包含 `id`、`startSec`、`endSec`、`sectionLabel`、`allowSkip`、`skipAlignment` 和逐字节点 `chars: LyricCharNode[]`；每个字节点包含 `id`、`text`、`startSec`、`endSec`、`minRate`、`maxRate`、`allowSkip`、`searchWindowSec`、`pronunciation`、`held`、`skipAlignment`。

---

## 6. `assets.json`（素材库清单）

顶层为 `MediaAsset[]` 数组，记录关联到的素材库条目（不含无独立文件的衍生索引信息）。主要字段包括：`id`、`name`、`type`（`"video" | "image" | "audio" | "song"`）、`mediaId`、`fileName`、`mimeType`、`sizeBytes`、`thumbnailDataUrl`、`duration`、`width`、`height`、`songId`、`songData`、`vocalMediaId`、`vocalMediaName`、`accompanimentMediaId`、`accompanimentMediaName`、`activeAudioTrack`、`createdAt`。

---

## 7. `sources.json`（输入源清单）

顶层为 `InputSource[]` 数组，保存方案中使用到的外部输入源配置，包含 `id`、`name`、`type`（`video` / `audio` / `device` / `stream` / `text` / `testpattern` / `color` / `html` / `lyric` / `asset`）、关联的 `assetId` / `mediaId` / `htmlConfig` / `lyricConfig`、音量 `volume`、静音 `muted`、裁剪 `crop` 等字段。

---

## 8. `standby.json`（待机画面配置）

顶层对象对应 `StandbyConfig`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `bgColor` | string | 待机画面背景色 |
| `textColor` | string | 待机文字与时钟颜色 |
| `clockStyle` | `"modern" \| "minimal" \| "dual"` | 时钟样式 |
| `showSeconds` | boolean | 是否显示秒数 |
| `showDate` | boolean | 是否显示日期 |
| `promptText` | string | 待机提示文字 |

---

## 9. `html-services.json`（服务端托管网页服务清单）

顶层为 `ShowHtmlServiceDescriptor[]` 数组，仅记录 `hostingMode === "server"` 且存在有效 `bundleId` 的 HTML 图层或输入源，导入时用于在目标服务端自动恢复托管服务：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `bundleId` | string | 网页包标识，对应 `media/<bundleId>` |
| `name` | string | 服务显示名称 |
| `mode` | `"file" \| "zip"` | 网页包类型 |
| `entryPath` | string | 入口路径，例如 `"index.html"` |
| `serviceSlug` | string | 期望挂载的主服务子路径名（访问路径 `/h/<serviceSlug>/`） |
| `servicePort` | number（可选） | 期望开启的独立服务端口 |
| `enableHooks` | boolean | 是否启用钩子脚本自动注入 |
| `fileName` | string | 原始文件名 |

---

## 10. 导入处理流程说明

导入 `.show` 文件时，系统按以下顺序执行：

1. **校验包结构**：验证文件扩展名是否为 `.show`，读取 `manifest.json` 与 `project.json`，确认 `format === "xinyitong-show-package"`。
2. **指纹比对与去重**：计算本机 IndexedDB 匹配项的 SHA-256，并调用服务端 `/api/media/check-batch` 接口核对服务端已有媒体。
   - ID 相同且 SHA-256 一致：直接复用，跳过重复写入与上传。
   - ID 不同但 SHA-256 一致（常规媒体和 PPT 背景图）：重映射引用到目标端已有 `mediaId`。
   - ID 相同但内容不同：自动生成新 ID 并重写后续节目/图层/词轴中的引用，避免覆盖原有文件。
3. **落盘与同步**：从 `media/` 解出缺失的资源写入本地 IndexedDB，并同步上传到服务端及联机终端。
4. **恢复服务端 HTML 托管**：读取 `html-services.json`，调用服务端发布接口重新挂载 `/h/<slug>/` 路径；若设置了 `servicePort`，同时尝试开启独立端口。若 `slug` 与当前服务端已有服务冲突，服务端会自动追加后缀并把更新后的 `serviceSlug` 回写到导入后的节目和输入源中。
5. **合并词轴、输入源、素材库与方案**：按规则合并至本地存储并重新生成 `Project` ID、`ProgramItem` ID 和 `deckGroupId`，避免覆盖当前已有方案。
