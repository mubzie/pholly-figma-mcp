let replacedSocket=false;
function requestFileInfo(){parent.postMessage({pluginMessage:{type:'ready'}},'*');}
function stopRegistration(){
  if(registrationTimer){clearInterval(registrationTimer);registrationTimer=undefined;}
}
function beginHello(fileKey,meta){
  if(ws?.readyState!==1||!fileKey)return;
  if(fileKey===inflightKey)return;
  inflightKey=fileKey;
  lastHello=null;
  ws.send(JSON.stringify({type:'hello-begin',fileKey,...meta}));
}
function verifyReady(message){
  if(!lastHello||typeof message.mac!=='string'||message.fileKey!==lastHello.fileKey)return false;
  const expected=hmacSha256Hex(token,`ready\u0000${lastHello.nonce}.${lastHello.serverNonce}\u0000${lastHello.fileKey}`);
  return message.mac===expected;
}
function connected(){return serverVerified&&(fixtureMode||(ws&&ws.readyState===1));}
function connect(){
  stopRegistration();
  clearTimeout(retryTimer);
  const previous=ws;
  replacedSocket=Boolean(previous&&previous.readyState===1);
  if(previous){
    previous.onopen=null;
    previous.onmessage=null;
    previous.onerror=null;
    previous.onclose=null;
    try{previous.close();}catch{}
    ws=undefined;
  }
  inflightKey='';
  lastHello=null;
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
  setStatus('Connecting…','warning');
  try{ws=new WebSocket(endpoint);}
  catch{
    setStatus('Bridge unavailable','error');
    showDisconnected();
    retryTimer=setTimeout(connect,1500);
    return;
  }
  ws.onopen=()=>{
    setStatus('Connecting…','warning');
    beginHello(fallbackKey,{name:'Figma document',editorType:'figma'});
    requestFileInfo();
    registrationTimer=setInterval(requestFileInfo,500);
  };
  ws.onerror=()=>{setStatus('Bridge unavailable','error');};
  ws.onclose=()=>{
    const wasBusy=busy;
    stopRegistration();
    inflightKey='';
    lastHello=null;
    serverVerified=false;
    busy=false;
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
      const fileKey=inflightKey;
      if(!fileKey)return;
      lastHello={nonce:message.nonce,serverNonce:message.serverNonce,fileKey};
      const mac=hmacSha256Hex(token,`hello\u0000${message.nonce}\u0000${fileKey}`);
      if(fileKey===inflightKey&&ws.readyState===1)ws.send(JSON.stringify({type:'hello',nonce:message.nonce,serverNonce:message.serverNonce,mac,fileKey}));
      return;
    }
    if(message.type==='error'&&message.code==='FILE_BUSY'){
      if(replacedSocket){
        replacedSocket=false;
        setStatus('Reconnecting…','warning');
        try{ws.close();}catch{}
        return;
      }
      busy=true;
      setStatus('File busy','error');
      updateComposer();
      return;
    }
    if(message.type==='error'&&(message.code==='UNAUTHORIZED'||message.code==='STALE_CHALLENGE')){
      setStatus(message.code==='UNAUTHORIZED'?'Bridge rejected this token':'Challenge expired','error');
      try{ws.close();}catch{}
      return;
    }
    if(message.type==='ready'){
      if(!serverVerified){
        if(!verifyReady(message)){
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
