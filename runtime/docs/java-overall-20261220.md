# Java 137 个失败样本复核总表

本地内核 006fa0f，离线 Chrome。每个原包按导出 ID 和 SHA-256 核对。启动短测只覆盖 worker 就绪后 3 秒。操作结果来自[原故障点复测](java-failure-points.md)，两款发音词典空查询仍可能出错。联网项依据原报告初分，未验证服务状态。表中每个版本只列一次。

## 仍需重走原操作 53

|名称|样本 ID|短测结果|
|---|---|---|
|宠物王国2-紫|pet-kingdom-2|observed|
|新牧场物语·初夏篇|new-ranch-summer|observed|
|模拟人生 3|sims-3|observed|
|WeChat S40 版|wechat-s40|observed|
|ET-轰天决战之骇客任务|et-cn|observed|
|红色警戒潜龙谍影|owoemu-33|observed|
|红色警戒2帝国之辉|owoemu-38|observed|
|战国飞龙|owoemu-48|observed|
|幻想之城-失落的封印|owoemu-254|observed|
|武当七侠|owoemu-443|observed|
|火焰之纹章1圣火徽章|owoemu-450|observed|
|火焰之纹章3纹章传说-初章|owoemu-464|observed|
|超级大明星麻将2|owoemu-633|observed|
|精武少年-快打小旋风|owoemu-700|observed|
|开心农场|owoemu-706|observed|
|漫画奥之细道|owoemu-790|observed|
|姬爆无双|owoemu-881|observed|
|生化危机|owoemu-1795|observed|
|恶魔猎手2|owoemu-2014|observed|
|机甲神兵|owoemu-1503|observed|
|生化尖兵-希魔复活|owoemu-2375|observed|
|超热血天神|owoemu-1454|observed|
|丛林奇兵2|owoemu-1600|observed|
|仙剑奇侠传-英雄剑|owoemu-2436|observed|
|寂静岭2|owoemu-2942|observed|
|动作冒险海盗王|owoemu-3235|observed|
|变脸相机|app-phoneky-26683|observed|
|酷狗叮咚|app-phoneky-26002|observed|
|手机酷狗|app-phoneky-2965|observed|
|发音双解词典 1.0.5|app-jarchive-bfd79514|observed|
|发音英汉双解词典 1.0.4|app-jarchive-1bdc3bc5|observed|
|河马读书 1.0.06|app-jarchive-0ae9321b|observed|
|音乐之友2 2.0.2|app-jarchive-d4b04a79|observed|
|音乐地图 1.0.10|app-jarchive-9d831af0|observed|
|139邮箱 3.6.7|app-jarchive-fb6a24b2|observed|
|开心桌面 1.5.4|app-jarchive-b2b17d52|observed|
|维信 0.99|app-jarchive-7a2fa469|observed|
|发音双解词典 1.0.6|app-jarchive-76ddfaf0|observed|
|发音英汉双解词典 1.0.4版2|app-jarchive-8bc34a25|observed|
|音乐地图 1.0.5|app-jarchive-d05ff61a|observed|
|139邮箱 3.6.8|app-jarchive-3f070ff9|observed|
|上网 1.0.55版2|app-jarchive-e0386881|observed|
|开心桌面 1.5.5|app-jarchive-8cc1efe2|observed|
|发音英汉双解词典 1.0.5|app-jarchive-a23d084a|observed|
|手机导航 5.1.01版3|app-jarchive-b8516911|observed|
|上网 1.4.2|app-jarchive-5c49d5b3|observed|
|开心网 1.5.4|app-jarchive-e71291b0|observed|
|幻剑书吧 1.0.7版2|app-jarchive-88aa9c55|observed|
|移动证券 1.0.5|app-jarchive-88588c29|observed|
|开心网 1.5.5|app-jarchive-e94e7f5f|observed|
|移动证券 2.1.0|app-jarchive-5c89e42b|observed|
|牛津發聲英漢詞典 2.1.10|app-jarchive-a11d677e|observed|
|复读快车 1.0.0|app-jarchive-83264e50|observed|

## 本次短测异常 15

|名称|样本 ID|短测结果|
|---|---|---|
|都市摩天楼|tower-bloxx|尚未实现类 javax/microedition/m3g/Graphics3D|
|魔方|magicubes|尚未实现类 javax/microedition/m3g/Appearance|
|鬼泣3D|owoemu-2335|尚未实现类 com/mascotcapsule/micro3d/v3/Vector3D|
|世界时钟 2.1.0|app-jarchive-9b03ce70|尚未实现类 com/mascotcapsule/micro3d/v3/Graphics3D|
|新闻阅读器 1.2.4|app-jarchive-a015a4e0|尚未实现类 javax/xml/parsers/SAXParserFactory|
|河马读书 2.0.0|app-jarchive-1bdf33ab|Java 异常：java/lang/NullPointerException: |
|世界时钟 2.1.2|app-jarchive-7e8638a0|尚未实现类 com/mascotcapsule/micro3d/v3/Graphics3D|
|新闻阅读器 1.2.5|app-jarchive-746871e3|尚未实现类 javax/xml/parsers/SAXParserFactory|
|世界时钟 2.1.4|app-jarchive-131ad97c|尚未实现类 com/mascotcapsule/micro3d/v3/Graphics3D|
|世界时钟 2.1.5|app-jarchive-11ed7c31|尚未实现类 com/mascotcapsule/micro3d/v3/Graphics3D|
|世界时钟 2.1.5版2|app-jarchive-8cad54d3|尚未实现类 com/mascotcapsule/micro3d/v3/Graphics3D|
|世界时钟 2.8.2|app-jarchive-62e18fdc|尚未实现类 com/mascotcapsule/micro3d/v3/Graphics3D|
|世界时钟 2.8.2版2|app-jarchive-27005f45|尚未实现类 com/mascotcapsule/micro3d/v3/Graphics3D|
|照片助手 1.1.5|app-jarchive-ad200ca0|Java 异常：java/lang/NumberFormatException: |
|新聞閱讀器 1.2.4|app-jarchive-244985cd|尚未实现类 javax/xml/parsers/SAXParserFactory|

## 已越过原故障点 26

|名称|样本 ID|短测结果|
|---|---|---|
|仙剑奇侠传-2004|paladin-2004|observed|
|幻想战国|fantasy-warring-states|observed|
|幻想战国2|fantasy-warring-states-2|observed|
|恶魔城RPG-血之召唤|castlevania-rpg-blood-summon|observed|
|天卦伏魔录2|tiangua-fumolu-2|observed|
|末日启示录|owoemu-151|observed|
|末日启示录2012|owoemu-157|observed|
|天卦伏魔录3-天城奇侠传|owoemu-575|observed|
|星辰之战圣战|owoemu-1169|observed|
|恋爱问答-水之恋歌|owoemu-1934|observed|
|极品飞车-无间风云|owoemu-2686|observed|
|魔兽争霸之洛丹伦的灾难|owoemu-3078|observed|
|简明英汉双解词典 1.0.4|app-jarchive-1f9dacd2|observed|
|英汉双解词典 1.0.0|app-jarchive-3bbb0e57|observed|
|音乐天堂 1.2.4|app-jarchive-abdd774a|observed|
|英汉双解词典 1.0.0版2|app-jarchive-dde368fc|observed|
|音乐之友2 2.0.5|app-jarchive-57565a72|observed|
|音乐天堂 1.2.5|app-jarchive-0c40ff69|observed|
|照片助手 1.0.4|app-jarchive-2fe236ef|observed|
|音乐天堂 1.2.6|app-jarchive-2d945e3d|observed|
|发音英汉双解词典 1.0.7|app-jarchive-9f616981|observed|
|音乐天堂 1.2.7|app-jarchive-398235f3|observed|
|发音英汉双解词典 1.1.0|app-jarchive-ce691e28|observed|
|照片助手 1.0.6|app-jarchive-d7310a25|observed|
|音乐天堂 1.2.8版2|app-jarchive-de158436|observed|
|照片助手 1.1.0版2|app-jarchive-d0d0510c|observed|

## 下载、许可或付费提示 9

|名称|样本 ID|短测结果|
|---|---|---|
|红色警戒-杀戮空间|owoemu-43|observed|
|发音英汉词典 1.1.6|app-jarchive-74a20c45|observed|
|千阅书苑 1.0.0|app-jarchive-32d79515|observed|
|照片助手 1.0.3|app-jarchive-758b9845|observed|
|发音英汉词典 1.1.6版2|app-jarchive-6c87555a|observed|
|照片助手 1.0.3版2|app-jarchive-dc73f25b|observed|
|发音英汉词典 1.1.6版3|app-jarchive-cb6b21fb|observed|
|照片助手 1.0.4版2|app-jarchive-8bd8da49|observed|
|照片助手 1.0.6版2|app-jarchive-c776f30e|observed|

## 交互后崩溃或不稳定 3

|名称|样本 ID|短测结果|
|---|---|---|
|幻魔三国志|owoemu-2056|observed|
|照片助手 1.0.7|app-jarchive-873f625d|observed|
|照片助手 1.1.0|app-jarchive-7c805b81|observed|

## 原报告涉及联网或登录 31

|名称|样本 ID|短测结果|
|---|---|---|
|手机阅读 1.02|app-jarchive-2d57b8a8|observed|
|迷你书 2.2.3|app-jarchive-9ccc3723|observed|
|手机电视 1.0|app-jarchive-7746e73e|observed|
|手机导航 5.1.01|app-jarchive-7e75b9f9|observed|
|即时通信 1.0.15|app-jarchive-684493fa|observed|
|飞信 1.0.17|app-jarchive-5a814a32|observed|
|手机阅读 1.50|app-jarchive-7550a081|observed|
|迷你书 2.2.3版2|app-jarchive-37cfaa05|observed|
|手机电视 1.1|app-jarchive-861a1ce7|observed|
|移动证券 1.0.2|app-jarchive-85cd473a|observed|
|即时通信 1.0.16|app-jarchive-432f4c46|observed|
|维信 1.0.8|app-jarchive-fff93f6d|observed|
|飞信 1.0.17版2|app-jarchive-8863d39f|observed|
|迷你书 2.2.3版3|app-jarchive-0bc080aa|observed|
|移动证券 1.0.2版2|app-jarchive-3b4d9eeb|observed|
|即时通信 1.0.16版2|app-jarchive-7d05fcb0|observed|
|维信 2.0.0|app-jarchive-2dbc4200|observed|
|飞信 1.0.17版3|app-jarchive-f54dfc5a|observed|
|移动证券 1.0.2版3|app-jarchive-72d7c2d7|observed|
|即时通信 1.0.17|app-jarchive-3e0a221a|observed|
|维信 3.1.6|app-jarchive-cc45102d|observed|
|飞信 2.0.0|app-jarchive-46761363|observed|
|即时通信 1.0.17版2|app-jarchive-12025a6d|observed|
|飞信 2.0.0版2|app-jarchive-73b662c6|observed|
|移动证券 1.8.0|app-jarchive-d9555014|observed|
|即时通信 1.0.17版3|app-jarchive-8c319eb9|observed|
|飞信 2.0.0版3|app-jarchive-bb53e3ce|observed|
|飞信 2.1.0|app-jarchive-6c8082a5|observed|
|飞信 2.1.0版2|app-jarchive-f0ca410d|observed|
|飞信 2.2.0|app-jarchive-58f243b3|observed|
|飞信 3.4.2|app-jarchive-2fd8bd1b|observed|
