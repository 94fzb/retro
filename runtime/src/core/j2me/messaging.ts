import type {VM} from './vm.js';
/** WMA interface declarations for implementations supplied by a MIDlet's JAR.
 * No transport or success response is supplied here; Connector rejects sms/mms.
 */
export function installMessaging(vm: VM) {
  const message='com/samsung/util/SM', sms='com/samsung/util/SMS';
  if(!vm.jar.files.has(message+'.class')){
    vm.nativeClass(message);
    vm.native(message,'<init>','()V',()=>{});
    vm.native(message,'<init>','(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V',
      (s,[address,callback,data])=>{Object.assign(s,{address,callback,data});});
    vm.native(message,'setData','(Ljava/lang/String;)V',(s,[data])=>{s.data=data;});
    vm.native(message,'setDestAddress','(Ljava/lang/String;)V',(s,[address])=>{s.address=address;});
  }
  if(!vm.jar.files.has(sms+'.class')){
    vm.nativeClass(sms);
    vm.native(sms,'send','(L'+message+';)V',(_, [sm])=>{
      vm.nonnull(sm);
      vm.raise('java/io/IOException','SMS transport unavailable');
    },true);
  }
  const W='javax/wireless/messaging/';
  for(const [name,parent] of [
    ['Message','java/lang/Object'],
    ['TextMessage',W+'Message'],
    ['BinaryMessage',W+'Message'],
    ['MessageConnection','javax/microedition/io/Connection'],
    ['MessageListener','java/lang/Object'],
  ] as const)vm.nativeClass(W+name,parent);
  for(const [owner,name,desc] of [
    ['Message','getAddress','()Ljava/lang/String;'],
    ['Message','setAddress','(Ljava/lang/String;)V'],
    ['Message','getTimestamp','()Ljava/util/Date;'],
    ['TextMessage','getPayloadText','()Ljava/lang/String;'],
    ['TextMessage','setPayloadText','(Ljava/lang/String;)V'],
    ['BinaryMessage','getPayloadData','()[B'],
    ['BinaryMessage','setPayloadData','([B)V'],
    ['MessageConnection','newMessage',`(Ljava/lang/String;)L${W}Message;`],
    ['MessageConnection','newMessage',`(Ljava/lang/String;Ljava/lang/String;)L${W}Message;`],
    ['MessageConnection','numberOfSegments',`(L${W}Message;)I`],
    ['MessageConnection','receive',`()L${W}Message;`],
    ['MessageConnection','send',`(L${W}Message;)V`],
    ['MessageConnection','setMessageListener',`(L${W}MessageListener;)V`],
    ['MessageListener','notifyIncomingMessage',`(L${W}MessageConnection;)V`],
  ] as const)vm.abstract(W+owner,name,desc);
}
