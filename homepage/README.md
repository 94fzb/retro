# Retro Software 主页

项目主页介绍 Retro Software Runtime 支持的平台与设备接口，并通过《蹦球传说》等演示展示运行效果。页面使用 React、TypeScript、Ant Design 和 Vite。

## 自行部署 Playground（游玩场）

`retro-software-runtime` 为宿主应用提供模拟器内核和设备接口，由宿主决定如何呈现画面与操作界面。如需在自己的电脑或服务器上运行 Playground，请启动可执行的 `retro-software-homepage` JAR。它提供试玩界面、本地文件入口、共享存储卡管理和硬件验证。

从源码构建需要 JDK 17+、Node.js 22.12+ 和 npm。在仓库根目录执行以下命令。

```sh
./mvnw -f build/pom.xml clean package
java -jar homepage/target/retro-software-homepage-0.0.1-SNAPSHOT.jar
```

访问 http://localhost:6068/ 。服务绑定 0.0.0.0。局域网设备使用服务器 IP 访问。第一个命令行参数可指定端口，第二个可指定本地固件预设 properties 文件，使用 rm303.1、rm303.2 和 rm303.3 指向 MCU、PPM 和 IMAGE。本机回环地址可以读取这些预设。

Maven 解析 `com.hibegin:retro-software-runtime:0.0.1-SNAPSHOT`，应用编译时使用 JAR 中的模块和类型声明。单独开发前端时，在仓库根目录运行 `./mvnw install`，然后进入 `homepage/` 运行 `../mvnw initialize`、`npm ci`、`npm run dev`。开发 JAR 与 Vite 服务都对网络固件、试玩游戏和 AI 素材提供同源转发，数据来自 soft.pxmux.com。

## 体验与验证

- Java ME 默认试玩《蹦球传说》。游戏 JAR 从同源转发地址下载并校验版本，AI 重绘入口会加载对应素材包。
- MRP 示例支持触屏、按键、WAV 和存档。NES 提供虚拟手柄和即时存档。
- Nokia 5310 可运行 09.42 网络镜像或用户导入的固件。原厂浏览器访问互联网、基带注册和信号强度模拟为暂缓项。
- 在共享卡管理器导入的文件，可从 Java ME 的 E: 盘和 RM-303 的 256 MiB FAT16 卡访问。

项目原创代码采用 Apache-2.0。第三方许可见 THIRD_PARTY.md。

项目主页的导航、设置面板和视觉样式由本应用提供。其他宿主可以复用 runtime 的设备与会话接口，自行选择 UI 库和字体配置。Nokia 5310 外壳与 LCDUI Canvas 可按需采用。
