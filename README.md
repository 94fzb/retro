# Retro Software Runtime

在浏览器中运行 Java ME、MRP、NES 软件及支持的手机固件。宿主负责选择文件、显示操作界面、保存用户设置和配置网络服务。运行器接收软件字节和运行参数。各机型共用浏览器的 microSD、电量、LCD 和音频接口。

## 本地 Maven 开发

需要 JDK 17 或更新版本、Node.js 22.12 或更新版本及 npm。在此目录运行 `./mvnw install`（Windows 使用 `mvnw.cmd install`）。Maven 安装前端依赖、编译 TypeScript / Vite、运行内核测试，并将开发 JAR 安装到本机 Maven 仓库。内部坐标为 `com.hibegin:retro-software-runtime:0.0.1-SNAPSHOT`。

浏览器模块位于 JAR 中的 `META-INF/retro-runtime/browser/`。将该目录完整挂载到同源静态路径，保留 Worker、Wasm 和模块的相对位置。宿主从 `runtime.js` 导入 J2ME、MRP、NES 和设备接口，从 `firmware.js` 导入机型接口。JAR 包含这些接口的 TypeScript 源码、ARM 适配源码和第三方许可，以供集成开发使用。

## Nokia 5310 外壳与 LCDUI

`retro-software-runtime/nokia5310` 导出 React 组件 `Nokia5310`。将 LCD 作为 children 传入，宿主通过 `button(key)` 绑定物理按键。组件提供同一份机身图、屏幕开孔、键盘背光和触控热区。Java ME 与 RM-303 共用该组件，ZrLog 从 Maven 开发 JAR 读取相同的外壳资源。直接使用编译模块的宿主同时加载 `nokia5310.css`。

`retro-software-runtime/lcdui` 提供 `LcdDisplay` 与 `LcdUiCanvas`。JAR 所见的 Form、List、TextBox、Alert 状态以及命令回调由 VM 管理。LCDUI 在逻辑像素坐标绘制内容、整行焦点、标题和软键，触摸命中使用相同坐标。宿主可加载自己的字体样式表。5310 优先使用 Nokia Sans S40 和 RM-303 中文字形，开发试玩页通过同源的 `font-library/` 读取 soft.pxmux.com 上的公开字库，缺失时使用设备字体。开发服务也可通过本地 properties 的 `s40.fontDir` 指向插件的 `src/runtime/s40`，仅回环试玩页读取其中的字库。字库就绪后重新测量换行。屏幕按实际显示密度重绘，宿主可用 `renderScale` 传入清晰绘制倍率。进入文本编辑时借用浏览器输入法。MIDlet 自绘 Canvas 的像素缓冲在切换表单后可以继续使用。

## 网页示例

Maven 构建完成后运行 `java -jar target/retro-software-runtime-0.0.1-SNAPSHOT.jar`，服务监听 `0.0.0.0:6068`。本机可打开 `http://127.0.0.1:6068/`，同一局域网的设备可用服务器的局域网 IP 访问。如端口已占用，可在命令末尾指定其他端口。开发网页时也可以运行 `npm run dev`。

| 环境 | 随包可玩的示例 | 可以验证的能力 |
| --- | --- | --- |
| Java ME | Pocket Counter | 点「+1」，重开后从 RMS 读回计数 |
| MRP | 方块采集 | 用方向键或触屏移动，按确定加分、存档并播放 WAV |
| NES | 棋盘测试卡 | 手柄 A 变色、PCM 声音、保存和读取即时存档 |
| 手机固件 | Nokia 5310 XpressMusic 网络镜像 | 体验 S40 待机屏、数字键盘、开机声音和存储卡 |

在 Java ME 页点击「试玩《蹦球传说》AI 重绘版」即可体验重绘，也可以在「设置 → 图片效果」切换原始像素、xBR 和 AI 重绘。打开本地 JAR 时按同一规则匹配游戏版本。宿主向 `Renderer` 传入 `new RemoteHdImagePack(jarSha256, libraryURL)`，其中 `libraryURL` 是以斜杠结尾的素材目录 URL。选择 AI 重绘后按 JAR 的 SHA-256 下载对应的 `.bin`，校验并按需解码游戏使用的图片。缺包时使用 xBR。

开发 JAR 和 Vite 将 `hd-library/<sha256>.bin` 转发到 `https://soft.pxmux.com/attached/retro-hd/v1/`，并通过 `demos/bounce-tales.jar` 转发试玩用的游戏。静态托管试玩页时需配置这两个同源路径。

手机固件页还支持按机型导入文件。Nokia S40 支持 RM-303 的 MCU、PPM 和 IMAGE 三件套，可在局域网 HTTP、localhost 和 HTTPS 下启动。固件签名校验与虚拟芯片优先使用 Web Crypto，普通 HTTP 下按需加载软件实现。09.42 待机屏在原厂搜网或无服务时显示虚拟 SIM 的运营商，信号格跟随浏览器在线状态。屏幕下方标明模拟来源和固件测量值。浏览器硬件区可单独读取模拟 SIM、检查电量来源、试听提示音。

需要在开发电脑上一键启动已有原厂包时，可以在端口后传入一个 UTF-8 properties 文件。以 `rm303.1`、`rm303.2`、`rm303.3` 指向 MCU、PPM、IMAGE 的绝对路径。使用本机回环地址打开页面即可选择这些预设。本机预设和手动导入均可与网络镜像一起使用。

三个软件示例的源码分别在 `samples/counter/`、`samples/mrp/` 和 `test/nes-fixture.ts`。

## 共享 microSD

打开试玩页的「管理存储卡」，可以新建文件夹，导入、导出和删除文件。浏览器按站点在 IndexedDB 保存修改过的 32 KiB 块。RM-303 以 SD 扇区读写这张 256 MiB FAT16 卡，Java ME 通过 JSR-75 的 `file:///E:/` 或 `file:///MemoryCard/` 访问同一目录。容量受浏览器给该站点的可用配额约束。切换运行器或刷新管理目录可以看到其他入口保存的数据。

宿主调用 `J2meCore.load` 时传入 `sharedCardId`（JAR 的 SHA-256），即可使用同一张卡。首次访问会迁移旧版 16 MiB RM-303 卡；首次打开各 JAR 的文件接口时合并该应用的旧文件。遇到同名文件，将该应用的旧目录放入卡上的 `Java-<应用标识>` 文件夹。RMS 继续按应用保存。

S40 原厂浏览器访问互联网为当前缺项。试玩资源使用 `soft.pxmux.com` 的公开资源库，通过开发服务同源转发。Pages 部署待后续确定转发服务后处理。

## 网络固件包

试玩页默认选择 Nokia 5310 XpressMusic（RM-303 09.42）。点击「启动网络镜像」即可加载原厂固件。

浏览器先读取同源 `firmware-library/<model>.json`，点击启动后下载 `firmware-library/<sha256>.zip`。开发 JAR 和 Vite 服务将这两种请求转发至 `https://soft.pxmux.com/attached/retro-firmware/v1/`。静态托管 `site/` 时由宿主提供这个同源路径。纯静态页面也可手动导入固件文件。

同一机型共用一个可更新的清单，列出版本、ZIP 长度、SHA-256 和文件名。宿主下载，runtime 接收字节并校验解包，再将文件交给对应机型。示例维护工具先上传按内容哈希命名的 ZIP，回读确认后发布机型清单。以本机已登录的 `zrlogctl` 发布 5310 的命令如下。

```sh
python3 tools/firmware-package.py rm303 09.42 /path/to/rm303__09.42.mcusw /path/to/rm303__09.42.ppm_r /path/to/rm303__09.42.image_r_red --out /tmp/retro-firmware-library --publish
```

新版本复用相同的机型标识。省略 `--publish` 可只在指定目录生成 ZIP 和清单。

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
