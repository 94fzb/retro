# Retro Runtime

在浏览器中运行 Java ME、MRP、NES、部分 S60v3 原生应用、支持的手机固件和离线 HTML 游戏。Retro Runtime 提供核心接口、浏览器适配和可选默认界面。Playground 是使用这些接口的示例宿主，负责文件选择、站点资源、授权和样式。各平台实际接入范围见[代码资产与复用现状](docs/runtime-inventory.md)，验收进度见[持续改进目标](docs/runtime-goal.md)。

## 选择接入方式

| 入口 | 不使用界面框架时可调用的接口 |
| --- | --- |
| `runtime.js` | `inspectPackage` 读取应用信息，`createSoftwareController` 管理 Java ME、MRP、NES 的启动、暂停、重启和退出。已有会话的宿主可直接使用 `openSoftware` 或各平台的 Core |
| `symbian.js` | `inspectSymbian`、`testSymbian`、`runSymbian`、`runSymbianOnCanvas`，以及 S60 备份和依赖审计 |
| `firmware.js` | `runFirmware` 管理 RM-303 的调度、按键扫描和 Flash 生命周期，也可直接调用虚拟主板和外设 |
| `html.js` | `inspectHtml` 识别单文件和 ZIP，`openHtmlGame` 管理隔离环境、输入、存档、截图和退出 |

以上入口及其类型声明独立于 React。根入口还提供 `createHandsetEditor` 管理草稿、校验和一次性提交，`createTextBridge` 处理浏览器组合输入，`bindHandsetEditor(field, request, submit)` 可直接绑定宿主提供的专用 input 或 textarea。密码使用 input。暂停调用 `pause(true)`，恢复调用 `pause(false)`，更换请求前调用 `dispose()`。快捷键和软键共用确认与取消语义。

根入口还导出 `capturePlayerPng`、`recordPlayerVideo`、`playerDebugReport` 和 `createSaveTransfer`。采用默认 React 实现时，按需加载 `lcdui.js`、`player.js`、`nokia5310.js` 和对应的同名 CSS，使用宿主的 React 实例。可复用 `useSoftwarePlayback`、`useSoftwareInput`、`useSymbianInput`、`PlayerDebug`、`CaptureTools`、`SaveTransfer` 和 `PackageIcon`。宿主可注入样式、图标和站点授权文案。

从 `retro-software-runtime/symbian` 加载 [S60v3 兼容层](docs/symbian-s60v3.md)，在独立 Worker 中运行 SIS / SISX 里的原生程序。每个实例有 64 MiB 模拟 RAM，主线程堆仍受 EXE 声明限制。运行报告分别提供 [RAM 与主线程堆的用量和峰值](docs/symbian-s60v3.md#模拟内存)。

宿主调用 `openSoftware` 时省略 `httpBridge`，或调用 `testSymbian`、`runSymbian` 时省略 `network`，应用均离线运行。[Playground](../playground/README.md#应用联网) 的 Java ME、MRP 和 S60 共用「设置 → 运行设置 → 允许应用联网（HTTP）」开关。默认启用同源 HTTP 代理，关闭后三个平台的应用都离线运行。

通过 `createRuntimeSettings()` 创建公共设置。使用 `settings.update('network', {http: false})` 关闭联网，使用 `settings.update('device', {vibration: true})` 记住用户打开的「应用振动」。后者默认关闭，适用于 Java ME、MRP 和 S60，与按键触感独立。调用 `handsetAppAccess(platform, settings.getSnapshot(), policy)` 读取本次的 `httpBridge` 和 `vibration.enabled`。宿主提供同源 `policy.httpBridge` 和可选的 `policy.onlineByDefault`。只有宿主提供 `policy.appVibration: true` 且浏览器支持时才能启用振动。

React 宿主可从 `player` 入口使用 `HandsetAppSettings`，并给 `useSymbianPackage` 和 `openSoftware` 传入相同的 `settings` 和设备配置。S60 的代理地址放在 `network.httpBridge`，用 `session.beginRun(signal, metrics)` 读取一次启动选项。只接入网络的宿主仍可用 `handsetHttpAccess` 和 `HandsetNetworkSetting`。详见[基本权限控制](docs/handset-integration.md#基本权限控制)。

运行库根入口导出按平台划分的 `handsetMemory` 常量和 `MemoryUsage` 类型。各项容量及预算、组件索引和验收要求见[公共能力与新模拟器接入](docs/handset-integration.md)。

## 运行会话和性能统计

Java ME、MRP 和 NES 使用 `createSoftwareController()` 时，控制器已经管理运行会话。调用 `start(platform, source, host)` 后，通过 `subscribe(listener)` 和 `getSnapshot()` 获取状态和统计。退出用 `stop()`，再 `await controller.flushSaves()` 等待已排队的 Java ME 和 MRP 写入完成。React 的 `useSoftwarePlayback()` 提供同一控制器及当前状态。

自行管理底层播放器时，每个播放器创建一个 `createSessionController()`。在点击运行时调用 `start()` 得到本次的 `{signal, metrics}`。重新启动会取消上一次运行。宿主关闭播放器时调用 `stop()`。已有取消信号的宿主也可以单独调用 `createSessionMetrics(signal)`。通过 `metrics.subscribe(listener)` 订阅变化，`metrics.getSnapshot()` 读取当前快照，退出后仍可读取最后一份。

把这两个值传给 `openSoftware` 的宿主对象，或 `runFirmware` 的宿主对象。调用 `runSymbianOnCanvas` 时将 `signal` 作为第三个参数、`metrics` 放入最后一个选项对象。由宿主准备文件时在准备完成后调用 `metrics.loaded()`。Java ME 使用独立 LCDUI 表单时，在其真实绘制回调调用 `metrics.paint()`。低层 Core 接口保留原有时序。

React 宿主可直接使用 `player` 入口的 `usePlayerSession()`。将返回的 `metrics` 传给 `PlayerInstrument` 和 `PlayerDebug`，即可显示帧率和阶段耗时。指标的含义与验证方法见[运行调试的约定](docs/handset-integration.md#运行调试的约定)。

## 本地 Maven 开发

需要 JDK 17 或更新版本、Node.js 22.12 或更新版本及 npm。在仓库根目录运行 `./mvnw -pl runtime install`（Windows 使用 `mvnw.cmd -pl runtime install`）。Maven 编译浏览器模块、生成 TypeScript 类型声明并运行内核测试，再将开发 JAR 安装到本机 Maven 仓库。内部坐标为 `com.hibegin:retro-software-runtime:0.0.1-SNAPSHOT`。

浏览器模块位于 JAR 中的 `META-INF/retro-runtime/browser/`。将该目录完整挂载到同源静态路径，保留 Worker、Wasm、截图脚本和模块的相对位置。使用同一 JAR 的 `types/` 声明。JAR 也包含运行库源码、ARM 适配源码和第三方许可。

## 离线 HTML 游戏

只需根入口和 `html.js`。下面的例子接收用户选定的文件和一个有确定尺寸的容器。安装库可直接保存 `game`，其中含入口文本和按路径索引的 Blob。原文件的摘要决定存档归属。

```ts
import {sha256Hex} from 'retro-software-runtime';
import {checkHtmlPackageSize, inspectHtml, htmlViewport, openHtmlGame} from 'retro-software-runtime/html';

async function mountHtml(file: File, stage: HTMLElement) {
  checkHtmlPackageSize(file.size);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = await sha256Hex(bytes);
  const {game, name} = await inspectHtml(bytes, file.name);
  const frame = document.createElement('iframe');
  frame.title = name || file.name;
  stage.append(frame);
  const resize = () => {
    const {width, height, scale} = htmlViewport(game, stage.clientWidth, stage.clientHeight);
    frame.style.cssText = 'position:absolute;left:50%;top:50%;border:0;width:' + width +
      'px;height:' + height + 'px;transform:translate(-50%,-50%) scale(' + scale + ')';
  };
  const observer = new ResizeObserver(resize);
  resize();
  observer.observe(stage);
  const player = openHtmlGame(frame, {game, sha256, onError: console.error});
  return {player, async dispose() {
    observer.disconnect();
    player.stop();
    frame.remove();
    await player.flushSaves();
  }};
}
```

容器设 `position: relative; overflow: hidden`。在 `onReady` 后调用 `focus()`，虚拟键用 `input('ArrowUp', true)` 和 `input('ArrowUp', false)` 成对发送。触摸由游戏直接处理。`pause()`、`resume()` 和 `restart()` 复用当前宿主元素。`await player.capture()` 返回 `{blob, width, height}`，`player.backup(name)` 返回 JSON Blob。`await player.restore(file)` 校验、写入并重新启动，下一次可操作时再收到 `onReady`。

将空 iframe 交给运行库配置双层 `srcdoc`、`sandbox="allow-scripts"` 和离线 CSP。禁止把同源游戏附件 URL 赋给 `src`，也不要添加 `allow-same-origin`。宿主的 HTTP 代理不向游戏开放。隔离无法限制游戏脚本的 CPU 消耗，入库前仍需检查来源、许可和实际运行行为。DOM 截图按需加载同源 `assets/domRenderer-*.js`，部分 CSS 和 WebGL 内容可能无法还原。详见[接入与验收约定](docs/handset-integration.md#html-沙箱和存档)。

## Nokia 5310 外壳与 LCDUI

`retro-software-runtime/nokia5310` 导出 React 组件 `Nokia5310`。将 LCD 作为 children 传入，宿主通过 `button(key)` 绑定物理按键。组件提供同一份机身图、屏幕开孔、键盘背光和触控热区。Java ME 与 RM-303 共用该组件，ZrLog 从 Maven 开发 JAR 读取相同的外壳资源。直接使用编译模块的宿主同时加载 `nokia5310.css`。

`retro-software-runtime/lcdui` 提供 `LcdDisplay` 与 `LcdUiCanvas`。JAR 所见的 Form、List、TextBox、Alert 状态以及命令回调由 VM 管理。LCDUI 在逻辑像素坐标绘制内容、整行焦点、标题和软键，触摸命中使用相同坐标。Java ME 与 MRP 使用浏览器本机字体执行 Canvas 测量和绘制，Java 等宽字请求使用 monospace。屏幕按实际显示密度重绘，宿主可用 `renderScale` 传入清晰绘制倍率。进入文本编辑时借用浏览器输入法。MIDlet 自绘 Canvas 的像素缓冲在切换表单后可以继续使用。

## 宿主应用

全屏键盘随 Maven JAR 中的 `player.js` 和 `player.css` 交付。React 宿主可以从 `retro-software-runtime/player` 导入 `PlayerInstrument`，加载 `retro-software-runtime/nokia5310.css` 和 `retro-software-runtime/player.css`，将游戏画布作为 children 传入。组件管理全屏切换、横竖屏布局、方向键滑入和多点触控。宿主通过 `send(key, down)` 接收物理键名，通过 `playerKeyCode(platform, key)` 取得 Java ME、MRP 或 NES 键码。传入 `jarSha256` 后，组件会为已识别的《蹦球传说》版本显示「跳跃／变身」，其他 JAR 使用通用 OK 键。宿主可用 `gameActions` 覆盖动作配置，通过 `gameKeyVibration` 传入触感偏好。

使用自定义界面的宿主可以单独导入 `useKeyContacts` 和 `PlayerKeys`，也可以直接使用底层全屏接口。

共享播放器默认接受标准 Gamepad。Java ME、MRP、NES 宿主可将当前程序字节的 SHA-256 传入 `softwareId`，通过 `renderSettings` 返回的 `controls.keyboard` 查看或修改键位。映射按当前站点和程序内容保留。参见[手柄与键盘映射](docs/gamepad.md)。

宿主在按钮点击时调用 `createFullscreenController(playerElement, onChange).enter()`。回调收到 `native`（浏览器全屏）、`page`（由宿主样式铺满当前页面）或 `off`。退出按钮调用同一实例的 `exit()`，卸载时调用 `dispose()`。宿主按可用空间排列屏幕和触控键，保留同一份画布与运行会话。MIDP 的 `Canvas.setFullScreenMode` 单独控制手机 LCD 内的可用区域。

`createPhoneKeyMap()` 返回将 `KeyboardEvent.key` 转成手机物理键名的函数。Enter 对应中键，Q/F1 对应左软键，E/F2/Backspace 对应右软键。软键执行屏幕当时标注的命令。宿主可传入覆盖项，例如 `createPhoneKeyMap({a: 'SoftLeft', q: null})`，并自行处理输入框和浏览器快捷键。

[项目主页](../homepage/README.md) 以静态文件介绍运行库并链接到官方 Playground。[Playground](../playground/README.md) 提供在线试玩、硬件验证和同源资源转发，用户也可自行部署同一份可执行 JAR。运行 `./mvnw clean package` 可构建 runtime 与 Playground。Playground 和 ZrLog 插件通过 Maven 引用运行库。

## 安装包与应用信息

浏览器从 `runtime.js` 导入以下方法。检查安装包不会启动来宾程序。SIS/SISX 交给可取消的 Worker 处理，读取本地文件无需上传。

```ts
import {inspectPackage, selectApplication, getPackageThumbnail} from 'retro-software-runtime';

const info = await inspectPackage(file, {signal});
const application = selectApplication(info, selectedEntry);
const title = application?.name || info.name || file.name;
const icon = getPackageThumbnail(info, selectedEntry);
```

`packagePlatform` 识别扩展名，返回 `j2me`、`mrp`、`nes` 或 `s60`。也可以显式传 `platform`。有解析结果时用 `getPackageInfo`，避免重新解包。运行时将 `SoftwareHost.includePackageInfo` 设为 `true`，即可在 `ready` 的第三个参数中收到 `packageInfo`。

`PackageInfo` 分开记录包名、发布者、版本、标识、应用列表和主入口。多 MIDlet 按清单编号排序，MRP 与虚拟机共用入口选择，NES 只报告 Mapper 和电池标记。S60 区分安装包 UID、注册应用 UID、可执行文件列表与实际应用列表。指定辅助程序时不会继承其他应用的图标。应用标识不能替代存档键。

### 软件图标

`getPackageThumbnail(info, entry?)` 只取包内图标，默认选择主入口，返回 `Blob | null`。没有可提取的图标时返回 `null`，不加入站点封面或平台标识。S60 的 MIF 和 MBM 需转换为可解码的受限 SVG 或 PNG，无法保证与容器中的原始字节相同。

S60 详情可将 `inspectSymbian` 返回的 `SymbianInfo` 传给 `runtime.js` 的 `symbianDetailFields(info, entry?)`，得到可独立展示的字段名和值。可选信息包括安装和资源语言、打包和程序构建日期、处理器、证书期限、签名数量、依赖、平台和屏幕条件。安装语言与界面语言可能不同。日期仅供查证发行时间，签名信息未验签。安装分支中的屏幕条件仍需用实机或模拟器验收。独立安装的应用不共享 DLL。

从 `runtime.js` 导入 `getPackageIcon`，传入 `PackageInfo`、`inspectSymbian`、`readJar`、`readMrp` 或 `inspectRom` 的结果。返回值为可存入 IndexedDB 的 `Blob`，缺少图标时返回 `undefined`。S60 根据应用注册文件、语言和图标路径选择资源，重建受限 SVG 或带掩码的 MBM 位图。直接显示时用 img 和对象 URL，切换图标或卸载时释放 URL。默认 `PackageIcon` 组件管理该生命周期和解码失败回退。

```ts
const icon = getPackageIcon(await readMrp(bytes));
const cover = getPackageIcon(inspectRom(romBytes), thumbnailBytes);
const delayedCover = getPackageIcon(undefined, thumbnailBytes);
```

Java ME 依次读取清单中的 `MIDlet-Icon` 和首个 MIDlet 的图标。iNES 没有标准图标字段。MRP 优先使用 `icon_logo`、`app_icon`、`appicon`、`icon`、`ico` 或与当前 AppID 对应的图片，再尝试包内封面和标题画面。支持根目录及 `res/`、`images/`、`icons/`，忽略文件名大小写。第二个参数可提供备用缩略图。

PNG、GIF、JPEG 会检查文件头和结束标记，并限制在 256 KiB 以内、宽高各不超过 512 像素。部分 MRP 使用 RGB565 裸位图、调色板图片和分块封面。对这些资源，运行库在校验尺寸和数据布局后生成长边不超过 96 像素的 PNG。打包器会移除部分 BMP 的宽高，已核实的尺寸和拼接顺序见 [MRP 图片读取](src/core/mrp/artwork.ts)。新增规则时请核对原图，避免把共用启动画面或按钮合图当作软件图标。宿主应在图片解码失败时回退到站内图或平台标识。

## 软件身份与存档

宿主从 `runtime.js` 导入 `sha256Hex`、`saveKey` 和 `saveBackups`。传入实际运行的软件字节，得到小写 SHA-256。改名不影响进度，不同内容分别保存。以下约定沿用旧版 IndexedDB 的 `retro-software` 数据库和 `saves` 对象仓库，无需迁移。

| 数据 | saveKey 的第一个参数 | 存储键 | v1 备份格式 | 载荷字段 |
| --- | --- | --- | --- | --- |
| Java ME RMS | `j2me` | `<hash>` | `retro-software-rms` | `stores` |
| MRP 私有文件 | `mrp` | `mrp:<hash>` | `retro-software-mrp` | `data` |
| NES 即时存档 | `nes:state` | `nes:state:<hash>` | `retro-nes-state` | `snapshot` |
| NES 电池存档 | `nes:battery` | `nes:battery:<hash>` | 单独保存 | 无 |

备份对象包含 `format`、`version`、`sha256`、`name` 和对应的载荷。下例演示 Java ME 备份往返校验。

```ts
const hash = await sha256Hex(jarBytes);
const key = saveKey('j2me', hash);
const stores = await loadSave<Parameters<typeof saveBackups.j2me.create>[2]>(key);
const backup = saveBackups.j2me.create(hash, fileName, stores);
const restored = saveBackups.j2me.read(hash, JSON.parse(JSON.stringify(backup)));
```

`create` 和 `read` 不写入存储。`read` 使用宿主根据当前软件计算的哈希，先检查格式、版本和归属，再校验内容。NES 由 `NesCore.restore` 结合当前卡带进一步检查快照。NES 宿主用 `saveNesData`、`loadNesData` 顺序读写，传入 `state` 或 `battery` 和原始哈希，避免重复添加前缀。

Java ME、MRP 退出后，可用 `softwareSaveTransfer(platform, hash, name)` 取得 `read(signal)` 和 `restore(file, signal)`，其中 `platform` 取 `'java'` 或 `'mrp'`。将这两个操作交给 `createSaveTransfer` 管理导出和确认导入，或展开到 React `SaveTransfer`。需要在运行中选取备份的宿主可先通过 `saveBackups.j2me.readFile(hash, file)` 或 `saveBackups.mrp.readFile(hash, file)` 校验，成功后停止旧程序、等待写盘、覆盖对应记录并重启。导出用相同对象的 `blob(hash, name, data)`。

`html.js` 单独管理 `html:<hash>:storage`，重开时恢复 localStorage 与 sessionStorage。`retro-html-storage` v1 备份仅携带 localStorage 和元数据，卸载用 `deleteHtmlSave('html:' + hash)`。备份文件可包含个人信息，应当按用户操作在本机保存。

各站点的 IndexedDB 相互隔离。跨站迁移由宿主显式传递备份，导入前应完成校验并等待旧会话写入结束。应用备份不包含共享 microSD、设备偏好或固件数据。

NES 有三个即时存档槽位，槽位 1 沿用原存档键。电池存档仍按卡带共享。新宿主可通过 [NES 存档接口](docs/nes-saves.md) 读取存档时间和状态。

在 `runtime` 目录执行 `npm test` 检查旧备份格式、存储事务和读档恢复。安装 Chrome 的开发机可在 `npm run build` 后执行 `npx playwright test test/browser` 验证浏览器存储和打包后的 Worker。

## 共享 microSD

打开试玩页的「管理存储卡」，可以新建文件夹，导入、导出和删除文件。浏览器按站点在 IndexedDB 保存修改过的 32 KiB 块。RM-303 以 SD 扇区读写这张 256 MiB FAT16 卡，Java ME 通过 JSR-75 的 `file:///E:/` 或 `file:///MemoryCard/` 访问同一目录。容量受浏览器给该站点的可用配额约束。切换运行器或刷新管理目录可以看到其他入口保存的数据。

宿主调用 `J2meCore.load` 时传入 `sharedCardId`（JAR 的 SHA-256），即可使用同一张卡。首次访问会迁移旧版 16 MiB RM-303 卡；首次打开各 JAR 的文件接口时合并该应用的旧文件。遇到同名文件，将该应用的旧目录放入卡上的 `Java-<应用标识>` 文件夹。RMS 继续按应用保存。

试玩台的存储卡管理器通过 `exportCardFile` 读取用户选择的 JAR、MRP、NES、SIS 和 SISX，随后复用本地文件加载流程。宿主按文件内容选择进度。此功能不会把卡挂载成 MRP 私有盘，也不会改变 S40 原厂程序的安装行为。

S60v3 需单独授权本次挂载 E 盘。正常退出后提交卡的变更，保留原独立盘数据。私有存档沿用 `symbian:<hash>:<sid>` 和可选组件后缀，使用 [S60 专用导入导出接口](docs/symbian-s60v3.md#浏览器接口)处理 `retro-software-symbian` v1 备份。

## S40 已知缺项

- **RM-303 基带网络注册与信号强度模拟（暂缓）**。09.42 固件已能从虚拟 SIM 读取运营商名称「Retro 网络」，网络服务仍报告「正在搜网」，信号强度为 0%。
- S40 原厂浏览器访问互联网暂缓实现。

## 许可

本项目原创代码采用 Apache-2.0。HTML 截图使用 html2canvas 1.4.1 及其 MIT 依赖，分发时保留 [licenses/browser](licenses/browser/) 中的声明。应用、游戏及其素材按各自授权处理。其他组件及许可见 [NOTICE](NOTICE) 和 [THIRD_PARTY.md](THIRD_PARTY.md)。

## 浏览器设置入口

宿主从 `runtime.js` 导入 `createRuntimeSettings`。每个运行器使用一个设置实例，页面按钮调用 `settings.open()`。自定义面板通过 `getSnapshot()` 读取当前值，用 `update(group, patch)` 修改，用 `subscribe(listener)` 监听变更并取得取消订阅函数。偏好保存在当前站点的 localStorage。

```ts
const settings = createRuntimeSettings({
  onOpen: (store, section) => openHostPanel(store, section),
});
const player = mountRuntime(container, { settings, showSettingsButton: false });
settingsButton.onclick = () => player.settings.open('display');
```

此例中的 `mountRuntime` 来自 ZrLog 插件，`openHostPanel` 由宿主实现。省略 `onOpen` 时由默认面板响应打开请求。Java 与 MRP 在运行时应用显示和声音偏好，默认分辨率在下次启动生效。

`phoneResolutions.j2me` 和 `phoneResolutions.mrp` 列出两类软件可选的逻辑分辨率，包含 128×160、176×208、176×220、240×320。选项代表可配置的画布大小，旧软件可能自行假设固定尺寸。Java 机型可通过 `settings.update('j2me',{profile:'nokia'})` 显式选择，使用 `auto` 恢复自动判断。

NES 主机可直接将 Canvas 和素材包传给 `NesCore.load`。参见[高清图块与存档兼容](docs/nes-hd.md)。
