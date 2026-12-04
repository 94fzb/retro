// SPDX-License-Identifier: MIT
// Original ARM application for the classic EXT callback ABI. No SDK runtime linked.
typedef unsigned int u32;
typedef int (*Helper)(void*,int,void*,int,void**,int*);
typedef struct {int width,height,bit,x,y,score,best,ticks,saved,paused;} State;
static u32 *api(void){return *(u32**)0x01010000;}
static State *state(void){return *(State**)0x01010004;}
#define FN(offset,type) ((type)(api()[(offset)/4]))
static void rect(int x,int y,int w,int h,int r,int g,int b){FN(0x1e8,void(*)(int,int,int,int,int,int,int))(x,y,w,h,r,g,b);}
static void text(const char *s,int x,int y){FN(0x1ec,int(*)(const char*,int,int,int,int,int,int,int))(s,x,y,230,245,250,0,0);}
static void number(int n,int x,int y){char b[12];int i=10;b[11]=0;do{b[i--]='0'+n%10;n/=10;}while(n&&i>=0);text(b+i+1,x,y);}
static void refresh(void){FN(0x1d8,int(*)(int,int,int,int))(0,0,state()->width,state()->height);}
static void render(void){
    State *s=state();rect(0,0,s->width,s->height,12,25,34);
    text("MRP / ARM",16,16);text("Move: arrows / 2 4 6 8",16,44);text("OK: collect    0: reset",16,68);
    rect(16,104,s->width-32,152,20,44,55);rect(s->x,s->y,20,20,74,224,158);
    rect(s->width-44,216,20,20,s->ticks&1?255:180,180,40);
    text("SCORE",16,272);number(s->score,80,272);text(s->saved?"SAVED":"SAVE FAILED",120,272);
    refresh();
}
static void sound(void){
    int length=0;void *data=FN(0x1f4,void*(*)(const char*,int*,int))("chime.wav",&length,0);
    if(data){FN(0xe4,int(*)(int,void*,int,int))(1,data,length,0);FN(0x04,void(*)(void*,int))(data,length);}
}
static void save(void){
    State *s=state();int f=FN(0xa0,int(*)(const char*,u32))("score.dat",4|8);
    if(!f){s->saved=0;return;}
    int n=FN(0xac,int(*)(int,void*,u32))(f,&s->score,4);FN(0xa4,int(*)(int))(f);s->saved=n==4;
}
static int helper(void *p,int code,void *input,int length,void **output,int *output_len){
    State *s=p;
    if(code==0){
        FN(0x140,int(*)(void*))(s);s->x=24;s->y=112;s->saved=1;
        int f=FN(0xa0,int(*)(const char*,u32))("score.dat",1);
        if(f){if(FN(0xb0,int(*)(int,void*,u32))(f,&s->score,4)!=4)s->score=0;FN(0xa4,int(*)(int))(f);}
        FN(0x7c,int(*)(int))(500);render();
    }else if(code==1){
        int *ev=input;
        if(ev[0]==0){
            int key=ev[1];if(key==12||key==2)s->y-=8;if(key==13||key==8)s->y+=8;if(key==14||key==4)s->x-=8;if(key==15||key==6)s->x+=8;
            if(key==20||key==5){s->score++;save();sound();}if(key==0){s->score=0;save();}
            if(s->x<16)s->x=16;if(s->x>s->width-36)s->x=s->width-36;if(s->y<104)s->y=104;if(s->y>236)s->y=236;
        }else if(ev[0]==2){s->x=ev[1];s->y=ev[2];}
        render();
    }else if(code==2){s->ticks++;FN(0x7c,int(*)(int))(500);render();}
    else if(code==4){s->paused=1;}
    else if(code==5){s->paused=0;render();}
    return 0;
}
__attribute__((section(".entry"))) int mrp_load(int code){
    return FN(0x64,int(*)(Helper,int))(helper,sizeof(State));
}
