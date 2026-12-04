/** A Java RMS mutation completes only after the browser commits its transaction. */
export function createSaveBridge(send: (value0: any) => void) {
  let nextId=1;const pending=new Map();
  return {
    write(stores: unknown){
      const requestId=nextId++;
      return new Promise((resolve,reject)=>{
        pending.set(requestId,{resolve,reject});
        try{send({requestId,stores});}catch(error){pending.delete(requestId);reject(error);}
      });
    },
    acknowledge({requestId,error,errorName}: {requestId: any; error: any; errorName: any}){
      const request=pending.get(requestId);if(!request)return;
      pending.delete(requestId);
      if(error!==undefined){const failure=new Error(error||'存档写入失败');failure.name=errorName||'Error';request.reject(failure);}
      else request.resolve();
    },
  };
}
