# Retro Software Quick Start

Retro Software 的独立项目首页和开发验证应用。可以在线运行 Java ME、MRP、NES、Nokia RM-303，或上传本地软件与固件。进入「硬件验证」可查看共享 microSD、模拟 SIM、电量和声音输出。页面使用 React、TypeScript、Ant Design 和 Vite。

## 本地启动

准备 JDK 17+、Node.js 22.12+ 和 npm。首次使用时在 runtime 源码目录运行 `./mvnw clean install`。在本工程运行以下命令。

```sh
./mvnw clean package
java -jar target/retro-software-quickstart-0.0.1-SNAPSHOT.jar
```

访问 http://localhost:6068/ 。服务绑定 0.0.0.0。局域网设备使用服务器 IP 访问。第一个命令行参数可指定端口，第二个可指定本地固件预设 properties 文件，使用 rm303.1、rm303.2 和 rm303.3 指向 MCU、PPM 和 IMAGE。本机回环地址可以读取这些预设。

Maven 解析 `com.hibegin:retro-software-runtime:0.0.1-SNAPSHOT`，应用编译时使用 JAR 中的模块和类型声明。开发前端时运行 `./mvnw initialize`、`npm ci`、`npm run dev`。开发 JAR 与 Vite 服务都对网络固件、试玩游戏和 AI 素材提供同源转发，数据来自 soft.pxmux.com。

## 体验与验证

- Java ME 运行 Pocket Counter 可验证 Canvas 表单和 RMS 持久化，并可用《蹦球传说》体验按版本加载的 AI 素材。
- MRP 示例支持触屏、按键、WAV 和存档。NES 提供虚拟手柄和即时存档。
- Nokia 5310 可运行 09.42 网络镜像或用户导入的固件。原厂浏览器访问互联网、基带注册和信号强度模拟为暂缓项。
- 在共享卡管理器导入的文件，可从 Java ME 的 E: 盘和 RM-303 的 256 MiB FAT16 卡访问。

项目原创代码采用 Apache-2.0。第三方许可见 THIRD_PARTY.md。

Quick Start 的导航、设置面板和视觉样式由本应用提供。其他宿主可以复用 runtime 的设备与会话接口，自行选择 UI 库和字体配置。Nokia 5310 外壳与 LCDUI Canvas 可按需采用。
