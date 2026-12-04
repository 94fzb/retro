import {AppstoreOutlined, ControlOutlined, MobileOutlined, ApiOutlined} from '@ant-design/icons';

export const environments = {
  java:{name:'Java ME', format:'JAR', icon:MobileOutlined, description:'运行 MIDlet，体验 Canvas 界面、RMS 存档与游戏重绘。'},
  mrp:{name:'MRP', format:'MRP', icon:AppstoreOutlined, description:'启动冒泡应用，用键盘或触屏操作，试听原程序的 WAV 音频。'},
  nes:{name:'NES', format:'NES', icon:ControlOutlined, description:'载入 8 位卡带，使用虚拟手柄，随时保存和恢复进度。'},
  firmware:{name:'手机固件', format:'RM-303', icon:ApiOutlined, description:'从网络镜像或本地文件启动 Nokia 5310 原厂固件。'},
} as const;
export type Environment = keyof typeof environments;
export const repository='https://github.com/94fzb/retro-software-runtime';
