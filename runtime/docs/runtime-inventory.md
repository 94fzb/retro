# Retro Runtime 代码资产与复用现状

盘点日期为 2026-12-30。范围包括本地开发树的运行库、Playground 接入代码和 ZrLog 百宝箱集成。当前交付范围和浏览器验证见[持续改进目标](runtime-goal.md)。

**交付边界**　设备策略、播放与存储行为在 Runtime，React 界面按需选用。Playground 验收五个主播放器。百宝箱接 Java ME、MRP、NES、S60 和单独隔离的 HTML。接口选择与验收方法见[公共能力与新模拟器接入](handset-integration.md)。

## 待接入清单

按[五项工作](runtime-goal.md#五项工作的验收状态)逐条跟踪。“已通过”仅限该行所列环境和场景。soft.pxmux.com 直达百宝箱为 0.4.121。0.4.122 仅在本地验收。

| 工作 | 能力 | 状态 | 验证与边界 |
| --- | --- | --- | --- |
| 设备状态 | HTTP、应用振动、浏览器电量、声音、共享卡 | 已通过 | [策略测试](../test/handset-access.test.ts)覆盖平台、宿主、偏好、单次选项；[会话测试](../test/software-session.test.ts)覆盖实际传给 Worker 的参数、释放和重开 |
| 设备状态 | 免打扰和按次授权 | 已通过 | 普通启动、模拟设备与私有盘免询问。S60 手动挂卡只生效一次，撤销后不能继承。选包不代表挂卡 |
| 设备接入 | Java ME 应用振动 | 已通过 | [MIDP 与 Nokia](../test/java-vibration.test.ts)验证应答、暂停、取消。浏览器接口模拟，实体马达待验 |
| 设备接入 | 电量 | 已通过 | Java 的 `com.nokia.mid.batterylevel`、S60 电话服务和 S40 ADC 共用浏览器电池与模拟回退。诊断只记来源。NES 电池存档独立 |
| 设备接入 | MRP 电量 | 缺接口依据 | 已查 vmrp、SDK、两版 SKYENGINE 文档中的 79 个 mr_plat 和 102 个 mr_platEx 编号，以及 145 个去重包。未找到可靠调用号或返回结构。mr_getUserInfo 的 12 个备用字节保持原样，不采集宿主电量 |
| 设备接入 | 高清素材 | 已通过 | Java、NES 和 S60 保留各自匹配方式。[MRP 相册](../../playground/test/mrp-hd.mjs)验证本地素材逐包授权、替换和恢复 |
| 设备接入 | 共享卡与私有存档 | 已通过 | [稀疏块](../test/shared-card.test.ts)、[并发导入](../test/browser/card-memory.mjs)、[S60 挂载和回滚](../../playground/test/s60-card.mjs)、Java 私有目录和旧键读回 |
| 设备接入 | 真机内存峰值 | 待实机 | Chrome 触屏模拟验证空卡双快照。仍需移动设备对照挂卡与不挂卡的进程峰值 |
| 设备接入 | 声音、指令和内存诊断 | 已通过 | 音频策略、上下文、静音、释放与后台恢复分开检查。Java 累计分配、MRP 堆与 S60 RAM 分开计量。Java 与 S60 的 `cardMountBytes` 只计挂载时卡镜像实际分配的缓冲区，不代表进程内存峰值 |
| 设备接入 | HTTP | 部分通过 | Java、MRP 通过同源 Worker 和本地代理。S60 ESock 已验转发、离线与失败分类。UC 8.5 和 9.2 原包通过[本地 WML 导航](../../playground/test/s60-uc-wap.mjs)，UC 9.2 的中转 POST 在测试中拦截。高层 HTTP 已验三版 QQ 的本地请求与响应回调。公网网页、通用 TCP/TLS 未验通 |
| 设备接入 | S60 阅读与持久化 | 已通过 | [AlternateReader 1.08(3)](../../playground/test/s60-reader.mjs) 验证按次挂卡、两页 PDF 文本渲染、滚动、翻页、正常退出、刷新并重新挂卡后恢复第二页 |
| 设备接入 | S60 多媒体 | 已通过 | [OggPlay 1.72.1](../../playground/test/s60-oggplay.mjs) 原包从 E 盘扫描、保存曲库、退出重开、选曲、解码、暂停和恢复。16 秒 Vorbis 合成脉冲实测 PCM16 与 Web Audio 输出。4 秒短样本恢复可能跳曲，其他格式和实体扬声器待验 |
| 通用交互 | 显示与输入 | 已通过 | 屏幕倍率、字体、清晰绘制联动、输入法、按键捕获、手柄路由与全屏复用 Runtime。设备扫描码和事件顺序由各平台适配 |
| 通用交互 | 播放、退出、诊断、备份 | 已通过 | [无框架控制器](../src/platform/player/software-controller.ts)负责 Java ME、MRP、NES 的暂停、重启、快进、槽位和忙碌状态。S60 共用[启动与诊断](../src/platform/player/useSymbianPlayback.ts) |
| 通用交互 | 截图和录屏 | 已通过 | [显式图层](../src/platform/player/capture.ts)可独立传入，兼容原 DOM 界面。实测 PNG 和静音录屏 |
| HTML 运行库 | 包、沙箱、输入、存档和截图 | 已通过 | [独立入口](../src/html.ts)接入百宝箱，验证单文件与嵌套 ZIP、外部资源阻断、键盘触控、旧库重装去重、导入、重开和卸载 |
| 百宝箱 | S60 安装和运行 | 已通过 | 本地与同源 SIS/SISX、入口、图标、调试、备份、删除和重装。QQ 2012 本地实测退出与重开，未测试登录。线上 UC 9.2 验证安装、刷新后重开及向导操作 |
| 百宝箱 | 原平台迁移 | 已通过 | Java ME、MRP、NES 已接公共会话、设置、输入、诊断和截图。Java 异常终止松键已补回归。单款软件的兼容性另行跟踪 |
| 百宝箱 | S60 详情、截图和旧库 | 本地通过 | 0.4.122 在 320 像素下复核微信、Jbak 和 PyS60 详情，保留原始安装包和日期。QQ 2012 首帧后可导出 LCD PNG |
| 原包兼容 | 第一批应用与游戏 | 进行中 | [65 个原包](s60-batch.md)中本地 guest 版有 28 个首次显示原程序画面，另 2 个重开才显示，剔除两张错误页。12 款游戏已进局、操作、正常退出和重开，含《都市赛车 2》左右转向、两款棋类恢复棋盘和《3D 兄弟连》百宝箱刷新继续。Anyview 和 QQ 阅读挂卡读中文 TXT、翻页及恢复，有道手机词典离线查词并重开。酷狗通过曲库扫描，UCPlayer 通过文件菜单，两者播放均待验。首屏前有 15 包仍受 DLL 调用阻塞 |
| 共享实现 | 压缩包与字符编码 | 本地通过 | Java ME 的 JAR 和 S60 EZIP 共用 [ZIP 解包与校验](../src/core/handset/archive.ts)，保留 JAR 导出。MRP 和 S60 CHARCONV 复用 [GBK 编码](../src/core/handset/gbk.ts)。两平台共用旧应用的 [MD5 校验](../src/core/handset/md5.ts)，保留 [MRP 导出](../src/core/mrp/md5.ts)。S60 单独适配描述符、文件位置与错误码 |
| 发布 | 生产版本 | 已发布 | [百宝箱 0.4.121](runtime-goal.md#2026-12-29-线上百宝箱-04121) 已核对直达入口、首页进入的静态页和文章试玩加载的运行库。静态页面仍引用旧引导版本号 |

实际应用兼容另行跟踪。UC 的直连 WML 与依赖原中转服务的公网访问分别验收。手机 QQ 的短信和蓝牙预览不会对外发送。S60 仍缺部分 Avkon 控件、复杂编辑、图像解码与 OpenGL ES，详见[按场景列出的限制](symbian-s60v3.md#模拟器能力边界)。

## 代码规模和归属（会话改造前的快照）

统计 `runtime/src` 和 `runtime/native` 中的 TS、TSX、Rust 和 CSS，包含类型声明、注释和空行。排除第三方目录、二进制、素材、构建产物和测试。按物理目录归类，文件所在目录不能直接用来计算复用率。

| 代码位置 | 文件数 | 行数 | 主要职责 |
| --- | ---: | ---: | --- |
| [core/handset](../src/core/handset/) | 23 | 1,545 | ARM、堆、时钟、设备协议、文字、像素与网络解析 |
| [platform/handset](../src/platform/handset/) 和 [platform/player](../src/platform/player/) | 53 | 4,072 | 屏幕、手机壳、按键、设置、存储卡、浏览器设备和会话工具 |
| [platform](../src/platform/) 直属文件及 [src](../src/) 和 [core](../src/core/) 入口 | 47 | 4,191 | 对外导出、平台适配、音视频、渲染、存档、图标和摘要 |
| [core/j2me](../src/core/j2me/) | 44 | 5,320 | TypeScript JVM、MIDP、LCDUI、RMS、JSR 接口 |
| [core/mrp](../src/core/mrp/) | 36 | 4,196 | MRP 包、原生 SDK 与脚本、私有文件、图形 |
| [core/nes](../src/core/nes/) | 5 | 390 | 卡带解析、帧循环和硬件适配，另依赖下列 JSNES 代码 |
| [core/symbian](../src/core/symbian/) | 82 | 17,252 | SIS、E32、加载链接、DLL 服务、线程、Avkon、文件与通信 |
| [core/s40](../src/core/s40/)、[rm303](../src/core/rm303/) 和 [mt6225](../src/core/mt6225/) | 80 | 7,218 | 固件、主板、外设和机型验证 |
| [native/mrp-arm](../native/mrp-arm/src/) 和 [native/rm303-arm](../native/rm303-arm/src/) | 8 | 2,061 | 两套 Rust/Wasm 执行后端 |
| **合计** | **378** | **46,245** | |

另有 [vendor](../src/vendor/) 下的 JSNES、TinySynth 和类型等 37 个代码文件，11,763 行。[第三方清单](../THIRD_PARTY.md)还记录 FatFs、xBR、XML 解析等外部依赖。Playground 的 [web](../../playground/web/) 有 33 个 TS、TSX 和 CSS 文件，2,470 行。两部分均未计入上表。

**版本管理现状**　开发树基于 `14b442b`。上轮已部署的 Playground 快照 `d0c8a08` 已在本地分支 `release/playground-s60-16bacea4` 保全。本轮工作树含未提交的改进，不能从远端主分支复现。

## 五个主播放器的实际接入

以 [Playground 平台目录](../../web/shared/catalog.ts) 为范围。表中的“选包”仅表示管理器能从卡中取出文件启动。挂载后，程序才能访问共享卡上的其他内容。

| 能力 | Java ME | MRP | NES | S60v3 | S40 固件 RM-303 |
| --- | --- | --- | --- | --- | --- |
| 执行 | TS JVM | 应用级 ARM / 脚本 | JSNES | 应用级 ARM + 系统服务 | 板级 ARM |
| 启动入口 | openSoftware / J2meCore | openSoftware / MrpCore | openSoftware / NesCore | runSymbianOnCanvas / runSymbian | runFirmware |
| 调度 | Worker 自适应分片 | Worker 回调与预算 | Worker 帧循环 | Worker 逐帧应答 | 主线程分片 |
| 文字与编辑 | 浏览器字体、LCDUI | 浏览器字体、公共编辑器 | 卡带像素 | 浏览器字体、公共编辑器 | 固件 LCD 像素 |
| 高清包 | 已接 | 已接，本地按文件开启 | 已接，按瓦片匹配 | 已接，本地包可选 | 原厂画面 |
| 音频 | AudioEngine | AudioEngine | NesAudio / PCM | AudioEngine | 音调及解码音频，接公共音量 |
| 应用振动 | MIDP、Nokia 接公共开关 | 公共开关 | 不适用 | 公共开关 | 未接宿主马达 |
| 共享卡 | JSR-75 按需打开 | 选包，程序盘私有 | 选包 | 单次授权挂载 E 盘 | 扇区读写 |
| 进度 | RMS | 私有文件 | 电池数据、三个快照槽 | 私有卷，正常退出提交 | 固件 Flash |
| HTTP | 共享代理，默认开启 | 共享代理，默认开启 | 未接 | ESock 经共享代理，默认开启 | 原厂浏览器未接 |
| SIM | 虚拟配置 | 虚拟配置 | 不适用 | 虚拟配置 | 模拟卡协议 |
| 电量 | Nokia 百分比 | 未确认 ABI | 不适用 | 电量和充电状态，缺省用模拟值 | 电量映射至 ADC |
| 诊断重点 | 字节码、累计分配、MIDlet | ARM 指令、应用堆 | 卡带、映射器 | 启动指令、内存、DLL | 指令、LCD 和网络状态 |

实际入口可查 [openSoftware](../src/platform/software-session.ts)、[S60 运行接口](../src/symbian.ts)、[Symbian Worker](../src/core/symbian/symbian-worker.ts) 和 [runFirmware](../src/platform/firmware-session.ts)。[MT6225](mt6225.md) 有固件验证和设备实验接口，未列为第六个完整试玩入口。

## 已经共用，新增平台优先接入

| 公共资产 | 实际复用范围和边界 |
| --- | --- |
| [PlayerInstrument](../src/platform/player/PlayerInstrument.tsx)、[Controls](../src/platform/player/Controls.tsx)、[LCD 倍率](../src/platform/handset/lcd-scale.ts) | 五个主播放器共用外壳容器、键盘、虚拟键、手柄和全屏。按键扫描码、触摸能力、画面生成按平台实现。 |
| [字体](../src/core/handset/font.ts)、[绘制回放](../src/core/handset/drawing-replay.ts)、[输入桥](../src/platform/handset/text-bridge.ts) | Java、MRP、S60 复用浏览器文字能力。Java 的 LCDUI 与 MRP、S60 的 [LcdTextEditor](../src/platform/handset/LcdTextEditor.tsx) 共用输入处理。MRP、S60 还共用文字背景还原、裁剪与部分位图转换。 |
| [ArmCpu](../src/core/handset/arm.ts)、[循环翻译](../src/core/handset/arm-loops.ts)、[批量服务](../src/core/handset/arm-services.ts)、[Heap](../src/core/handset/heap.ts) | MRP、S60 通过[同一加载器](../src/platform/handset/arm-wasm.ts)使用 `core/mrp/arm.wasm`，独立分配实例和堆。固件使用另一套板级 Wasm，处理总线、MMU、中断和外设。 |
| [内存配置](../src/core/handset/memory.ts)和[时钟](../src/core/handset/clock.ts) | S60 为 64 MiB，MRP 为 8 + 2 MiB，RM-303 为 32 MiB。Java 的 256 MiB 指累计分配预算。Java、MRP、S60 复用基础时钟，暂停和调度细节有差异。 |
| [存档读写](../src/platform/storage.ts)、[备份格式](../src/platform/save-format.ts)、[共享卡](../src/platform/handset/shared-card.ts) | 四个软件平台复用 IndexedDB 存档底层和版本校验。共享卡按站点隔离，有版本冲突检测和 32 KiB 脏块写入。共享卡、私有存档与固件 Flash 分开保存。 |
| [网络报文](../src/core/handset/http-wire.ts)、[浏览器转发](../src/platform/http.ts)、[音频引擎](../src/platform/audio.ts)、[虚拟 SIM](../src/core/handset/sim-profile.json) | Java、MRP、S60 已有共同实现。网络可用性还取决于宿主授权和服务端配置。模拟运营商信息、基带注册与真实联网是三个不同状态。 |
| [应用信息](../src/core/package-info.ts)、[图标](../src/core/package-icon.ts)、[摘要](../src/core/sha256.ts)、[高清素材库](../src/platform/remote-hd-image-pack.ts) | 四种软件包共享 `inspectPackage` 和 `getPackageInfo`。图标可以缺省，NES 兼容外部封面。素材包按软件版本查找，位图和瓦片的匹配方式各自保留。 |

[S60 包检查](../src/core/symbian/package-info.ts) 根据当前安装分支、注册 UID、EXE、语言和图标路径取出应用信息。图标读取支持受限 MIF 矢量图和 MBM 掩码。[待机页](../../playground/web/SymbianPlayer.tsx) 按所选程序显示注册名和图标，缺图时使用平台图。辅助 EXE 保留在候选列表中，单独选择不会沿用主应用的图标。

## 接口边界和剩余工作

### 1. 运行会话与性能诊断

- 五个主播放器共用 [会话控制和统计](../src/platform/player/session-metrics.ts)、[帧率显示](../src/platform/player/PlayerSession.tsx) 与[调试窗口](../src/platform/player/PlayerDebug.tsx)。`openSoftware` 对 Java ME、MRP、NES 均等到 Worker 确认就绪。直接使用低层 Java Core 的宿主仍需等待就绪消息。
- [S60](../src/symbian.ts) 使用 [FrameSession](../src/platform/handset/frame-session.ts) 和 [WorkerWatchdog](../src/platform/handset/worker-watchdog.ts) 保留逐帧应答和前台预算。MRP、NES 启动分别使用 20 秒、15 秒定时器。固件由 Runtime 驱动 `runSlice`。
- 可按文件就绪、内核就绪、首帧和输入就绪排查延迟。文件准备可能同时包含读取、校验和解包。Java 字节码、MRP 与 S60 的 ARM 指令、固件取指各自计数，无法据此判定真机降频。

### 2. 设备能力与基本设置

- `RuntimeCore.capabilities` 声明持久化、快照和指针。[handsetAppAccess](../src/platform/handset/settings.ts) 判断 HTTP、应用振动、电池、声音与共享卡。应用振动默认关闭，手柄或虚拟按键的触感独立。声音允许输出后仍需浏览器解锁音频上下文。
- [MIDP 和 Nokia 接口](../src/core/j2me/midp.ts)通过[公共振动桥](../src/core/handset/vibration.ts)与 MRP 共用应答、超时和取消机制。电量可对照 [S60 电话服务](../src/core/symbian/telephony.ts)和 [RM-303 外设](../src/core/rm303/cbus.ts)。只在平台本身提供相应功能时才需要转换为公共设备请求。
- Java ME、MRP 和 S60 共用一个 [Playground 联网开关](../../playground/README.md#应用联网)。浏览器保存选择，应用启动时生效。[openSoftware](../src/platform/software-session.ts) 省略 `httpBridge` 或 S60 SDK 省略 `network` 时仍离线。[Lambda 后端](../../playground/src/main/java/com/hibegin/retro/HandsetHttpBridge.java) 还需配置来源和目标白名单。ESock 与高层 `http.dll` 共用 HTTP 代理，未提供通用 TCP 和 TLS。
- Java 按需使用共享卡，S60 默认只使用私有盘，手动挂载共享卡只对一次启动生效。MRP 私有盘保留原有路径。若扩大联网范围，应一起核对程序能访问哪些文件。网络授权不能由读取 SIM 配置推导。

### 3. 宿主界面与数据提交

- [截图和无声录屏](../src/platform/player/capture.ts)、[调试](../src/platform/player/diagnostics.ts)、[存档交互](../src/platform/player/save-transfer.ts) 已有独立 API 和可选默认组件。宿主保留文案、样式、图标与授权。固件音调、解码音频和设备检测接入公共音量。
- Java、MRP 在运行库会话内排队写存档，退出后可[备份](../src/platform/software-backup.ts)。NES 有[独立队列和槽位](../src/platform/nes-storage.ts)。S60 按[软件摘要、SID、安装组件](../src/platform/symbian-save.ts)分区，退出码为 0 时才[提交共享卡和私有卷](../src/core/symbian/process.ts)。卸载只删除该包的私有存档。
- S60 的 [Open C 与 ESTLIB 文件流](../src/core/symbian/open-c-files.ts)共用虚拟文件服务和读写配额。本应用私有目录中的预装数据首次修改时另存副本。C 文件流和 C stat 可读回该副本，原始安装文件保持只读。POSIX 数字文件描述符仍只读。
- 百宝箱已登记 Java、MRP、NES、HTML 和 S60。HTML 的解包、沙箱、存储桥和 html2canvas 截图在 [Runtime](../src/platform/html/)。安装库、文章、市场和内容分发由站点负责。两个宿主复用 JAR 内的核心脚本和同源 Worker，防止二次打包将 Worker 内联为失去代理来源的 `data:` 地址。

### 4. 可以复核的工程问题

| 发现 | 复核方法和影响 |
| --- | --- |
| MRP 画面模式已对齐 | [设置与实际模式](../src/platform/handset/settings.ts) 使用 `effectiveImageMode`。本地 MRP 不继承其他包的高清授权，清晰绘制时从共享 `hd` 偏好回退至 xBR。手动选择高清后按当前包摘要匹配，查不到的图仍用原图。 |
| JAR 声明已补齐 | [声明检查](../tools/check-runtime-types.ts) 对 JAR 目录分别做核心零依赖、可选界面仅 React 的严格类型检查。构建检查 CSS 交付与脚本依赖，避免依赖宿主环境补齐私有模块。 |
| 共享卡内存与持久化 | [openSharedCard](../src/platform/handset/shared-card.ts) 按 32 KiB 分配和提交，排队后再修改时复制对应块。保留 256 MiB 逻辑容量。Chrome 实测两份空卡快照的外部缓冲区等存储增量由约 512 MiB 降至约 128 KiB。未测整机驻留内存。 |
| 两套 Wasm 来源已纳入构建 | [双产物检查](../tools/check-arm-cores.ts) 核对 Rust 源码、工具链、编译选项、产物摘要及导入函数，由 [Maven](../pom.xml) 的测试阶段执行。 |
| 接口归属和版本追溯 | 通用归档读取仍由 [j2me/jar](../src/core/j2me/jar.ts) 提供给[固件包](../src/core/handset/firmware-package.ts)。应用级 ARM 名称仍带 MRP。开发 JAR 使用 `0.0.1-SNAPSHOT`，单凭该版本无法分辨不同构建。应同时记录源码修订、Wasm 摘要、站点构建标识和部署包摘要。 |

## 建议推进顺序

1. **按原包失败点补接口。** 验证 S60 网络与多媒体。把高层 HTTP、旧服务可用性、用户能否打开网页分别记录。
2. **扩大设备验证。** 移动真机对照挂卡与不挂卡的进程峰值，验证 Safari 声音解锁、前后台恢复、按键和电量回退。MRP 电量等待明确 ABI。
3. **保留交付证据。** 复测独立宿主、试玩台和百宝箱，遵守各平台的事件顺序、软件身份、存档载荷和站点授权。
