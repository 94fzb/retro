// Original, redistributable diagnostic ROM: checkerboard, controller colour and pulse tone.
// No commercial game bytes. $00-$0f expose both controllers, $21 / $6000 count Right presses,
// and $22 counts 2P B frames so menu-driven snapshots can inspect input after key release.
export function makeNesFixture(){
  const rom=new Uint8Array(16+16384+8192);rom.set([0x4e,0x45,0x53,0x1a,1,1,2]);
  const code=[],labels=new Map(),fixups=[];
  const emit=(...bytes)=>code.push(...bytes),label=name=>labels.set(name,code.length);
  const branch=(op,name)=>{emit(op,0);fixups.push({at:code.length-1,name,relative:true});};
  const jump=name=>{emit(0x4c,0,0);fixups.push({at:code.length-2,name});};
  const write=(address,value)=>emit(0xa9,value,0x8d,address&255,address>>8);
  emit(0x78,0xd8,0xa2,0xff,0x9a);write(0x2000,0);write(0x2001,0);
  for(const name of ['warm1','warm2']){label(name);emit(0x2c,0x02,0x20);branch(0x10,name);}
  write(0x2006,0x3f);write(0x2006,0);write(0x2007,0x0f);write(0x2007,0x21);
  write(0x2006,0x20);write(0x2006,0);emit(0xa2,4,0xa0,0,0xa9,0);
  label('fill');emit(0x8d,0x07,0x20,0xc8);branch(0xd0,'fill');emit(0xca);branch(0xd0,'fill');
  write(0x2005,0);write(0x2005,0);write(0x2001,0x0a);
  write(0x4015,1);write(0x4000,0xbf);write(0x4002,0x80);write(0x4003,0x08);
  emit(0xad,0,0x60,0x85,0x21); // Restore the cartridge's battery counter.
  write(0x22,0);
  label('frame');emit(0x2c,2,0x20);branch(0x10,'frame');
  write(0x4016,1);write(0x4016,0);emit(0xa2,0);
  label('read');emit(0xad,0x16,0x40,0x29,1,0x95,0,0xad,0x17,0x40,0x29,1,0x95,8,0xe8,0xe0,8);branch(0xd0,'read');
  emit(0xe6,0x20,0xa5,7);branch(0xf0,'player2');emit(0xe6,0x21,0xa5,0x21,0x8d,0,0x60);
  label('player2');emit(0xa5,9);branch(0xf0,'colour');emit(0xe6,0x22);
  label('colour');write(0x2006,0x3f);write(0x2006,0);emit(0xa5,0);branch(0xf0,'blue');emit(0xa9,0x16);jump('paint');
  label('blue');emit(0xa9,0x01);label('paint');emit(0x8d,7,0x20);
  write(0x2005,0);write(0x2005,0);jump('frame');
  for(const {at,name,relative} of fixups){const target=labels.get(name);if(relative){const offset=target-(at+1);if(offset < -128 || offset >127)throw new Error('Branch range');code[at]=offset&255;}else{code[at]=(target+0x8000)&255;code[at+1]=(target+0x8000)>>8;}}
  rom.set(code,16);for(const offset of [0x3ffa,0x3ffc,0x3ffe])rom.set([0,0x80],16+offset);
  for(let row=0;row<8;row++)rom[16+16384+row]=row%2?0x55:0xaa;
  return rom;
}
