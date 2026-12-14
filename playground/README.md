# Retro Playground

本地试玩或私有服务器可运行 Playground JAR，需要 Java 17 或更新版本。

```sh
java -jar retro-software-playground-0.0.1-SNAPSHOT.jar
```

浏览器打开 http://localhost:6068/ 。服务绑定 0.0.0.0。首个参数可指定端口，第二个参数可指定含有 rm303.1、rm303.2、rm303.3 的本地固件预设文件。本机回环地址可以访问这些预设。在线试玩资源通过本服务向 soft.pxmux.com 转发请求。

从源码构建时，在仓库根目录运行 `./mvnw clean package`。可执行 JAR 位于 `playground/target/`。

## AWS Lambda Function URL

AWS 上的正式试玩站使用对外域名 `retro-play.hibegin.com`，发布后通过该域名检查试玩页。 [Retro Playground](https://retro-play.hibegin.com/)

GitHub Actions 手动运行 `Build Playground Lambda ZIP`。它在 Amazon Linux 2023 x86_64 上用 GraalVM 25 Native Image 编译 Playground，将试玩资源嵌入原生程序，并从部署 ZIP 启动 SWS Lambda 入口，在模拟 Runtime API 上逐个比对静态文件及其内容类型。从该次运行的 Artifacts 下载 `retro-software-playground-0.0.1-SNAPSHOT-lambda.zip`，直接将下载的文件上传到 Lambda。ZIP 根目录是可执行文件 `bootstrap`。

在 Lambda 控制台创建函数，选择以下配置。公开试玩站的 Function URL 鉴权选 `NONE`。后续版本更新同一个函数的代码包。

| 设置 | 值 |
| --- | --- |
| 运行时与架构 | `provided.al2023`、`x86_64` |
| Handler | `bootstrap` |
| 环境变量 | `SWS_LAMBDA_INVOKE_MODE=RESPONSE_STREAM` |
| Function URL 调用模式 | `RESPONSE_STREAM` |
| 函数超时 | 可先设为 120 秒，覆盖上游读取与镜像传输 |

浏览器向 Playground 同源请求固件。Playground 从 soft.pxmux.com 分块读取，SWS Lambda 模块通过 Runtime API 将二进制响应流送回浏览器。Lambda 单次流式响应上限为 200 MB，前 6 MB 之后带宽上限为 2 MB/s。网页使用清单中的 SHA-256 校验下载结果。从旧部署迁移时，移除 Lambda Web Adapter Layer、`AWS_LAMBDA_EXEC_WRAPPER` 和 `AWS_LWA_*` 配置。见 [AWS Lambda 响应流配额](https://docs.aws.amazon.com/lambda/latest/dg/configuration-response-streaming.html)。

## 体验与验证

- Java ME 默认试玩《蹦球传说》。游戏 JAR 从同源转发地址下载并校验版本，AI 重绘入口会加载对应素材包。
- MRP 示例支持触屏、按键、WAV 和存档。NES 提供虚拟手柄和即时存档。
- Nokia 5310 可运行 09.42 网络镜像或用户导入的固件。原厂浏览器访问互联网、基带注册和信号强度模拟为暂缓项。
- 在共享卡管理器导入的文件，可从 Java ME 的 E: 盘和 RM-303 的 256 MiB FAT16 卡访问。

## 播放器与存储卡

在「共享 microSD 存储卡」导入一个 JAR、MRP 或 NES 文件并选中它即可启动，单个程序上限 32 MiB。退出后回到原目录。更换文件名不会影响同一程序的进度。从设置中的存储卡切换程序前，先保存当前进度。试玩台负责选择和运行文件，原厂固件可浏览共享目录。

运行 Java ME、MRP 或 NES 时可在「运行设置」中展开「当前软件按键」修改键位。标准手柄由浏览器识别，连接方式见[输入说明](../runtime/docs/gamepad.md)。NES 有三个即时存档槽，旧存档保留在槽位 1。快进时每次绘制推进两帧并临时静音，恢复原速后重新播放声音。

运行画面可导出 PNG。浏览器提供 MediaRecorder 和画布录制接口时，还可保存无声视频。录制在暂停、切换到后台、退出或达到 3 分钟或 32 MiB 限制时结束。首次加载完成后，可用「口袋计数器」验证离线 Java 运行与 RMS 恢复。见[离线范围](OFFLINE.md)和[验证方法](test/README.md)。
