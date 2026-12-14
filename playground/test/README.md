# Playground 离线兼容性回归

在仓库根目录运行。需要 Node.js 22.12+、runtime 的开发依赖（含 Playwright）、一个可用的 Chromium 或 Chrome，以及已构建的 `playground/site`。如果尚未构建，使用仓库的 `./mvnw package`。测试开始后不需要后端服务或公网。

```sh
node playground/test/compatibility.mjs
```

脚本通过 Playwright 拦截请求，只从生产构建目录读取静态文件。各平台使用独立的临时浏览器上下文，重新打开时保留当前测试的 IndexedDB，不访问日常浏览器存档。优先使用已安装的 Playwright Chromium，其次为系统 Chrome。可通过 `RETRO_BROWSER=chrome` 指定浏览器通道。

| 平台 | 输入与检查内容 |
| --- | --- |
| Java ME | 本地 `samples/counter/counter.jar`。按 F1 触发表单命令，检查计数、LCD 重绘、RMS 记录和重新打开后的计数。 |
| MRP | 内置 `probe.mrp`。检查方向键移动前后的绿色方块位置，按 Enter 得分，检查 `score.dat` 和重启后的分数区域。 |
| NES | 内置 `checker.nes`。按住和松开 A 检查棋盘颜色，用方向键改变电池计数，验证前两个存档槽位独立、第三个为空，重启后读取第一个槽位并验证计数回退。 |
| Nokia S40 | 可选的本地 RM-303 固件。检查 LCD 输出、按键反馈和停止。已识别的 09.42 组合另测原厂菜单及共享卡。 |

如需验证 S40，将自行持有的同版本固件放在仓库外的目录中。目录内应各有一个 `.mcusw`、`.ppm` 和 `.image` 文件。后两者支持地区后缀，如 `.ppm_cn`。不要提交或发布固件。

```sh
RETRO_RM303_DIR=/path/to/rm303 node playground/test/compatibility.mjs
```

当 MCU、PPM R 和红色内容包的 SHA-256 都匹配脚本中的 `rm303Red` 时，脚本先在临时共享卡根目录创建 `RXTEST42`。09.42 启动后，脚本从待机画面打开原厂菜单，进入事务管理器（Organiser）并返回，再从应用（Apps）打开卡（NO NAME）和 `RXTEST42`，最后逐级返回待机。测试校验 LCD 软键区、标题和选中序号的像素摘要。开机等待待机的上限为 90 秒，方向键或确认键超时后，只有校验区域仍与按键前相同时才重试一次。其他固件组合保留方向键和 LCD 变化检查。

标准输出和 `playground/target/compatibility/report.json` 包含浏览器版本、入口 HTML 及样例的 SHA-256、各阶段的耗时（毫秒）、用例状态、失败或跳过原因。耗时仅供同环境比较。报告不包含固件内容、存档或截屏。

未设置 `RETRO_RM303_DIR` 时固件用例为 `skipped`，其余用例继续执行。显式指定目录但文件不完整、程序异常、存档不匹配或超时均为 `failed`。任一用例失败或环境初始化失败时命令返回非零状态。

## 浏览器交互

| 命令 | 检查范围 |
| --- | --- |
| `npm run test:card` | 390 和 1280 像素宽度下导入三个样本，在子目录启动、切换和返回，核对本地文件与卡内文件能读取同一份 RMS 进度。 |
| `node playground/test/capture.mjs` | 导出的 PNG 和无声视频、暂停和卸载时停止录制。 |
| `node playground/test/offline.mjs` | 离线启动、更新完整性、缓存隔离和本地文件入口。 |

在 `runtime` 目录执行 `npx playwright test test/browser` 检查 LCDUI、跨站存档隔离、NES Worker 和 MTK 手机按键热区。GitHub Actions 的 Retro compatibility 工作流会在拉取请求或手动运行时构建并执行回归。

## 本地验收记录

2026-12-13，Linux、桌面 Chrome 159.0.8154.58，生产构建。下列时间为一次完整用例的墙钟耗时，包含页面加载、交互、重开、等待画面稳定等步骤，不能作为单独的开机速度或帧率指标。复测时以报告中相同版本和相同阶段的多次结果为准。

| 样本 | 耗时 | 结果 |
| --- | ---: | --- |
| Pocket Counter | 1.83 s | 软键修改计数，重开恢复 RMS |
| MRP Pocket Blocks | 1.94 s | 方块移动、得分和读取存档 |
| NES 棋盘测试卡 | 4.31 s | 画面响应、计数回退与槽位隔离 |
| Nokia 5310 RM-303 09.42 红色版 | 40.22 s | 开机、事务管理器、应用列表、共享卡测试目录、回到待机和停止 |

手机布局使用 Chrome 模拟视口验证。手柄输入使用模拟的标准控制器，仍需实体手柄和移动设备验证系统配对、横竖屏、离线安装及持续录制。卡内程序由试玩台启动，S40 原厂菜单只验证目录浏览。后续整机工作包括验证固件内安装与退出、[MT6225 真机时序与开机](../../runtime/docs/mt6225.md)及更多手机型号。Java ME 和 MRP 还需扩大真实软件样本、音频时序和长时间运行覆盖。
