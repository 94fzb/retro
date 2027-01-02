import {useLayoutEffect,useState,type ComponentPropsWithoutRef} from 'react';

type Props=Omit<ComponentPropsWithoutRef<'img'>,'src'|'srcSet'> & {icon?:Blob;fallback:string};

/** Optional image view. Never reuse a previous selection's URL or leak it on unmount. */
export function PackageIcon({icon,fallback,onError,alt='',...props}:Props){
  const [image,setImage]=useState<{source:Blob;url:string}>();
  useLayoutEffect(()=>{
    if(!icon){setImage(undefined);return;}
    const url=URL.createObjectURL(icon);
    setImage({source:icon,url});
    return ()=>URL.revokeObjectURL(url);
  },[icon]);
  const src=image&&image.source===icon?image.url:fallback;
  return <img {...props} key={src} src={src} alt={alt} onError={event=>{
    if(src!==fallback)setImage(current=>current?.url===src?undefined:current);
    onError?.(event);
  }}/>;
}
