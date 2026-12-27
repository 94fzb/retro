# Retro Runtime

在浏览器中运行 Java ME、MRP、NES 软件及支持的手机固件。宿主负责选择文件、显示操作界面、保存用户设置和配置网络服务。运行器接收软件字节和运行参数。各机型共用浏览器的 microSD、电量、LCD 和音频接口。

## 本地 Maven 开发

需要 JDK 17 或更新版本、Node.js 22.12 或更新版本及 npm。在仓库根目录运行 `./mvnw -pl runtime install`（Windows 使用 `mvnw.cmd -pl runtime install`）。Maven 编译浏览器模块、生成 TypeScript 类型声明并运行内核测试，再将开发 JAR 安装到本机 Maven 仓库。内部坐标为 `com.hibegin:retro-software-runtime:0.0.1-SNAPSHOT`。

浏览器模块位于 JAR 中的 `META-INF/retro-runtime/browser/`。将该目录完整挂载到同源静态路径，保留 Worker、Wasm 和模块的相对位置。宿主从 `runtime.js` 导入 J2ME、MRP、NES 和设备接口，从 `firmware.js` 导入机型接口，并从同一 JAR 的 `types/` 读取 TypeScript 类型声明。JAR 也包含运行库源码、ARM 适配源码和第三方许可。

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

## 软件图标

从 `runtime.js` 导入 `getPackageIcon`，传入 `readJar`、`readMrp` 或 `inspectRom` 的结果。返回值为可存入 IndexedDB 的 `Blob`，没有可用图标时返回 `undefined`。方法复用已解析的包，不启动软件，也不请求网络。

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

各站点的 IndexedDB 相互隔离。跨站迁移由宿主显式传递备份，导入前应完成校验并等待旧会话写入结束。应用备份不包含共享 microSD、设备偏好或固件数据。

NES 有三个即时存档槽位，槽位 1 沿用原存档键。电池存档仍按卡带共享。新宿主可通过 [NES 存档接口](docs/nes-saves.md) 读取存档时间和状态。

在 `runtime` 目录执行 `npm test` 检查旧备份格式、存储事务和读档恢复。安装 Chrome 的开发机可在 `npm run build` 后执行 `npx playwright test test/browser` 验证浏览器存储和打包后的 Worker。

## 共享 microSD

打开试玩页的「管理存储卡」，可以新建文件夹，导入、导出和删除文件。浏览器按站点在 IndexedDB 保存修改过的 32 KiB 块。RM-303 以 SD 扇区读写这张 256 MiB FAT16 卡，Java ME 通过 JSR-75 的 `file:///E:/` 或 `file:///MemoryCard/` 访问同一目录。容量受浏览器给该站点的可用配额约束。切换运行器或刷新管理目录可以看到其他入口保存的数据。

宿主调用 `J2meCore.load` 时传入 `sharedCardId`（JAR 的 SHA-256），即可使用同一张卡。首次访问会迁移旧版 16 MiB RM-303 卡；首次打开各 JAR 的文件接口时合并该应用的旧文件。遇到同名文件，将该应用的旧目录放入卡上的 `Java-<应用标识>` 文件夹。RMS 继续按应用保存。

试玩台的存储卡管理器通过 `exportCardFile` 读取用户选择的 JAR、MRP 和 NES 文件，随后复用本地文件加载流程。宿主按文件内容选择进度。此功能不会把卡挂载成 MRP 私有盘，也不会改变 S40 原厂程序的安装行为。

## S40 已知缺项

- **RM-303 基带网络注册与信号强度模拟（暂缓）**。09.42 固件已能从虚拟 SIM 读取运营商名称「Retro 网络」，网络服务仍报告「正在搜网」，信号强度为 0%。
- S40 原厂浏览器访问互联网暂缓实现。

## 许可

本项目原创代码采用 Apache-2.0。第三方组件及此前已有的许可声明见 [NOTICE](NOTICE) 和 [THIRD_PARTY.md](THIRD_PARTY.md)。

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
