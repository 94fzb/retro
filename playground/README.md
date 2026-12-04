# Retro Software Playground

官方试玩站与私有部署使用同一个可执行 JAR。运行需要 Java 17 或更新版本。

```sh
java -jar retro-software-playground-0.0.1-SNAPSHOT.jar
```

浏览器打开 http://localhost:6068/ 。服务绑定 0.0.0.0。首个参数可指定端口，第二个参数可指定含有 rm303.1、rm303.2、rm303.3 的本地固件预设文件。本机回环地址可以访问这些预设。在线试玩资源通过本服务向 soft.pxmux.com 转发请求。

从源码构建时，在仓库根目录运行 `./mvnw -f build/pom.xml clean package`。可执行 JAR 位于 `playground/target/`。

## 体验与验证

- Java ME 默认试玩《蹦球传说》。游戏 JAR 从同源转发地址下载并校验版本，AI 重绘入口会加载对应素材包。
- MRP 示例支持触屏、按键、WAV 和存档。NES 提供虚拟手柄和即时存档。
- Nokia 5310 可运行 09.42 网络镜像或用户导入的固件。原厂浏览器访问互联网、基带注册和信号强度模拟为暂缓项。
- 在共享卡管理器导入的文件，可从 Java ME 的 E: 盘和 RM-303 的 256 MiB FAT16 卡访问。
