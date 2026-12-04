# Retro

Retro 在浏览器中运行经典手机软件、游戏和固件。同一仓库维护三个模块。

| 模块 | 职责与交付 |
| --- | --- |
| [homepage](homepage/README.md) | Cloudflare Pages 上的静态官网。介绍平台，直接链接到官方 Playground。 |
| [runtime](runtime/README.md) | 浏览器运行库和设备接口。以 Maven JAR 供 Playground、ZrLog 插件与其他宿主集成。 |
| [playground](playground/README.md) | 日常开发和兼容性验证的试玩应用，可独立部署。官方服务的部署目标是 AWS Lambda。 |

## 在 Playground 开发

在仓库根目录使用 JDK 17+、Node.js 22.12+ 和 npm 构建运行库及试玩服务。

```sh
./mvnw clean package
java -jar playground/target/retro-software-playground-0.0.1-SNAPSHOT.jar
```

打开 http://localhost:6068/ 试玩。修改运行库后，使用 `./mvnw -pl runtime install` 将同一版本安装到本机 Maven 仓库，再从 ZrLog 插件验证集成。插件自行提供 UI、设置和业务逻辑。内部开发版本为 `com.hibegin:retro-software-runtime:0.0.1-SNAPSHOT`。确定对外发布时，将 runtime 的正式版本发布到 Maven Central，由宿主显式升级依赖。

静态主页可单独执行 `npm ci` 和 `npm run build:homepage` 构建。Cloudflare Pages 使用 `homepage/site` 作为输出目录，通过 `VITE_PLAYGROUND_URL` 配置官方试玩地址。
