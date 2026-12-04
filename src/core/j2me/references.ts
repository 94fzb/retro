import type {VM} from './vm.js';
// Java objects follow host reachability. Primitive JS strings have no weak identity.
export function installReferences(vm: VM) {
  const R='java/lang/ref/Reference',W='java/lang/ref/WeakReference';
  vm.nativeClass(R);vm.nativeClass(W,R);
  vm.native(W,'<init>','(Ljava/lang/Object;)V',(self,[referent])=>{
    self.weak=referent!==null&&typeof referent==='object'?new WeakRef(referent):null;
    // Keep primitive strings until clear(): boxing would let a live Java string disappear.
    self.referenceValue=self.weak?null:referent;
  });
  vm.native(R,'get','()Ljava/lang/Object;',self=>self.weak?self.weak.deref()??null:self.referenceValue??null);
  vm.native(R,'clear','()V',self=>{self.weak=null;self.referenceValue=null;});
}
