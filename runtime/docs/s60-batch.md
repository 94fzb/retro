# S60v3 首批 65 个原包复测

2026-12-30，按站点提供的 20261229 附件清单顺序编号。文件列记录每个安装包 SHA-256 的前 16 位。包、截图和用户数据保留在本地。开发版的构建摘要见[验收记录](runtime-goal.md#2026-12-30-屏幕映射和进程内存回归)。

## 验收范围

| 同一批原包 | 默认入口 | 包内图标可解码 | 原程序显示过画面 |
| --- | ---: | ---: | ---: |
| 线上 0.4.121 对应的打包引擎，离线复测 | 56 | 39 | 0 |
| 本地 0.4.122 第一轮（fs） | 65 | 63 | 6 |
| 本地 0.4.122 私有存档回归（save） | 65 | 63 | 8 |
| 本地 0.4.122 前台绘制回归（draw） | 65 | 63 | 8 |
| 本地 0.4.122 系统服务与导航回归（nav） | 65 | 63 | 14 |
| 本地 0.4.122 进程通信与图形回归（ipc） | 65 | 63 | 17 |
| 本地 0.4.122 调度、显示与存储回归（restore） | 65 | 63 | 24 |
| 本地 0.4.122 阅读、查词与曲库扫描（dict） | 65 | 63 | 26 |
| 本地 0.4.122 屏幕映射和进程内存回归（guest） | 65 | 63 | 28 |

**最新验收**　首次运行时 10 个应用和 18 个游戏出现原程序画面，含启动图和条款页。30 个非纯色帧样本中剔除第 5、11 包的错误提示。另有 35 包未出画面，其中 28 包中断，5 包返回 0 后退出，2 包观察 14 秒仍未出画面。第 32、36 包首次生成配置就退出，刷新后重开才显示。两次合并去重为 30 / 65。原包核心场景通过的有 3 款应用（两款读书和一款离线词典）和 12 款游戏（从菜单进入对局或关卡并操作、正常退出和重开）。仍未达到 20 + 20。

- 第 41 包《都市赛车 2》1.0.1 能加载原包压缩素材，按前台控件焦点收键。屏幕地址可用后原程序按 RGB565 直写，避免在 RGB444 位图上显示 RGB565 数据造成的偏色。内核固定时钟回放核对两次启动共 13 帧完整 RGBA。关闭声音，从 INSTANT PLAY 进入 8 人赛道第 1 圈，右转、左转、暂停并退出。正常退出保存 9,765 字节的 `user.dat`。重开从同一份私有存档恢复，原程序再次退出时生成的 `user.bak` 与两次的 `user.dat` 内容一致。未验完赛、续赛或声音。
- 第 12、59 包都声明了 64 MiB 的主堆上限。主堆不再独占所有未用整页，动态库和线程栈可按需使用这部分空间。Opera Mini 7.10.32444 进度条走满，随后遇到 `tzclient.dll #21`。Opera Mobile 12.0.2255 已越过原来的内存错误、线程安全标识和文字方向查询，遇到 `bafl.dll #287`。两款均未到可操作主页。

- 第 16 包 QQ 阅读 1.2.0 和第 2 包 Anyview 使用同一份中文 UTF-8 测试书。QQ 阅读扫描并打开 Day.txt，向下滚动后向右翻页到 1.9%，菜单退出写入 10 个私有文件。刷新浏览器并重新挂载测试卡，读回 10 个文件，选择最近阅读时段落及 1.9% 进度均一致。再次向右翻页到 3.7% 并正常退出。内核回放独立核对读卡、正文、设置及进度。
- 第 24 包有道手机词典 1.20.0 从公开输入桥输入 `hello`，列表出现 8 个候选。第一次向下选择 `hello`，右侧显示“（见面打招呼或打电话用语）喂，哈罗”，再按下键选 `helm` 得到“舵，驾驶盘，枢机”。菜单退出写 1 个文件，刷新重开读回 1 个，再次输入、选词和正常退出。原版音标旁有方框字符。未验证查词历史、发音及在线翻译。
- 第 9 包手机酷狗 2.11.0 读原包 XML 配置后进入本地曲库。安装包自带一首 MP3，另挂载仅含静音测试文件 `Silent.mp3` 的空白卡。在“按目录分类”看到 C 盘私有目录和 E 盘根目录各一首，E 盘可选中 Silent。播放时间仍为 0:00，未验通解码或发声。另一条路径两次菜单退出均返回 0，3 个私有文件写入、刷新读回并再次写入。
- 第 27 包 Tetris 4.24.63 选择 Marathon，左移两格、旋转、加速下降，得分从 0 到 11 和 17。暂停、退出后重开，`app.bin` 保留英文设置，再次正常退出。未完成的局不保存。回放将震动服务设为关闭，未验证缺失震动服务时的异常恢复。
- 第 30 包 Hearts 1.12.0 与第 37 包 Slots 1.19.0 在 Chrome 中选择原版离线 Trial。前者单人四人桌选择三张牌并交换，打出梅花 2，电脑跟牌。后者设置虚拟积分档位后转动滚轮，余额从 500 到 498 并结算。两款从菜单退出，分别保存 3、2 个私有文件。刷新后再选试用回到主菜单，分别读回 3、2 个文件并再次正常退出。未连接服务、购买或验证续局。
- 第 34 包 Hex-A-Hop 1.0.0 横屏显示。主菜单经操作说明进入第一关，按 3、2、2、2，四次跳跃消去三块绿砖。清除键暂停，返回标题并退出。重开恢复 122 字节的 `sdl.ini` 设置，再次退出。内核检查 18 个画面摘要，Chrome 另验菜单和关卡。未验通关或续局。
- 第 49 包 Real Football 2009 1.0.5 关声音，Exhibition 模式德国对波兰，开球后观察比赛计时至 00:58，暂停、结束比赛、回到主菜单并正常退出。重开读取 19 个文件，包含 8,822 字节的 `rfbsav` 和 18 个空音效文件。仍需选择语言和声音，确认再次到主菜单并退出。未验中途续赛。
- 第 13 包手机词霸可见动态启动进度，未验查词。第 56 包 FIFA 08 可以选简体中文、关闭声音并进入主菜单，两次选快速比赛均在 `drtaeabi.dll #155` 发生整数除零，未开球。第 32、36 包的按键自检写入一个 `240x320.txt` 后返回 0。重开时 Memory 只见 Loading，Jigsaw 已能浏览主菜单，选 Play Now 到选图前的儿童锁提示，未修改设置或开始拼图。

- “入口”指从安装分支、注册信息和可执行文件列表中选出的启动 EXE。包内可能只有安装器或辅助进程。第 17 个包实为 QQInstall，不能由此判断 QQ 主程序已运行。第 23 个包已从 EmergencyTreatment.exe 改选 MicroMessenger.exe，显示启动图后中断。
- 用 Chrome 对每个原包创建独立浏览器上下文，阻断外部请求。先检测非纯色帧，再逐一核对实际画面，排除外壳、待机图和空白屏。ipc 有 19 个非纯色帧样本，排除仅报错的网秦和 Jigsaw 后，17 个出现原程序画面（含启动图或条款页）。ipc 另有 46 个未见画面，其中 39 个中断，5 个从 14 秒延长观察到 125 秒仍未见画面，2 个返回 0 后退出。不同运行速度下超时与首个错误可能变化。
- 第 21 个包 UC 8.2.0 在无信号的离线环境会出现 Initialization failed 提示，软键返回首页后可打开菜单和 Open 子菜单。复测见 `restore-uc-keys/`。线上测试使用的是另一个 UC 9.2.0 样本。第 26、39、58 个包只核对条款和按键响应，未代用户同意协议。第 29 个包尚有文字与访存问题。
- 第 43 个包《3D 兄弟连》1.0.2 以原版 E32 程序运行。在 320 像素宽的本地百宝箱安装，使用原始像素，关闭游戏声音，逐屏核对标题、战役、章节、任务、过场和教学提示。教学结束后按 5，弹药从 90 变为 89。内核另用四帧核对弹药 90 → 89 → 88，目标距离 21 米 → 17 米。两次均从暂停菜单选 QUIT MISSION 和 EXIT，并分别确认。刷新百宝箱后重开已安装游戏，原版菜单从 CAMPAIGN 变为 CONTINUE，选中后直接回首关检查点，再验 90 → 89 → 88 和正常退出。游戏按检查点恢复，离开时的弹药和位置不会逐帧复原。仅验证首关，未测通关。
- 第 51 个包《波斯王子零》1.0.4 用插件 JAR 中的引擎在 Chrome 验证难度选择、第一章、长按 5 跳过过场、向右跑动、挥剑与暂停。按键复测帧保存在 `target/batch-s60/draw-action/`。内核另用固定时钟验证跳跃、攀爬和存档。由暂停菜单选 EXIT 并确认后，程序正常退出，保存 1,291 字节的 `data.sav`。重建 CPU 和私有盘，从 JSON 加载存档，主菜单出现 CONTINUE。按 5 直接回到第一章开头，再爬上平台并第二次正常退出。未验其他关卡或百宝箱刷新后读档。
- nav 保留 draw 的全部 8 个画面样本，新增 6 个。ipc 保留 nav 的 14 个，新增 3 个。ipc 的 17 个画面样本中应用 6 个，游戏 11 个。当时共 6 款游戏进入对局或关卡，验证按键、退出和重开。未验通关或音频听感。
- 第 50 包《口袋桌球》5.9.0 由原生菜单选 US-8。在浏览器中按方向下键拉杆，松开后球堆散开。右软键暂停，左软键确认放弃本局，返回菜单再按右软键退出。刷新后重新启动，恢复 1 个文件并再次正常退出。内核复测按键和 5 个关键帧，核对 131 字节的 `MicroPoolS60_5_09.ini`。未验中途续局。
- 第 28、40 包 Chess 与 Chinese Chess 2.0.1 在打包引擎中分别走 b2-b3、兵进一，AI 回应 e7-e5、炮打马。两次右软键退出，返回码 0。restore 在浏览器刷新后读回各 3 个私有文件，再进棋局时保留相同局面，再次退出码 0。内核回放中两款各写 3 个私有文件，JSON 读回后重建进程，核对 AI 落子后的棋盘并再次正常退出。复测工具按最后一次有效绘制保留棋盘，调度未提交新像素时沿用已有画面。预期帧摘要未变。
- 第 53 包《傲气雄鹰》1.22.0 内核回放选择难度与飞机，进入 Stage 1，左右移动、得 425 分、从菜单退出。重开从 88 字节的 `game.cfg` 恢复语言，再次退出。未验高分恢复。
- 第 2 包 Anyview 1.0.1 两次冷启动，进入最近阅读和阅读设置并退出。ipc 和 restore 的浏览器复测按次挂载空白测试卡，选择“菜单 → 本地小说”扫描并打开中文 UTF-8 TXT。向下滚动、向右翻页，进度从 0.00% 到 0.18% 和 1.77%。退出写入 3 个私有文件。刷新后重新挂卡，读回 3 个文件，选最近一项可回到相同段落及 1.77%，再次正常退出。另条“打开存储卡”路径曾遇到 `msgs.dll #249`，未验通。第 22 包 UCPlayer 2.2.0 拒绝联网推荐，选本地列表和打开文件、进入 E 盘再返回，菜单退出。重开读到 `UCPlayerSetting.ini`，不再提示联网。未验播放，视频导航另遇 `gdi.dll #165`。
- 第 20 包天天动听 3.80.0 能显示原版启动图，已通过收藏夹调用，随后遇到 `form.dll #58`。第 23 包微信 4.0.0 能显示地球启动图。程序查找 PCM16 到 AMR 语音编码插件，系统返回未找到，随后遇到 C++ 局部对象异常清理。第 15 包 QQ 音乐需要另启同包的服务进程，现有进程内通信无法满足该要求。
- 第 42 包在版权页后仍有指令预算问题。第 19、57、62 包在内核复测中都曾停在相同执行位置 `0x02003150`，具体访存地址会变化，原因待查。
- 第 32 个包的矢量图可解码，仍缺少内嵌引用的图像。第 56 个包的二进制 SVG-T 尚不支持，第 64 个包没有提取到图标。全文仅统计包内资源。
- 0.4.121 的 9 个无入口样本中，6 个解析失败，3 个未选出 EXE。其余 56 个中有 55 个中断，1 个在观察期内未出画面。开发版已越过原先的 avkon.dll #2927。下表仅列每次启动最先观察到的阻塞，不能由此推断剩余 DLL 数量。

## DLL 覆盖与实际阻塞

用 `npm run inspect:symbian -- --audit --coverage /path/to/*.sisx /path/to/*.sis` 对同一安装分支及入口做静态链接审计。先解析可达的包内 DLL，按外部库名与导出序号去重。本批有 14 包链接到随包 DLL，合计 5,129 个包内链接项，未计入下表。下表也排除了已知的类型和虚表数据。未分类的导入仍可能是数据。运行时动态加载、其他安装组件或用户操作触发的依赖可能超出静态清单。

| 范围 | 外部 DLL | 已有部分或全部处理 | 尚未接入 | 已处理导入 / 待处理导入 |
| --- | ---: | ---: | ---: | ---: |
| 应用清单 28 包（1–25、57、59、62） | 144 | 79 | 65 | 2,531 / 2,637 |
| 游戏 34 包（26–56、58、60、61） | 84 | 70 | 14 | 1,646 / 940 |
| 全部 65 包，含 3 个辅助包 | 152 | 82 | 70 | 2,784 / 3,067 |

为估算完整实现静态接口的范围，分别选择不少于各组 90% 的包，求所选包引用的外部 DLL 并集的最小值。对每个 DLL 记录引用它的包集合，枚举可排除的包组合，仅当所有引用者均被排除时减去一个 DLL。

| 范围 | 一组达到最小并集的排除序号 | 所余包数 | 最少涉及 DLL | 其中全新 / 需补接口 / 静态已覆盖 | 该组合缺少的导入项 |
| --- | --- | ---: | ---: | ---: | ---: |
| 应用 | 7、20 | 26 / 28 | 132 | 54 / 56 / 22 | 2,459 |
| 游戏 | 32、36、44 | 31 / 34 | 74 | 8 / 40 / 26 | 797 |
| 全部 | 1、7、18、20、25、59 | 59 / 65 | 123 | 41 / 56 / 26 | 2,435 |

这些组合只衡量静态接口规模。排除项没有从兼容任务中移除。应用清单中的第 17 个包是安装器，单独剔除后其余 27 个包挑选 25 个的最小并集仍为 132。混合清单允许丢弃更多复杂应用，因此最小并集反而更小。此样本来自首批站点候选，不能据此推算整个 S60v3 生态。

命令输出的 `auditSummary.coverage` 以成功审计的包为分母，另列失败与排除的输入序号，序号从 1 开始。分组运行时按该次命令的参数顺序编号。搜索有工作量上限，`exact=false` 时仅报告已找到的可行组合。本表三组均为 `exact=true`，无解析失败。最小化目标为 DLL 总数，未独立最小化缺失项。

**为什么不能用 DLL 数量验收**　UC 8.2 有 504 个未处理导入仍可以打开菜单。《3D 兄弟连》有 188 个未处理导入仍能开局和读档。X-plore 1.64.0 的静态导入仅涉及 3 个 DLL，33 个非元数据导入中有 31 个能找到处理方法，启动仍在首屏前访存越界。已接入方法也可能只支持部分参数或返回离线错误。

**实际阻塞**　从 draw 到 nav、ipc、restore、dict、guest，首屏前的 DLL 阻塞依次为 44、24、20、16、14、15 包。dict 的 14 包阻塞未变，另有 Opera Mobile 越过内存不足后暴露出下一个文件名解析接口。本轮 7 包仍停在 draw 的同一序号。28 次首屏前中断中，14 包缺 DLL 接口，1 包调用已接入方法时参数不支持。按库名与序号去重，这 15 次中断涉及 13 个 DLL 的 13 个接口。其余中断为 7 个访存错误、4 个来宾 Leave、1 个文件预算和 1 个系统调用预算。此处没有统计已显示启动图后的阻塞。

| 首个接口阻塞 | 库数 | 包数 | 例子 |
| --- | ---: | ---: | --- |
| 已有部分实现 | 3 | 3 | `fbscli.dll #117` 收到空位图指针，另有 `libc.dll #594` 和 `bafl.dll #287` |
| 静态可见且尚未接入 | 9 | 10 | `libgles_cm.dll #14` 阻塞 Bantumi GL 和伏魔 |
| 仅运行时观察到 | 1 | 2 | 第 63、65 个辅助包均遇到 `iaupdateapi.dll #21`，所选 EXE 的静态清单里没有该库 |

**下一步**　优先查手机词霸加载进度、酷狗播放和 X-plore 首次访存问题，跟进时区服务和文件名解析。游戏侧跟进 Memory 的 Loading、FIFA 08 的除零和两款共用的 OpenGL ES。沉淀可复现的操作、退出和重开验证。对条件不满足的接口保留明确错误。

### 整机库数与应用需求

对 SymbianSource 公开的 Syborg 参考构建，分别取 [syborg.dir](https://github.com/SymbianSource/oss.FCL.sf.incubator.stemkit/blob/90fe5d80cdfd1a425ea453d4e8a3b1f8f99ac9c4/original/syborg.dir) 和 [按包列出的 ROM 文件表](https://github.com/SymbianSource/oss.FCL.sf.incubator.stemkit/blob/90fe5d80cdfd1a425ea453d4e8a3b1f8f99ac9c4/original/syborg_content_by_package.csv) 的第一列，统一大小写与路径分隔符，按目标路径去重。两份表的 `sys/bin` 均有 2,981 个 .dll 和 435 个 .exe。与本批的 152 个外部库按文件名比对，148 个同名，版本、UID 和导出是否兼容还需另验。

Syborg 是参考构建。与 6120c 同为 FP1 的 [N95 8GB RM-320 原厂清点](https://github.com/emgfc/qembian/blob/debcf0e8758983bef07d370a21ce4217b33b131b/docs/devices/nokia-n95-8gb-rm320/n95-firmware-inventory.md#L54-L61) 列出 2,712 个核心 XIP 映像以及约 94 个 ROFS 二进制文件，包含 EXE 等类型。尚无 6120c 按扩展名单列的出厂统计。上面的系统规模只作参照，应用级运行不要求整机 ROM。

## 复测

在 Runtime 目录执行。第一条命令的目录应指向已解包的引擎，包含 `runtime.js` 和 `symbian.js`。为每个文件创建独立上下文，输出 JSON 和帧 PNG。确认原包首屏后可以对单包指定按键，如 `S60_KEYS=ArrowDown,Enter,5:2000`，最后一个键按住两秒。浏览器实际时序随设备而变。其余命令用本地原包运行离线内核回放，校验包摘要及各操作的显示内容。

```sh
RETRO_RUNTIME_DIST=/path/to/engine node test/browser/s60-batch.mjs target/recheck /path/to/app.sisx
node --import tsx tools/check-s60-campaign.ts /path/to/BIA3D.sisx
node --import tsx tools/check-s60-asphalt.ts /path/to/Asphalt2.sisx
node --import tsx tools/check-s60-platformer.ts /path/to/Prince-of-Persia-HD.sisx
node --import tsx tools/check-s60-chess.ts /path/to/Chess.sisx /path/to/Chinese-Chess.sisx
node --import tsx tools/check-s60-skyforce.ts /path/to/SkyForce.sisx
node --import tsx tools/check-s60-ucplayer.ts /path/to/UCPlayer.sis
node --import tsx tools/check-s60-anyview.ts /path/to/Anyview.sisx
node --import tsx tools/check-s60-qqreader.ts /path/to/QQReader.sis
node --import tsx tools/check-s60-pool.ts /path/to/MicroPool.sisx
node --import tsx tools/check-s60-blocks.ts /path/to/Tetris.sisx
node --import tsx tools/check-s60-football.ts /path/to/Real-Football-2009.sisx
node --import tsx tools/check-s60-hex.ts /path/to/Hex-A-Hop.sisx
```

《都市赛车 2》的 Chrome 复测要等倒计时结束。首次回放在倒计时内按了方向键，只有进赛道、暂停与退出可核实。补入 `Wait:5000` 后，在同一局依次看到车辆直行、向右和向左倾斜，随后暂停。即时比赛的车型可能变化。浏览器核对读写数量和画面，内核回放额外核对档案的每个字节。

```sh
RETRO_RUNTIME_DIST=/path/to/engine \
  S60_KEYS=Wait:8000,SoftRight,5,5,5,Wait:5000,ArrowRight:900,ArrowLeft:1100,SoftLeft,ArrowUp,5,5 \
  S60_REOPEN_KEYS=Wait:8000,SoftRight,5,ArrowUp,5,5 \
  node test/browser/s60-batch.mjs target/steer /path/to/Asphalt2.sisx
```

按键序列可插入 `Wait:3500` 让转轮等动画播放 3.5 秒。该步骤不发送按键，随后保留与其他步骤相同的 1.1 秒等待。下列回放仅适用于表中对应摘要的原版离线试用包。核对画面内容和重开的文件数。发牌和转轮结算随机变化。

```sh
export RETRO_RUNTIME_DIST=/path/to/engine
S60_KEYS=ArrowRight,Enter,Enter,SoftLeft,Enter,Enter,SoftLeft,ArrowRight,ArrowUp,ArrowRight,ArrowUp,ArrowRight,ArrowUp,Enter,Enter,2,ArrowUp,Enter,SoftLeft \
  S60_REOPEN_KEYS=ArrowRight,Enter,ArrowUp,Enter,SoftLeft \
  node test/browser/s60-batch.mjs target/hearts /path/to/Hearts.sisx
S60_KEYS=ArrowRight,Enter,Enter,2,ArrowDown,SoftLeft,Enter,Enter,SoftLeft,Enter,ArrowUp,Enter,Wait:3500,4,ArrowUp,Enter,SoftLeft \
  S60_REOPEN_KEYS=ArrowRight,Enter,ArrowUp,Enter,SoftLeft \
  node test/browser/s60-batch.mjs target/slots /path/to/Slots.sisx
S60_REOPEN_KEYS=Wait:3500,Enter,Wait:1600 \
  node test/browser/s60-batch.mjs target/jigsaw /path/to/Jigsaw.sisx
```

浏览器阅读回归在新的浏览器上下文中导入单独的测试文件。第二次启动先刷新页面，显式传入 `S60_REMOUNT=1` 才会再挂卡。核对第 6 次操作与重开后第 1 次操作的正文和阅读进度，并检查 JSON 的 `exitCode`、`savedFiles` 和 `reopened.restoredFiles`。

```sh
mkdir -p target
node -e 'const lines=Array.from({length:160},(_,i)=>(i+1)+" 清晨，窗外有一只小鸟落在树梢上。太阳照亮了远处的山坡，这条山路一直通向海边。"); require("fs").writeFileSync("target/Day.txt","\ufeff"+lines.join("\r\n"))'
RETRO_RUNTIME_DIST=/path/to/engine S60_CARD_FILE=target/Day.txt S60_REMOUNT=1 \
  S60_REOPEN_KEYS=Enter,SoftRight,SoftRight \
  S60_KEYS=SoftLeft,ArrowDown,Enter,Enter,ArrowDown,ArrowRight,SoftRight,SoftRight,SoftRight \
  node test/browser/s60-batch.mjs target/reader /path/to/Anyview.sisx
```

QQ 阅读复用上面的 Day.txt。有道使用普通文本输入，不向密码框提交测试文本。浏览器回放用临时存储，重开后第 2、3 张操作图可核对两条释义。

```sh
export RETRO_RUNTIME_DIST=/path/to/engine
S60_CARD_FILE=target/Day.txt S60_REMOUNT=1 \
  S60_KEYS=Wait:2250,SoftLeft,Wait:900,Enter,ArrowDown,ArrowRight,SoftRight,SoftRight,SoftRight,SoftLeft \
  S60_REOPEN_KEYS=Wait:2250,Enter,ArrowRight,SoftRight,SoftRight,SoftLeft \
  node test/browser/s60-batch.mjs target/qqreader /path/to/QQReader.sis
S60_EDIT_TEXT=hello S60_KEYS=Edit:23:56,ArrowDown,ArrowDown,ArrowUp,Edit:23:56,SoftLeft,ArrowUp,Enter \
  S60_REOPEN_KEYS=Edit:23:56,ArrowDown,ArrowDown,SoftLeft,ArrowUp,Enter \
  node test/browser/s60-batch.mjs target/youdao /path/to/YDDict.sisx
S60_CARD_FILE=/path/to/Silent.mp3 S60_KEYS=Wait:5200,Enter,Wait:900,Enter,ArrowDown,ArrowDown,Enter,ArrowDown,Enter,Enter,Wait:1800 \
  node test/browser/s60-batch.mjs target/kugou-scan /path/to/KuGou.sisx
```

本批浏览器结果位于 `target/batch-s60/` 下的 `release121-all/`、`fs-final/`、`save-all/`、`draw-all/` 和 `nav-all/`。UC 和条款页按键复测保存在同级的 `fs-uc/` 和 `fs-keys/`。新增游戏的启动复测在 `save-keys/`。nav 的按键回归在 `nav-keys/`、`nav-reader/`、`nav-ucplayer/`、`nav-chess/` 和 `nav-chinese/`，静态审计见 `audit-nav-{all,app,game}.jsonl`。上一轮的同批证据以 `ipc-` 为前缀，另有 `ipc-long/`（5 包各观察 125 秒）、`ipc-pool/`、`ipc-reader-card/`、`audit-ipc-{all,app,game}.jsonl`。调度和存储版本首次启动见 `restore-all/`，重开与操作见 `restore-reopen/`、`restore-wait/`、`restore-jigsaw/`、`restore-hex/`、`restore-hearts/`、`restore-slots/`、`restore-chess/`、`restore-chinese/`、`restore-reader-card/` 和 `restore-pool/`。静态审计、原包回放分别在 `audit-restore-{all,app,game}.jsonl` 和 `restore-dll-*.log`。宿主及百宝箱回归见插件 `output/accept-0.4.122-dll-restore/logs/`。

阅读和查词版的复测目录为 `dict-all/`、`dict-wait/`、`dict-reopen/`、`dict-qqreader/`、`dict-youdao/`、`dict-kugou{,-scan}/`、`dict-reader-card/` 和同前缀的各游戏目录。静态审计见 `audit-dict-{all,app,game}.jsonl`，原包回放见 `dict-dll-*.log`，插件日志见 `output/accept-0.4.122-dll-dict/logs/`。

屏幕与内存版的首屏、重开、赛道转向在 `guest-all/`、`guest-reopen/`、`guest-wait/`、`guest-steer/`。其余按键、读书、查词和曲库目录也使用 `guest-` 前缀。静态结果在 `audit-guest-{all,app,game}.jsonl`。原包内核回放在 `lcd-dll-*.log`，回放用的 Runtime 源码、工具、浏览器构建目录已与全新构建逐文件比对一致。最终宿主与百宝箱验收使用 `output/accept-0.4.122-dll-guest/` 的成品及 `logs/`，避免旧解包目录的残留脚本影响结果。

## 逐包结果

| 序号 | 清单名 / 包名 | 包版本 | 启动 EXE | 图标 | 本地 0.4.122 实测 | 文件摘要 |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | 360宝盒 | 3.1.3 | `Qh360MobileSoftMgr.exe` | 有 | 尚未实现 sisregistryclient.dll #77 | `fa4fd614af7c26d0` |
| 2 | Anyview | 1.0.1 | `Anyview.exe` | 有 | 中文 TXT 扫描、滚动、翻页，退出后刷新并重新挂卡，恢复 1.77% 的阅读位置 | `d77abaf5fc4608ac` |
| 3 | 来电通 / 来电通 S60 3rd | 3.6.2 | `CallMaster_0x20007744.exe` | 有 | 尚未实现 pbkeng.dll #2 | `e52c5a1a558adcbe` |
| 4 | CorePlayer | 1.32.6909 | `CorePlayer_20012FA6.exe` | 有 | 非法内存访问 0x10 | `df4a35222c6adae2` |
| 5 | 字由伴侣 | 1.0.6 | `FontRouterMan.exe` | 有 | 只显示缺少 FontRouter LT 配置的提示，确认退出 | `00ed4e5a38088270` |
| 6 | 爱短信 | 1.12.3 | `FreeiSMS_0x200218EF.exe` | 有 | 尚未实现 cryptography.dll #54 | `16dd16c0f068fdfa` |
| 7 | google-maps-411.sisx / Google Maps | 4.1.1 | `GoogleMaps_2000CEA3.exe` | 有 | 非法内存访问 0x0 | `db48513fa5482a44` |
| 8 | Jbak TaskMan / 任务达人 | 1.0.11 | `JbakTaskMan.exe` | 有 | 非法内存访问 0xc | `60f976d414cf2aa2` |
| 9 | 手机酷狗 / KuGou | 2.11.0 | `KuGouPlay.exe` | 有 | 可浏览本地曲库、识别测试卡 MP3，退出重开读回 3 个文件。未验通播放 | `fb0dcbb54c178e08` |
| 10 | kxting-150.sis / Kxting English by CnD Team | 1.50.0 | `KxtHall.exe` | 有 | 短信数据报套接字不支持，User::LeaveIfError -5 | `753afe6755f79331` |
| 11 | 网秦杀毒 / 网秦手机杀毒 | 2.4.0 | `NewFileScan_0x2000AB0E.exe` | 有 | 仅报管理服务器启动失败，未到主界面 | `bdb0a303c0a2e570` |
| 12 | opera-mini-710.sisx / Opera Mini | 7.10.32444 | `OperaMini.exe` | 有 | 启动图及进度条，随后尚未实现 tzclient.dll #21 | `3cea9eb2358f6dda` |
| 13 | 手机词霸 | 3.1.1 | `PowerWord_0xE42E1AF9.exe` | 有 | 动态启动图，未到查词 | `908607ebc5c6dd2e` |
| 14 | QQ浏览器2.2 / QQBrowser | 2.20.221 | `QQBrowser_I18n.exe` | 有 | 退出码 0，未见画面 | `b7d42e62494e4bce` |
| 15 | QQ音乐 / QQMp3 | 2.81.2 | `MQQMusic_0x200338B4.exe` | 有 | 请求启动伴随进程失败，随后 User::LeaveIfError -34 | `fdcf6eac9c4c08c6` |
| 16 | QQ阅读 | 1.2.0 | `QQReader_200322AA.exe` | 有 | 扫描中文 TXT、滚动、翻页，重开恢复 1.9%，再翻到 3.7% 正常退出 | `69ea901b7ed6dd54` |
| 17 | 手机QQ2010 / QQInstall | 1.0.0 | `QQInstall_0x2002EF47.exe` | 有 | 安装器退出码 0，未见 QQ 主程序 | `f5cdbfd3f95eb345` |
| 18 | 信安易 / SafeMgr | 3.71.1125 | `AgileBlocker_0x20029966.exe` | 有 | 尚未实现 edbms.dll #159 | `29e1cfade0647ba3` |
| 19 | smartmovie-420.sisx / SmartMovie | 4.20.0 | `SmartMovie_a000b868.exe` | 有 | 非法内存访问 0x0 | `f2308c2e3df6b3f7` |
| 20 | 天天动听3.80 / 天天动听 | 3.80.0 | `TTPodSigned.exe` | 有 | 原版启动图，随后尚未实现 form.dll #58 | `b95a415c880bba3b` |
| 21 | UC浏览器8.2 / UC Browser | 8.2.0 | `UCBrowserEnSigned.exe` | 有 | 原包国家选择、向导、接入点、首页与菜单。未验公网 | `45c3db06d572ef62` |
| 22 | ucplayer-220.sis / UCPlayer - En By Nima79 @FOXPDA | 2.2.0 | `UCPlayer.exe` | 有 | 拒绝联网后进入本地列表、选盘、返回、正常退出，重开保留设置。未验播放 | `ea4836593c4a646a` |
| 23 | 微信4.0 / 微信 | 4.0.0 | `MicroMessenger.exe` | 有 | 原版地球启动图，缺 AMR 编码插件，异常退出时不支持 C++ 局部对象清理 | `078be936447355b7` |
| 24 | 有道词典 / 有道手机词典 | 1.20.0 | `YDDict.exe` | 有 | 离线查 hello、切到 helm，显示中文释义，退出重开读回 1 个文件并再次查词 | `5329bf5fc9b2d307` |
| 25 | 友录 / 友录通讯录 | 1.25.0 | `Youlu_0x2002D119.exe` | 有 | 尚未实现 pbkview.dll #151 | `e345b0153730cc42` |
| 26 | chudadi.sisx / M BOUNCE 鋤大D | 1.3.0 | `Big2_3250.exe` | 有 | 原包中文免责条款。方向键可用，未进局 | `efcd515a6db533e5` |
| 27 | eluosifangkuai.sisx / Tetris | 4.24.63 | `Tetris.exe` | 有 | Marathon 移动、旋转、加速下降得 17 分，退出重开保留语言 | `82fa3e79c0c6cc47` |
| 28 | guojixiangqi.sisx / Chess | 2.0.1 | `GsChess.exe` | 有 | 进入棋局、b2-b3、AI 回应、正常退出。重开恢复棋盘并再次退出 | `6847788d5d4a1785` |
| 29 | hengbanmajiang.sisx / 麻将 | 1.10.0 | `Mahjong.exe` | 有 | 横屏标志和说明页。文字不完整，后续按键触发访存错误 | `94f74650732c3fb1` |
| 30 | hongxindazhan.sisx / Hearts | 1.12.0 | `Hearts.exe` | 有 | 原版试用、单人四人桌、换牌、出牌、电脑跟牌、退出和重开 | `f9bac36d174020c7` |
| 31 | jianjindou.sisx / Bantumi GL | 2.3.0 | `bantumigl.exe` | 有 | 尚未实现 libgles_cm.dll #14 | `af113728a618f6cc` |
| 32 | jiyilikaoyan.sisx / Memory | 1.0.0 | `LibUser_0x2002F75D.exe` | 部分 | 首次自检退出，重开显示 Loading，未进局 | `6ae93c2ab4ce04d4` |
| 33 | keluokezhipai.sisx / Croker | 1.10.0 | `Croker.exe` | 有 | 文件操作超过预算 | `cb218bc4baafd17c` |
| 34 | liujiaofangkuai.sisx / Hex-A-Hop | 1.0.0 | `hexahop.exe` | 有 | 首关四次跳跃、消去绿砖、暂停、退出重开读回设置并再次退出 | `43d3c6d0d79f5517` |
| 35 | mini-golf-3d.sisx / 3D miniGolf | 1.50.0 | `3D_miniGolf.exe` | 有 | User::LeaveIfError -1 | `78bfd7f42cd44d2e` |
| 36 | pintuyouxi.sisx / Jigsaw | 1.0.3 | `LibUser_0x20032CA6.exe` | 有 | 首次自检退出，重开主菜单可选 Play Now，停在儿童锁选项，未进局 | `8a104f4f3c0ca1a2` |
| 37 | shuiguoji.sisx / Slots | 1.19.0 | `Slots.exe` | 有 | 原版试用、单人转轮、虚拟积分结算、退出和重开 | `f2e1a59db94dbd78` |
| 38 | tounaoxunlian1.sisx / AdvBrainTr1 | 1.0.3 | `AdvBrainTr1_20008982.exe` | 有 | 尚未实现 c32.dll #50 | `789ede956aaa10f7` |
| 39 | tupianduipeng.sisx / 图片对对配 | 1.0.0 | `CardMatching_0x200032F0.exe` | 有 | 原包中文免责条款。方向键可用，未进局 | `f81d697c610a8c7c` |
| 40 | zhongguoxiangqi.sisx / Chinese Chess | 2.0.1 | `GsChineseChess_0x20000447.exe` | 有 | 进入棋局、兵进一、AI 回应、正常退出。重开恢复棋盘并再次退出 | `7663e48665e70775` |
| 41 | 都市赛车2 / Asphalt2 | 1.0.1 | `asphalt2_full.exe` | 有 | INSTANT PLAY、左右转向、暂停、退出，重开恢复档案并核对备份 | `dbaaeaf1ad009d87` |
| 42 | 刺客信条HD / Assassin's Creed | 1.0.8 | `ascd.exe` | 有 | 开场版权页，后续单帧指令超过预算 | `2a8b78f481690c3c` |
| 43 | 3D兄弟连 / BIA3D | 1.0.2 | `BIA3D-EIB_2MB.exe` | 有 | 首关、射击、移动、菜单退出、刷新继续和再次退出通过 | `1d1e46ceef5e5e44` |
| 44 | 赤壁 | 5.0.0 | `sanguo_s60_3rd.exe` | 有 | 本轮 14 秒未出画面，ipc 曾延长到 125 秒 | `e9088b5623ecf21e` |
| 45 | 毁灭战士汉化版 / 毁灭战士-RedZest | 1.0.0 | `c2doomexe.exe` | 有 | 退出码 0，未见画面 | `58c9d8e33ef99c65` |
| 46 | 法拉利GT(未签名) / Ferrari GT Evolution | 1.0.5 | `Ferrari.exe` | 有 | 系统调用超过预算 | `46b2e32ad989c579` |
| 47 | 伏魔 / muo | 1.0.0 | `muo.exe` | 有 | 尚未实现 libgles_cm.dll #14 | `74fd4571e46a2384` |
| 48 | 极品飞车无间风云 / Need for Speed Undercover | 17.0.14 | `Need for Speed Undercover.exe` | 有 | 尚未实现 mediaclientvideo.dll #20 | `a7714dd2b75b0923` |
| 49 | 实况足球2009 / Real Football 2009 | 1.0.5 | `RFSymbian.exe` | 有 | 德国对波兰开球、比赛计时、暂停、退出比赛，重开恢复文件回到菜单 | `147ce70ffc18ccf0` |
| 50 | 口袋桌球 / MicroPool S60 | 5.9.0 | `MicroPool.EXE` | 有 | US-8 开球、撞散球堆、暂停、放弃本局，退出重开读回设置并再次退出 | `98263c76b12ef40e` |
| 51 | 波斯王子零 / Prince of Persia HD | 1.0.4 | `pop0_symbian.exe` | 有 | 浏览器第一章移动、挥剑和暂停。内核另验跳跃、攀爬、菜单退出和重开继续 | `07e96c96cb04cccd` |
| 52 | 七夜 / 7Days | 0.1.1 | `Symbian3rd.exe` | 有 | 本轮 14 秒未出画面，ipc 曾延长到 125 秒 | `6b041ae22ac9b1a7` |
| 53 | 傲气雄鹰 / SkyForce - BiNPDA | 1.22.0 | `SkyForce.exe` | 有 | 选择难度与飞机、第一关左右移动、得分、菜单退出和重开恢复语言。未验高分 | `71263de6e77509a3` |
| 54 | 古墓丽影传奇 / Tomb Raider: Legend | 1.0.9 | `TRL.exe` | 有 | 非法内存访问 0x0 | `6bc845063fe621bc` |
| 55 | 祖玛大战 / ZUMA | 0.1.1 | `TSysGuide.exe` | 有 | User::LeaveIfError -1 | `a29dd777c9e8505b` |
| 56 | FIFA 2008中文 / EA SPORTS FIFA 08 | 1.0.16 | `FIFA08.exe` | 无 | 简中主菜单，选快速比赛遇到整数除零，未开球 | `ed1a6a7541c45dc9` |
| 57 | LCG Jukebox | 2.76.0 | `LCGJukebox.exe` | 有 | 非法内存访问 0x17d8735c | `917581e0cc164a8e` |
| 58 | 四人麻将 / M BOUNCE 麻雀 | 1.3.0 | `MahJong_N73.exe` | 有 | 原包中文免责条款。方向键可用，未进局 | `d90dcc950f563161` |
| 59 | Opera Mobile(未签名) / Opera Mobile | 12.0.2255 | `OperaMobile.exe` | 有 | 尚未实现 bafl.dll #287 | `40f7ae9927ed80a0` |
| 60 | 超级玛丽 / SuperMario Reverse | 1.5.3 | `SuperTux.exe` | 有 | 尚未实现 libpthread.dll #31 | `4e5002e239b713a1` |
| 61 | 坦克大战(未签名) / My Little Tank | 1.14.0 | `MLT.exe` | 有 | 当前调用条件暂不支持 fbscli.dll #117，位图指针为空 | `8a82d38956d7093f` |
| 62 | X-plore | 1.64.0 | `Xplore.exe` | 有 | 非法内存访问 0x570aa5c | `283c9a0b952e9f95` |
| 63 | PythonScriptShell_1.9.6_3_0.sis / PythonScriptShell | 1.9.6 | `PythonScriptShell_0x20022eed.exe` | 有 | 尚未实现 iaupdateapi.dll #21 | `2445986d09fc6800` |
| 64 | Python_1.9.6_fixed.sis / Python runtime | 1.9.6 | `kf_python_launcher.exe` | 无 | 尚未实现 libc.dll #594 | `4331b00db093f118` |
| 65 | pymo_v1_1_1_S60_MR.sis / pymo | 1.1.1 | `pymo_0xec05457c.exe` | 有 | 尚未实现 iaupdateapi.dll #21 | `b55cf55343fc3269` |
