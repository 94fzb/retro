/** Display-only X.509 metadata, never an assertion of signer identity or trust. */
export interface SisCertificate {
  readonly subject?:string;
  readonly issuer?:string;
  readonly notBefore?:string;
  readonly notAfter?:string;
}

export function isoDate(year:number,month:number,day:number,hour:number,minute:number,second:number){
  if(year<100||year>9999||month<1||month>12||day<1||day>31||hour>23||minute>59||second>59)return;
  const date=new Date(Date.UTC(year,month-1,day,hour,minute,second));
  if(date.getUTCMonth()===month-1)return date.toISOString();
}

// The SIS blob is a series of DER certificates without a surrounding array.
// Walk only the fixed-length prefix fields in RFC 5280 §4.1. Never decode
// key material, extensions or nested values from an arbitrary ASN.1 tree.
class Der {
  private at=0;
  constructor(readonly data:Uint8Array){}
  get more(){return this.at<this.data.length;}
  get tag(){return this.data[this.at];}
  read(tag=this.tag){
    const b=this.data;
    if(this.at+2>b.length||b[this.at++]!==tag)throw Error('X.509 字段无效');
    let n=b[this.at++];
    if(n>=128){
      const count=n-128;
      if(!count||count>4||this.at+count>b.length||!b[this.at])throw Error('X.509 长度无效');
      n=0;
      for(let i=0;i<count;i++)n=n*256+b[this.at++];
      if(n<128)throw Error('X.509 非 DER 长度');
    }
    if(this.at+n>b.length)throw Error('X.509 字段截断');
    this.at+=n;
    return new Der(b.subarray(this.at-n,this.at));
  }
}

function name(rdns:Der){
  let organization:string|undefined;
  while(rdns.more){
    const set=rdns.read(0x31);
    while(set.more){
      const entry=set.read(0x30),oid=entry.read(6).data;
      if(oid.length!==3||oid[0]!==85||oid[1]!==4||(oid[2]!==3&&oid[2]!==10))continue;
      const tag=entry.tag,bytes=entry.read().data;
      if(!bytes.length||bytes.length>1024||![12,19,22,30].includes(tag))continue;
      const text=new TextDecoder(tag===30?'utf-16be':'utf-8',{fatal:true}).decode(bytes).trim();
      if(!text||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(text))continue;
      if(oid[2]===3)return text; // commonName
      organization=text;
    }
  }
  return organization;
}

function time(dates:Der){
  const tag=dates.tag,bytes=dates.read().data;
  if(tag===23?bytes.length!==13:tag!==24||bytes.length!==15)return;
  const value=String.fromCharCode(...bytes);
  if(!/^\d+Z$/.test(value))return;
  const year=Number(value.slice(0,-11));
  return isoDate(tag===24?year:year+(year>=50?1900:2000),Number(value.slice(-11,-9)),
    Number(value.slice(-9,-7)),Number(value.slice(-7,-5)),Number(value.slice(-5,-3)),Number(value.slice(-3,-1)));
}

export function sisCertificates(blob:Uint8Array){
  const chain=new Der(blob),result:SisCertificate[]=[];
  while(chain.more){
    if(result.length>=256)throw Error('X.509 证书链过长');
    const cert=chain.read(0x30),fields=cert.read(0x30);
    cert.read(0x30);
    cert.read(3);
    if(cert.more)throw Error('X.509 尾部无效');
    if(fields.tag===0xa0)fields.read(); // optional explicit version
    fields.read(2);
    fields.read(0x30);
    const issuer=name(fields.read(0x30)),dates=fields.read(0x30);
    const notBefore=time(dates),notAfter=time(dates);
    const subject=name(fields.read(0x30));
    fields.read(0x30);
    result.push({issuer,subject,notBefore,notAfter});
  }
  return result;
}
