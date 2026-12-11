import {AppstoreOutlined, ControlOutlined, MobileOutlined, ApiOutlined} from '@ant-design/icons';

export const environments = {
  java:{
    name:'Java ME',
    format:'JAR',
    badge:'MIDP 2.0',
    demo:'蹦球传说 · AI 重绘',
    icon:MobileOutlined,
    description:'试玩《蹦球传说》与 AI 重绘版，也可打开自己的 JAR。',
  },
  mrp:{
    name:'MRP',
    format:'MRP',
    badge:'ARM · 触屏',
    demo:'方块采集 · WAV 音频',
    icon:AppstoreOutlined,
    description:'启动冒泡应用，用键盘或触屏操作，试听原程序的 WAV 音频。',
  },
  nes:{
    name:'NES',
    format:'NES',
    badge:'8 位卡带',
    demo:'棋盘测试卡 · 即时存档',
    icon:ControlOutlined,
    description:'载入 8 位卡带，使用虚拟手柄，随时保存和恢复进度。',
  },
  firmware:{
    name:'手机固件',
    format:'RM-303',
    badge:'Nokia S40',
    demo:'Nokia 5310 · 09.42',
    icon:ApiOutlined,
    description:'从网络镜像或本地文件启动 Nokia 5310 原厂固件。',
  },
} as const;
export type Environment = keyof typeof environments;
export const repository='https://github.com/94fzb/retro';
