# 公共能力与新模拟器接入

新增模拟器先查下表，给每项标明「直接复用」「需要适配」「暂未支持」或「不适用」，再设计平台接口。可独立复用的改进放回所属公共层，并验证已有调用方。S60v3 是一条实际接入路径，具体状态见 [S60v3 能力表](symbian-s60v3.md)。

## 代码放在哪一层

| 层级 | 职责 | 接入示例 |
| --- | --- | --- |
| [公共内核](../src/core/handset/) | 设备数据、时钟、内存边界、文字约束、绘制记录和协议解析 | 同一套 ARM 寄存器、内存访问和块分配供 MRP 与 S60 使用。设备实例、堆和计时状态分别创建 |
| [平台内核](../src/core/) | 解析软件包，转换系统调用、像素格式、事件顺序和错误码 | S60 处理 SIS、E32、DLL 序号、描述符、盘符、Avkon 和活动对象。MRP 保留原生空闲链表、资源解压校验和回调预算 |
| [浏览器适配](../src/platform/) | 将设备请求接入 Canvas、Web Audio、IndexedDB、Worker、存储卡和网络策略 | 由宿主显式传入能力，提供可释放的会话。忙循环、解压和大文件校验在 Worker 完成 |
| [可选默认 UI](../src/platform/handset/) 和 [播放器](../src/platform/player/) | 处理屏幕倍率、手机壳、按键、输入弹窗、中文输入法、全屏和偏好设置 | 用 `retro-software-runtime/lcdui`、`/player` 和运行库根入口，供不同宿主复用 |
| [Playground 宿主](../../playground/web/) | 选择文件和演示、展示权限和错误、接入运行器、浏览器验收 | 演示卡、本地文件、存储卡入口共用交互与设置。ZrLog 的文章、分类和安装库留在插件侧 |

平台内核只接收已授权的设备对象或回调。浏览器适配由运行库实现，业务地址和账号留在宿主侧。新设备优先提供可注入的小接口，让无界面测试、仅检查软件包和交互运行分别只打开所需设备。

每次接入前主动核对已有调用方。先在 `runtime.js`、`symbian.js`、`firmware.js` 或 `html.js` 提供独立的状态、事件和控制接口。四个核心入口及其声明均独立于 React、Ant Design 和 Playground。`lcdui.js`、`player.js`、`nokia5310.js` 提供可选的 React 实现及同名 CSS。共享行为留在运行库，宿主注入样式、站点资源和权限。构建检查最终模块的静态和动态依赖，另用[独立浏览器宿主](../test/browser/standalone.mjs)验证 JAR。

## 按能力查入口

| 能力 | 工程入口 | 新平台需要做的转换 |
| --- | --- | --- |
| 屏幕、方向、缩放和手机壳 | [createCanvasLcd](../src/platform/handset/lcd.ts)、[lcd-scale](../src/platform/handset/lcd-scale.ts)、[PlayerInstrument](../src/platform/player/PlayerInstrument.tsx) | 上报逻辑宽高和像素。按 CSS 尺寸和 DPR 重绘，触点反算成逻辑坐标，横竖布局和全屏保留当前会话 |
| 字体、位图、高清素材 | [font](../src/core/handset/font.ts)、[drawing-replay](../src/core/handset/drawing-replay.ts)、[texture](../src/platform/handset/texture.ts)、[RemoteHdImagePack](../src/platform/remote-hd-image-pack.ts) | 保留原像素与字宽，在显示时重绘可见内容。按软件版本及源图匹配，缺包、解码失败、遮挡不明时显示原图 |
| 实体按键、虚拟键、触摸与手柄 | [useKeyContacts](../src/platform/player/Controls.tsx)、[profiles](../src/platform/player/profiles.ts) | 保留按下、松开、焦点和多点触摸。只在平台边界翻译扫描码 |
| 公共输入弹窗与 IME | [TextInputRequest](../src/core/handset/text-input.ts)、[LcdTextEditor](../src/platform/handset/LcdTextEditor.tsx)、[useHandsetEditor](../src/platform/handset/useHandsetEditor.tsx) | 识别可编辑控件、生成请求并在确认时写回。多行、密码、只读和数字约束以原系统为准 |
| 音频、音量、静音、震动 | [AudioEngine](../src/platform/audio.ts)、[BrowserSpeaker](../src/platform/handset/speaker.ts)、[HandsetVibration](../src/platform/handset/vibration.ts)、[PlaybackControls](../../playground/web/PlaybackControls.tsx) | 按设备提交媒体命令、PCM 或音调。原生完成回调按模拟时间派发，浏览器解锁和音量在宿主处理。震动检查授权、前后台、有效期和频率 |
| SD 卡和私有文件 | [shared-card](../src/platform/handset/shared-card.ts)、[card-files](../src/platform/handset/card-files.ts)、[storage](../src/platform/storage.ts) | 映射系统盘符、私有目录和只读属性，区分选择文件与授权读写整张卡。共享 FAT 写入检查版本，处理冲突 |
| 存档、导入导出 | [save-backup](../src/platform/save-backup.ts)、[softwareSaveTransfer](../src/platform/software-backup.ts)、[SaveTransfer](../src/platform/player/SaveTransfer.tsx) | 用原包摘要和必要的程序身份分区，保留旧键。验证版本、归属、容量和路径，覆盖前停止旧会话的写入，排除共享卡和临时文件 |
| HTML 游戏 | [html.js](../src/html.ts)、[运行控制](../src/platform/html/player.ts)、[隔离桥](../src/platform/html/bridge.ts) | 宿主提供独立空 iframe、布局和原包摘要。运行库处理资源、输入和截图，存储只接收与本次运行绑定的快照 |
| HTTP | [handsetHttpAccess](../src/platform/handset/settings.ts)、[HandsetNetworkSetting](../src/platform/handset/HandsetNetworkSetting.tsx)、[http-wire](../src/core/handset/http-wire.ts)、[browserHttp](../src/platform/http.ts)、[Playground 服务端](../../playground/README.md#应用联网) | 启动时按宿主提供的代理和公共联网设置确定授权。内核转换系统请求，后端校验并连接目的地址。保留取消、超时和上游错误语义。代理失效时禁止自动直连。网络设置与虚拟 SIM 分开 |
| 内存和运行预算 | [handsetMemory 和 MemoryMeter](../src/core/handset/memory.ts)、[ArmCpu](../src/core/handset/arm.ts)、[Heap](../src/core/handset/heap.ts)、[loadArmWasm](../src/platform/handset/arm-wasm.ts) | 兼容的 ARM 内核复用 Wasm 和边界检查。按原平台确定 RAM、堆栈、每次执行的指令和复制预算。其他 CPU 保留自己的地址空间规则 |
| 时间与生命周期 | [HandsetClock](../src/core/handset/clock.ts)、[FrameSession](../src/platform/handset/frame-session.ts)、[WorkerWatchdog](../src/platform/handset/worker-watchdog.ts) | 日历用系统时间，耗时用单调时间。逐帧应答型 Worker 暂停时冻结活动时间、释放已按键、暂停声音和震动，恢复后继续。用户手动暂停优先于页面重新可见 |
| SIM、电量与充电 | [devices](../src/core/handset/devices.ts)、[虚拟配置](../src/core/handset/sim-profile.json)、[sim-card](../src/core/handset/sim-card.ts)、[battery](../src/platform/handset/battery.ts) | 高层查询使用测试配置，卡协议按需接入模拟卡。电量不可用时返回模拟值。网络注册、短信和真实设备身份单独判定 |
| 设置、截图与录屏 | [RuntimeSettingsStore](../src/platform/handset/settings.ts)、[画布合成](../src/platform/player/capture.ts)、[CaptureTools](../src/platform/player/CaptureTools.tsx) | 复用现有偏好和当前可见画布，包含上层编辑器，密码保持掩码。离开会话时停止录制并释放资源 |
| 运行调试 | [PlayerDebug](../src/platform/player/PlayerDebug.tsx)、[焦点恢复](../src/platform/handset/playerFocus.ts) | 复用工具栏入口、窗口、状态记录和复制功能。平台只提供当前会话的数据与专用操作 |
| 设备开关、错误与日志 | [handsetAppAccess](../src/platform/handset/settings.ts)、[HandsetAppSettings](../src/platform/handset/HandsetNetworkSetting.tsx)、Worker 消息、[S60 运行报告示例](../src/core/symbian/process.ts) | 复用已有开关，按实际接入能力启用。报告阶段、缺失接口和停止原因，避免记录输入内容、凭据和文件正文。系统错误码、诊断细节由内核解释 |

## 基本权限控制

普通启动、读取模拟 SIM、绘制、输入和保存私有进度都无需额外确认。系统内部仍按各平台语义返回成功或错误。不要将系统调用、DLL 导入或 SIS 权限表转换成浏览器授权清单。

- Runtime 在启动时用 `handsetAppAccess(platform, preferences, policy, run)` 判断内核支持、宿主及浏览器可用性、用户选择和最终生效值，对应 `supported`、`available`、`allowed` 和 `enabled`。最后一个参数只接收本次的挂卡、私有文件和快进选项。Java ME、MRP、S60 共用 HTTP 选择，缺少代理时离线。
- 宿主设置 `browserAudio: false` 后，取消静音或再次点击也不会创建音频上下文。快进结束恢复当前音量。Java 的浏览器电池须显式提供 `browserBattery: true`，不可用时与 S60、固件一样回退到模拟电池。只在诊断里记录电量来源。
- Java 选择 `java.privateFiles: true` 或宿主禁用 `sharedCard` 时读取原来的私有手机文件。S60 未挂卡时只访问私有卷。固件在共享卡不可用时使用临时卡并提示退出后丢弃更改。
- Java ME、MRP 和 S60 共用应用振动，默认关闭。宿主传入 `appVibration: true` 且浏览器提供振动接口才展示。只持久化用户在公共开关的选择，不继承旧 MRP 选项和游戏按键触感。暂停、后台和停止时仍受公共振动控制器限制。
- S60 默认使用私有盘。读取卡上的安装包不会挂载整卡。默认界面调用 `session.beginRun(signal, metrics)` 取得本次的网络、振动和挂卡选项。挂卡选择只消费一次，取消、失败和直接重启都不能将它带入下一次运行。不要保存整卡访问或代理地址。

## 文件与显示设置

对从本机或共享卡选择的 MRP，宿主给 `openSoftware` 同时传入 `hdLibrary` 和 `mrpArtwork: createArtworkChoice()`。在同一播放器复用该选择对象，换包时调用 `clear()`。本地文件只有在用户选择高清时才通过 `forFile(file).onChange(true)` 打开摘要匹配，随后调用 `selectImageMode(settings, mode, platform)` 更新画面。未选时用 `effectiveImageMode` 决定原图或 xBR。开关清晰绘制使用 `setSharpDrawing`。

自定义键位用 `createKeyCapture(assign)` 管理当前编辑项。宿主转发按键事件、在失焦时取消，订阅状态并渲染提示。按键冲突和保存方式沿用平台键盘映射。

## 截图与录屏

从根入口传入显式图层，截图和录屏共用同一份选择逻辑。画布可以脱离 DOM，宿主样式不影响导出。`screen` 是主画布，`softkeys.height` 按主画布位图像素计，`replacement` 用整幅表单或已掩码的编辑器替换主画面和软键栏。合成器每帧清空旧像素。不要读取密码输入框制作截图。

```ts
import {capturePlayerPng, recordPlayerVideo, type PlayerCaptureLayers} from 'retro-software-runtime';

const screen = document.querySelector<HTMLCanvasElement>('#lcd')!;
const bar = document.querySelector<HTMLCanvasElement>('#keys')!;
const maskedEditor = document.querySelector<HTMLCanvasElement>('#masked-editor')!;
let frame: PlayerCaptureLayers | null = {screen, softkeys: {canvas: bar, height: 26}};
const layers = () => frame;
const png = await capturePlayerPng(layers);
const recording = recordPlayerVideo(layers);
frame = {screen, replacement: maskedEditor};
// 用户选择结束时调用 recording.stop()，然后从 recording.done 取得文件。
```

`capturePlayerPng` 返回 PNG Blob。录制依赖 `captureStream` 和 `MediaRecorder`，默认无声、30 fps，最长 180 秒或 32 MiB。`stop()` 保留结果，`cancel()` 丢弃结果且 `done` 以 `AbortError` 拒绝。来源返回 `null`、页面隐藏或离开时结束录制。旧调用方传单个 Canvas 仍按默认 LCDUI 布局查找表单和软键栏，React `CaptureTools` 的 `layers` 回调允许自定义布局。HTML 沙箱有独立的截图桥。

## 应用存档

Java ME 和 MRP 退出后保留 `softwareId`。从 `runtime.js` 取得 `softwareSaveTransfer`、`createSaveTransfer` 和 `downloadBlob`。以下三个操作分别由导出、选取和确认按钮触发。

```ts
const files = softwareSaveTransfer('java', softwareId, title);
const transfer = createSaveTransfer(renderState);
const exportFile = () => transfer.export(files.read, blob => downloadBlob(blob, title, 'json'));
const selectFile = (file?: File) => transfer.select(file);
const confirmImport = () => transfer.confirm(files.restore);
```

MRP 使用 `'mrp'`。选取后可以调用 `selectFile()` 取消，切换应用或卸载界面时调用 `transfer.abort()`。忙碌时禁止再次启动。导入仅覆盖该包私有存档，下次启动读取。Playground 使用同一组操作和 React `SaveTransfer`。百宝箱在运行中选文件，调用 `saveBackups.j2me.readFile` 或 `saveBackups.mrp.readFile` 完成校验后再停止来宾、等待写入并自动重启。保留 JAR 24 MiB、MRP 80 MiB 的备份文件读取限制和[既有字段](../README.md#软件身份与存档)。

## HTML 沙箱和存档

`html.js` 处理 UTF-8 HTML 和含 `index.html` 的 ZIP。使用 [inspectHtml](../src/platform/html/package.ts) 读取标题、图标和 viewport，按原包字节算 SHA-256。用 [openHtmlGame](../src/platform/html/player.ts) 接管一个空 iframe。缩放时调用 `htmlViewport` 并保留原元素。详见[无框架示例](../README.md#离线-html-游戏)。

- 双层 `srcdoc` 仅允许脚本，子文档继承离线策略。游戏不接入应用代理、宿主存储或共享卡。直接打开本站附件会离开隔离环境，应将 HTML 附件配置成下载。内容侧仍须检查来源、许可、异常计算和外部依赖。
- 每次启动分配独立 MessageChannel，退出时关闭通道并中止截图。`stop()` 后等待 `flushSaves()`，再释放安装记录。默认写入 `html:<hash>:storage`，已安装库可提供 `store(snapshot)` 在锁内检查安装批次。卸载和写入都使用 `withSaveLock('html:' + hash, operation)`，防止其他标签页的迟到消息重新创建旧记录。
- DOM 截图按需使用 html2canvas 1.4.1。宿主只接收有尺寸限制的 ImageData 并编码 PNG。保持同源 `assets/domRenderer-*.js` 与入口的相对路径，保留 [MIT 声明](../licenses/browser/)。

## 各平台的内存与预算

从 `retro-software-runtime` 导入 `handsetMemory`，数值均以字节表示。各实例分别管理自己的内存。MRP、RM-303 和 Java ME 沿用原来的容量或预算。

Java ME 实际打开 JSR-75 共享卡、S60 交互运行挂卡成功时，`SessionMetrics` 提供 `cardMountBytes`。它按当时已分配的 32 KiB 卡镜像块统计。未挂卡或使用私有盘时不提供这个值。排查手机内存时还需分别观察浏览器进程峰值、文件系统开销、来宾 RAM 和正在提交的写入。

| 常量 | 数值 | 用途 |
| --- | ---: | --- |
| `s60Ram` | 64 MiB | S60v3 每个实例的模拟 RAM |
| `mrpMainRam`、`mrpExtraRam` | 8 MiB、2 MiB | MRP 主内存和附加内存 |
| `rm303Dram` | 32 MiB | RM-303 的 DRAM |
| `javaAllocationBudget` | 256 MiB | Java ME 虚拟机累计分配预算，不能用来推算当前 RAM 用量 |

`MemoryMeter` 按分配和释放更新计数，`snapshot()` 返回 `MemoryUsage` 的容量、当前用量和峰值。多个分配器共用总表时，只把互不重叠的区域计入一次。以 [S60 分区](symbian-s60v3.md#模拟内存)为例，主堆按实际分配计入 RAM，辅助线程私有堆所在的内存块已计入 RAM，块内再次分配时只更新私有堆。

## 选择执行层

先看软件包内可执行文件的格式。Java ME 的 JAR 中通常是 `.class` 字节码。[Worker](../src/core/j2me/worker.ts) 解包后创建项目的 [TypeScript 虚拟机](../src/core/j2me/vm.ts)，直接执行字节码，由 Java 类库、MIDP 和 LCDUI 提供手机接口。此路径不加载原手机的 JVM 二进制文件，无需模拟其处理器。S60 的原生 E32 和 MRP 中的 ARM 代码则使用下文的执行器。两条路径均可复用公共设备、显示和宿主服务。

## ARM 执行与计数

MRP 和 S60 共用 [ArmCpu.run](../src/core/handset/arm.ts)。新平台每轮传入剩余预算，用 `cpu.exports.mrp_steps()` 读取本轮实际消耗。一次取指计一次，重复执行的循环也逐次计数。循环加速、模式切换和系统调用都不会补充预算。原生 `mrp_run` 保留用于解释执行对照。

[A32 解释器](../native/mrp-arm/src/a32.rs) 复用 1024 个解码槽，每次取指比对当前指令字。小端 A32 短循环的条件回跳达到 128 次后，[公共翻译器](../src/core/handset/arm-loops.ts) 尝试把循环编译为 WebAssembly。每个实例最多尝试 64 次，保留 16 个循环，每轮最多 64 个指令字。只使用当前 CPU 的内存和寄存器访问器。每次进入都校对指令，遇到越界、未对齐、写入代码或受跟踪的显存时，在对应指令前交还解释器。浏览器不允许编译时继续解释执行。无需应用名、机型或地址配置。

[Thumb 解释器](../native/mrp-arm/src/thumb.rs) 直接处理常见算术、移位、分支和 ARM 跳板，每次重读指令。未覆盖的操作按原路径执行。跨模式调用中，Thumb 调用的两个半字和随后的 ARM 跳板分别计数。A32 翻译器在连续执行的一段指令内合并计数，遇到分支、提前退出或故障时按实际执行路径结算。

只有 `run()` 返回 1 时才能读取 `cpu.trapState`。这是当前实例借出的寄存器快照，含本轮指令数、SP、PC、LR、R0 和 R1。进入异步处理或嵌套调用前复制所需数值，重新运行来宾会覆盖快照，Wasm 扩容后旧视图会失效。缺少快照时使用原寄存器接口。用 `cpu.returnFromHost(value,lr)` 恢复返回值、返回地址和指令模式。

改动后运行 [ARM 循环对照测试](../test/handset-arm-loops.test.ts)、[Thumb 测试](../test/handset-thumb.test.ts) 和[系统调用测试](../test/handset-arm.test.ts)，核对分段运行后的寄存器、内存、脏像素、故障和指令数。使用 `node --import tsx tools/check-mrp-core.ts` 校验 Wasm 与源文件，在 MRP 与 S60 各实测一次启动和交互。

## 在 Wasm 内完成短系统调用

MRP 和 S60 的 [ArmServices](../src/core/handset/arm-services.ts) 共用[同一套执行入口](../native/mrp-arm/src/services.rs)。每个实例有独立的服务表和调用记录，位于模拟 RAM 之外，共 16,932 字节。平台按自己的接口绑定表项，默认仍交给宿主。旧 Wasm 缺少接口、表格式不匹配或使用大端模式时，沿用原来的回调。

1. 仅绑定参数和副作用可在本轮完整校验的操作。新增实现要保留 TypeScript 处理器，校验失败时将原始参数、PC 和内存原样交回。需要用户交互、设备状态、网络或异步等待的操作留在宿主。
2. 每轮最多完成 64 次短调用。宿主再按剩余调用预算缩小上限，Wasm 在每次调用前检查线程栈和操作范围。保留每次调用的槽号及 LR，回到宿主立即结算。指令预算沿用同一轮已经执行的步数，即使 LR 直接指向另一个系统调用，也受调用次数限制。
3. [S60 服务映射](../src/core/symbian/native-services.ts) 按 DLL 和序号注册整数除法、浮点运算、描述符访问和比较、字符追加、数组索引及颜色转换等操作。只选择原有加权成本为零的接口，仍逐次计入系统调用总数。比较和追加与宿主共用原有的描述符字节预算。单次比较超过 4096 字节或浮点结果需要保留 NaN 载荷时回到原处理器。
4. [MRP](../src/core/mrp/vm.ts) 仅在内置 SDK 分派时启用短拷贝与画点。拷贝最多 32 字节，允许重叠。每次画点先从来宾地址重新读取缓冲区、宽高及色深，屏幕重定向、待处理字形和自定义回调走宿主。两项都保留原来的 1/8 接口开销和显存写入标记。

改动后在 `runtime/` 执行 `node --import tsx tools/build-mrp-core.ts` 和 `node --import tsx tools/check-mrp-core.ts`。运行[服务边界](../test/handset-arm-services.test.ts)、[数值对照](../test/handset-arithmetic.test.ts)、[描述符与数组](../test/symbian-native-views.test.ts)、[S60 进程](../test/symbian-process.test.ts)及 [MRP 回调](../test/mrp-native-services.test.ts) 测试。实际应用须同时核对调用次数和顺序、指令数、逐帧画面与存档。

## RGB565 位图

MRP 和 S60 使用[公共像素转换](../src/core/handset/raster.ts)。`rgb565Row` 的源偏移以字节计，目标偏移和长度以像素计。调用方负责校验可见范围和行跨度。调色表首次使用时分配，每个 Worker 占 256 KiB。

S60 对不缩放、无掩码、源和目标不重叠的 RGB565 位图，在裁剪后按行转成屏幕像素，或按行写入同格式离屏缓冲。保留每行填充字节和弹窗遮挡记录，绘制预算仍按可见面积扣除。涉及文字或高清素材合成时使用原绘图路径。参见[显示对照](../test/symbian-display.test.ts)和[离屏测试](../test/symbian-bitmaps.test.ts)。

## Worker 运行超时

有长时间初始化的新内核可复用 `WorkerWatchdog`。发送运行请求时用 `start(maxMs)` 同时限制无进度时长和前台总时长。由平台确认指令数增加或首次画面完成后调用 `progress()`，只更新无进度时限。日志、音频、状态轮询等消息不能证明执行取得进展。收到帧后调用 `stop()`，等宿主回复输入时重新 `start()`。结束或取消时调用 `close()` 解除监听。页面进入后台会冻结剩余时间。指令、内存、系统调用和 HTTP 请求仍各有独立限制。

## 输入弹窗的约定

无框架入口提供 [createHandsetEditor](../src/core/handset/editor.ts) 和 [createTextBridge、bindHandsetEditor](../src/platform/handset/text-bridge.ts)。前者处理单次来宾编辑请求，后者负责组合输入、选区和原生字段事件。S60 提供 `runSymbian` 的帧回调和 `runSymbianOnCanvas` 的画布适配。默认 React 实现由 `useSymbianInput` 将同一会话绑定到编辑器、音量、前后台、按键和缩放。

Java、MRP、NES 宿主从运行库根入口调用 [openSoftware](../src/platform/software-session.ts)，传入本地文件或带名称的软件数据、设置、画布与取消信号。演示地址和校验策略由宿主提供。点击启动时直接传入异步加载函数，让运行库在下载前解锁音频。高清目录和同源代理按授权传入。宿主销毁播放器时取消信号，软件退出和启动失败也会释放 Worker、音频与订阅。

React 宿主从 `retro-software-runtime/lcdui` 调用 [useSoftwareInput](../src/platform/handset/useSoftwareInput.tsx)。将 `handlers` 传给 `openSoftware`、`send` 传给播放器、`screenProps` 展开到画布并在其后渲染 `overlay`，停止时调用 `reset()`。样式从 `retro-software-runtime/lcdui.css` 加载。无需 React 的宿主可直接消费 `SoftwareHost` 的 `screen`、`commands` 和 `editor` 事件。

以 S60 为例，屏幕里原有的编辑框属于应用界面。宿主将点击换算到逻辑坐标并调用 `edit({x,y})`，F4 调用 `edit()`。控件大小、焦点和遮挡由系统兼容层提供，不能在宿主按软件名猜测输入区或另外绘制一套输入框。命中后复用公共编辑器，确认或取消后恢复原屏幕。

1. 识别到可编辑目标后发送唯一请求编号、标题、最大长度、输入模式和必要的初始文本。密码请求留空。自绘或无法确认目标的控件保持原按键路径。
2. 让公共编辑器接管按键与 IME 组合输入。暂停和设置页遮挡期间保留本次草稿，失焦清空密码输入控件，回焦后再恢复。等待输入的时间不占用来宾执行超时。
3. 确认或取消只处理一次。编号和会话都匹配后，按原平台长度、编码和约束重新校验。取消保留原内容，关闭会话后丢弃迟到的回复。回焦屏幕并防止确认键同时触发下层菜单。

## 运行调试的约定

Java ME、MRP、NES、S60 和固件播放器的统计使用 [SessionMetrics](../src/platform/player/session-metrics.ts)。在获取文件前开始一次会话，使用同一个取消信号。真实事件发生后分别调用 `loaded()`、`ready()`、`paint()` 和 `interactive()`。固件由 [runFirmware](../src/platform/firmware-session.ts) 驱动，宿主提供已授权设备并在退出后关闭设备。固件使用 `createToneOutput(context, warn, settings)` 跟随公共音量和静音，省略设置时保留旧宿主音量。

- 文件就绪、内核就绪、首帧和输入就绪的时间均从本次启动开始累计，扣除后台、手动暂停和等待编辑回复的时间。多种暂停同时出现时只扣一次。没有收到的事件留空。文件就绪包含本次启动时的读取及校验，选包阶段的预先检查与重新使用已缓存的文件需分别看待。
- Java ME、MRP、NES 的 `openSoftware` 等到 Worker 确认后才返回输入接口。S60 首个调度回报和首幅能应答按键的应用画面分别计时，启动图只计首帧。固件首个 LCD 输出后开放按键。输入就绪表示运行器可以转交输入，应用本身可能还在载入菜单。
- FPS 按浏览器刷新合并绘制，同一刷新周期只计一次。静止画面可显示 0。指令数为最后一次采样值，内存按模拟 RAM 与主线程堆分别报告。不能据此推断设备的 CPU 频率或浏览器驻留内存。
- 宿主主动停止时取消信号，运行库按是否开放输入区分取消加载与手动停止。正常退出与故障分别调用 `finish('exited')`、`finish('failed')`。完成后的迟到事件不得修改结果。调度、存档提交和看门狗仍由各自的运行适配器负责。

1. Playground 新平台从 `PlayerInstrument` 的 `renderSettings` 挂载 `PlayerDebug`，与运行设置并列。选包进入播放器，由用户按需打开调试窗口。窗口关闭期间仍保留最近的状态，切换文件或来源时清空。
2. 提供平台、标题、状态、来源和逻辑尺寸。本地单文件可传 `file` 以显示大小。用 `fields` 提供平台属性，用 `events` 补充诊断记录。复制内容只包含摘要和记录，禁止写入用户输入、凭据、存档内容或请求正文。
3. 用 `children` 扩展检查项，`footer` 放操作，`frame` 展示画面。参考 [S60 适配](../../playground/web/SymbianCheck.tsx)。监控只读取现有会话，打开和关闭都应保留进程、暂停状态与编辑草稿。独立测试须显式启动，与主程序互斥，关闭窗口时取消测试并清理回调。
4. 执行 [player-debug.mjs](../../playground/test/player-debug.mjs)，并补测平台特有的运行状态。检查 Esc、键盘回焦、窄屏、复制内容和切换文件。验证查看状态时没有额外启动来宾程序。

## 合入前的验证

- 使用合成程序验证正常调用、能力缺失、超时、资源耗尽、取消和重新启动。记录何时提交存档，区分正常退出与强制中止。
- 至少运行一个原包，分别记录能否启动、绘制、交互、完成核心操作、保存和重开。静态导入有处理分支只说明对应调用有入口。
- 验证窄屏、不同 DPR、全屏、键盘和触摸、输入弹窗确认与取消、手动暂停和切后台。分别检查共享卡、震动和联网的开关。
- 宿主未传 `httpBridge` 或 S60 的 `network` 时应保持离线。检查 Playground 的「设置 → 运行设置 → 允许应用联网（HTTP）」默认开启。关闭后 Java ME、MRP 和 S60 都应离线，切换平台、换包和刷新后应保留选择，加载和运行时禁止切换。核对 S60 普通运行、测试启动和交互运行使用同一权限，ESock 与 `http.dll` 只转发受支持的 HTTP 请求。分别验证[地址不可达、代理拒绝和目标站响应](../../playground/README.md#应用联网)。
- 在支持振动的浏览器开启「应用振动」，切换 Java ME、MRP 与 S60 并刷新。检查开关和实际运行参数一致，不影响游戏按键触感。浏览器未提供振动接口时隐藏开关。勾选 S60 共享卡后启动再直接重启，第二次只能使用私有盘。
- 用 `npm --prefix runtime test` 运行内核测试。重新构建 runtime 和宿主后执行 `npm run test:compat` 与[相关浏览器用例](../../playground/test/README.md)。验收只提交测试和记录，原包、截图和临时素材留在本地。
- 在仓库根目录执行 `RETRO_RUNTIME_DIST="$PWD/playground/target/runtime/META-INF/retro-runtime/browser" node runtime/test/browser/standalone.mjs`。验证打包入口不加载 React、显式图层和录制取消、HTML ZIP 隔离与重开、导入时重启、S60 备份恢复。另执行 `node playground/test/capture.mjs` 回归默认 UI。
