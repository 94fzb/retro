// Folder URLs and display paths used by Chinese Series 40 MIDlets.
export const nokiaFolders={
  photos:['predefgallery/predefphotos','多媒体资料/照片'],
  videos:['predefgallery/predefvideos','多媒体资料/视频短片'],
  graphics:['predefgallery/predefgraphics','多媒体资料/图像'],
  tones:['predefgallery/predeftones','多媒体资料/提示音'],
  music:['predefgallery/predefmusic','多媒体资料/音乐文件'],
  recordings:['predefgallery/predefrecordings','多媒体资料/录音'],
  themes:['predefgallery/predefthemes','多媒体资料/主题元素'],
};
export interface Ringtone {name: string; size: number; load: () => Promise<Uint8Array>}
export function nokiaVolume(tracks: Ringtone[]=[]){
  const files: Record<string, import('../../platform/j2me').PhoneFile & {size?:number;load?:Ringtone['load']} >={},properties: Record<string,string>={'fileconn.dir.memorycard':'file:///E:/','fileconn.dir.memorycard.name':'/存储卡/'};
  const directory={directory:true,modified:0,hidden:false,readable:true,writable:false};
  files['/C:']=directory;files['/C:/predefgallery']=directory;
  for(const [key,[path,name]] of Object.entries(nokiaFolders)){
    files['/C:/'+path]=directory;
    properties['fileconn.dir.'+key]='file:///C:/'+path+'/';
    properties['fileconn.dir.'+key+'.name']='/'+name+'/';
  }
  const tones='/C:/'+nokiaFolders.tones[0]+'/';
  files[tones+'predefalerttones']=directory;files[tones+'predefringtones']=directory;
  for(const track of tracks)files[tones+'predefringtones/'+track.name]={...directory,directory:false,size:track.size,load:track.load};
  return {files,properties};
}
