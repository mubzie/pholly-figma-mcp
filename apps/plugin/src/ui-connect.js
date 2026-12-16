let replacedSocket=false;
let reconnectInFlight=false;
let reconnectBusyBudget=0;
let helloQueue=[];
function requestFileInfo(){parent.postMessage({pluginMessage:{type:'ready'}},'*');}
function stopRegistration(){
  if(registrationTimer){clearInterval(registrationTimer);registrationTimer=undefined;}
}
function beginHello(fileKey,meta){
  if(ws?.readyState!==1||!fileKey)return;
  if(fileKey===inflightKey)return;
  inflightKey=fileKey;
  lastHello=null;
  helloQueue.push(fileKey);
  ws.send(JSON.stringify({type:'hello-begin',fileKey,...meta}));
}
function verifyReady(message){
  if(!lastHello||typeof message.mac!=='string'||message.fileKey!==lastHello.fileKey)return false;
  const expected=hmacSha256Hex(token,`ready\u0000${lastHello.nonce}.${lastHello.serverNonce}\u0000${lastHello.fileKey}`);
  return message.mac===expected;
}
function connected(){return serverVerified&&(fixtureMode||(ws&&ws.readyState===1));}
function detachSocket(socket){
  if(!socket)return;
  socket.onopen=null;
  socket.onmessage=null;
  socket.onerror=null;
  socket.onclose=null;
  try{socket.close();}catch{}
}
function connect(preserveReconnect){
  const keepReconnect=preserveReconnect===true;
  stopRegistration();
  clearTimeout(retryTimer);
  const previous=ws;
  const replacingOpen=Boolean(previous&&previous.readyState===1);
  if(replacingOpen||reconnectInFlight){
    replacedSocket=true;
    reconnectInFlight=true;
    reconnectBusyBudget=keepReconnect?reconnectBusyBudget:5;
  }else{
    replacedSocket=false;
    reconnectInFlight=false;
    reconnectBusyBudget=0;
  }
  if(previous){
    detachSocket(previous);
    ws=undefined;
  }
  inflightKey='';
  lastHello=null;
  helloQueue=[];
  serverVerified=false;
  busy=false;
  agentConfigured=false;
  const interrupted=Boolean(run);
  if(run){
    run.error='Connection lost. The prompt was interrupted.';
    if(!run.text.trim())run.text=`**I wasn’t able to complete this one.**\n\n${run.error}`;
    finishRun('failed');
  }
  updateComposer();
  updateContext();
  setStatus(reconnectInFlight?'Reconnecting…':'Connecting…','warning');
  try{ws=new WebSocket(endpoint);}
  catch{
    reconnectInFlight=false;
    replacedSocket=false;
    reconnectBusyBudget=0;
    setStatus('Bridge unavailable','error');
    showDisconnected();
    retryTimer=setTimeout(connect,1500);
    return;
  }
  ws.onopen=()=>{
    setStatus(reconnectInFlight?'Reconnecting…':'Connecting…','warning');
    if(info?.fileKey){
      const {fileKey,name,pageId,pageName,editorType}=info;
      beginHello(fileKey,{name,pageId,pageName,editorType});
    }else{
      beginHello(fallbackKey,{name:'Figma document',editorType:'figma'});
    }
    requestFileInfo();
    registrationTimer=setInterval(requestFileInfo,500);
  };
  ws.onerror=()=>{setStatus('Bridge unavailable','error');};
  ws.onclose=()=>{
    const wasBusy=busy;
    stopRegistration();
    inflightKey='';
    lastHello=null;
    helloQueue=[];
    serverVerified=false;
    busy=false;
    reconnectInFlight=false;
    replacedSocket=false;
    reconnectBusyBudget=0;
    updateComposer();
    updateContext();
    if(run){
      run.error='Connection lost. The prompt was interrupted.';
      if(!run.text.trim())run.text=`**I wasn’t able to complete this one.**\n\n${run.error}`;
      finishRun('failed');
    }
    setStatus(wasBusy?'File busy':'Disconnected','error');
    if(currentScreen!=='settings')showDisconnected();
    retryTimer=setTimeout(connect,1500);
  };
  ws.onmessage=event=>{
    let message;
    try{message=JSON.parse(event.data);}catch{return;}
    if(message.type==='challenge'&&typeof message.nonce==='string'&&typeof message.serverNonce==='string'){
      const fileKey=helloQueue.shift()||inflightKey;
      if(!fileKey)return;
      if(helloQueue.length>0)return;
      lastHello={nonce:message.nonce,serverNonce:message.serverNonce,fileKey};
      const mac=hmacSha256Hex(token,`hello\u0000${message.nonce}\u0000${fileKey}`);
      if(fileKey===inflightKey&&ws.readyState===1)ws.send(JSON.stringify({type:'hello',nonce:message.nonce,serverNonce:message.serverNonce,mac,fileKey}));
      return;
    }
    if(message.type==='error'&&message.code==='FILE_BUSY'){
      if(replacedSocket&&reconnectBusyBudget>0){
        reconnectBusyBudget-=1;
        if(reconnectBusyBudget===0)replacedSocket=false;
        setStatus('Reconnecting…','warning');
        const current=ws;
        ws=undefined;
        detachSocket(current);
        stopRegistration();
        retryTimer=setTimeout(()=>connect(true),80);
        return;
      }
      reconnectInFlight=false;
      replacedSocket=false;
      busy=true;
      setStatus('File busy','error');
      updateComposer();
      return;
    }
    if(message.type==='error'&&message.code==='STALE_CHALLENGE'){
      if(helloQueue.length>0)return;
      reconnectInFlight=false;
      setStatus('Challenge expired','error');
      try{ws.close();}catch{}
      return;
    }
    if(message.type==='error'&&message.code==='UNAUTHORIZED'){
      reconnectInFlight=false;
      setStatus('Bridge rejected this token','error');
      try{ws.close();}catch{}
      return;
    }
    if(message.type==='ready'){
      if(!serverVerified){
        if(!verifyReady(message)){
          reconnectInFlight=false;
          setStatus('Bridge failed the token check','error');
          try{ws.close();}catch{}
          return;
        }
        serverVerified=true;
      }
      inflightKey='';
      busy=false;
      if(info&&message.fileKey===info.fileKey){
        stopRegistration();
        reconnectInFlight=false;
        replacedSocket=false;
        reconnectBusyBudget=0;
        setStatus('Connected','connected');
        updateComposer();
        updateContext();
        if(currentScreen==='disconnected')showScreen(hasMessages()?'chat':'empty');
        else if(currentScreen==='empty'&&hasMessages())showScreen('chat');
        scheduleQueue();
      }else{
        requestFileInfo();
      }
      return;
    }
    if(message.type==='agent-info'){
      if(!serverVerified)return;
      agentConfigured=message.configured===true;
      agentModel=typeof message.model==='string'?message.model:'';
      updateSettings();
      updateComposer();
      scheduleQueue();
      return;
    }
    if(message.type==='agent'){
      handleAgentEvent(message.id,message.event);
      return;
    }
    if(message.method){
      if(!serverVerified){
        parent.postMessage({pluginMessage:{type:'response',id:message.id,ok:false,error:{code:'UNVERIFIED_BRIDGE',message:'The bridge has not proved it knows the plugin token'}}},'*');
        return;
      }
      pendingMethods.set(message.id,message.method);
      parent.postMessage({pluginMessage:{type:'request',id:message.id,method:message.method,params:message.params}},'*');
    }
  };
}
function showDisconnected(){
  if(currentScreen==='settings')return;
  if(currentScreen==='chat'||hasMessages())previousScreen='chat';
  else if(currentScreen==='empty')previousScreen='empty';
  showScreen('disconnected');
}
if(!fixtureMode)connect();
updateComposer();
