const endpoint='ws://localhost:__PHOLLY_PORT__/ws';
const token='__PHOLLY_TOKEN__';
const version='__PHOLLY_VERSION__'.startsWith('__')?'0.4.0':'__PHOLLY_VERSION__';
const port=(endpoint.match(/:(\d+)\/ws$/)||[])[1]||'1995';
const fallbackKey=`figma-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const busyText='This file is open in another plugin window · retrying';
const fixtureMode=new URLSearchParams(location.search).has('fixture');

const app=document.getElementById('app');
const headerTitle=document.getElementById('headerTitle');
const headerSub=document.getElementById('headerSub');
const headerSep=document.getElementById('headerSep');
const headerContext=document.getElementById('headerContext');
const statusPill=document.getElementById('statusPill');
const statusLabel=document.getElementById('statusLabel');
const settingsButton=document.getElementById('settingsButton');
const emptyView=document.getElementById('emptyView');
const emptyMark=document.getElementById('emptyMark');
const emptyComposerHost=document.getElementById('emptyComposerHost');
const emptySuggestions=document.getElementById('emptySuggestions');
const chatView=document.getElementById('chatView');
const newChatButton=document.getElementById('newChatButton');
const transcript=document.getElementById('transcript');
const chatSuggestions=document.getElementById('chatSuggestions');
const composerHint=document.getElementById('composerHint');
const chatComposerHost=document.getElementById('chatComposerHost');
const settingsView=document.getElementById('settingsView');
const settingsBack=document.getElementById('settingsBack');
const settingsClose=document.getElementById('settingsClose');
const settingsStatusPill=document.getElementById('settingsStatusPill');
const settingsStatusLabel=document.getElementById('settingsStatusLabel');
const portInput=document.getElementById('portInput');
const bridgeVersion=document.getElementById('bridgeVersion');
const reconnectButton=document.getElementById('reconnectButton');
const modelSelect=document.getElementById('modelSelect');
const apiKeyInput=document.getElementById('apiKeyInput');
const confirmSwitch=document.getElementById('confirmSwitch');
const selectSwitch=document.getElementById('selectSwitch');
const expandSwitch=document.getElementById('expandSwitch');
const themeLight=document.getElementById('themeLight');
const themeDark=document.getElementById('themeDark');
const themeSystem=document.getElementById('themeSystem');
const disconnectedView=document.getElementById('disconnectedView');
const disconnectedPort=document.getElementById('disconnectedPort');
const tryAgainButton=document.getElementById('tryAgainButton');
const openSettingsButton=document.getElementById('openSettingsButton');
const disconnectedComposerHost=document.getElementById('disconnectedComposerHost');
const plugTile=document.getElementById('plugTile');
const liveRegion=document.getElementById('liveRegion');

const views={empty:emptyView,chat:chatView,settings:settingsView,disconnected:disconnectedView};
let ws;
let info;
let registrationTimer;
let retryTimer;
let inflightKey='';
let busy=false;
let lastHello=null;
let serverVerified=false;
let agentConfigured=false;
let agentModel='';
let connectionState='connecting';
let selectionCount=0;
let selectionIds=[];
let selectionTruncated=false;
let selectionPageId='';
let selectionPageName='';
let attachedSelection=null;
let currentScreen='empty';
let previousScreen='empty';
let run=null;
let queue=[];
let queueTimer;
let runSeq=0;
let chatEpoch=0;
let markdownFrame=0;
let stickToBottom=true;
let requestSeq=0;
const copyTimers=new WeakMap();
const pendingMethods=new Map();
const directRequests=new Map();
const EMPTY_SUGGESTIONS=[
  {icon:'wand',label:'Rename a color style',prompt:'Rename a color style'},
  {icon:'sparkle',label:'Audit this page for unused styles',prompt:'Audit this page for unused styles'},
  {icon:'layers',label:'Turn selected fills into variables',prompt:'Turn selected fills into variables'},
  {icon:'selection',label:'Batch-rename layers in my selection',prompt:'Batch-rename layers in my selection'}
];
const FAILED_SUGGESTIONS=[
  'List all paint styles in this file',
  'Create a new style named “New Color Style”'
];
const SUCCESS_SUGGESTIONS=[
  'Rename the matching text layers too',
  'Rename another color style'
];
const preferences=loadPreferences();
let themeOverride='';
const themeQuery=typeof window!=='undefined'&&typeof window.matchMedia==='function'?window.matchMedia('(prefers-color-scheme: dark)'):null;

function icon(name){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 16 16');
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('focusable','false');
  svg.classList.add('icon');
  const use=document.createElementNS('http://www.w3.org/2000/svg','use');
  use.setAttribute('href','#i-'+name);
  svg.appendChild(use);
  return svg;
}
function setIcon(target,name){
  target.replaceChildren(icon(name));
}
function element(tag,className,text){
  const node=document.createElement(tag);
  if(className)node.className=className;
  if(text!==undefined)node.textContent=text;
  return node;
}
function loadPreferences(){
  const defaults={confirm:false,selectChanged:true,expandSteps:false,theme:'system'};
  try{
    const raw=localStorage.getItem('pholly.ui.preferences.v1');
    if(!raw)return defaults;
    const parsed=JSON.parse(raw);
    const theme=parsed?.theme==='light'||parsed?.theme==='dark'||parsed?.theme==='system'?parsed.theme:'system';
    return {
      confirm:false,
      selectChanged:parsed?.selectChanged!==false,
      expandSteps:parsed?.expandSteps===true,
      theme
    };
  }catch{return defaults;}
}
function resolveTheme(){
  const mode=themeOverride||preferences.theme;
  if(mode==='light'||mode==='dark')return mode;
  const root=document.documentElement;
  if(root.classList.contains('figma-dark'))return 'dark';
  if(root.classList.contains('figma-light'))return 'light';
  return themeQuery?.matches?'dark':'light';
}
function applyTheme(){
  const resolved=resolveTheme();
  document.documentElement.dataset.theme=resolved;
}
function setThemePreference(next){
  themeOverride='';
  preferences.theme=next;
  savePreferences();
  applyTheme();
  updateSettings();
}
function savePreferences(){
  try{localStorage.setItem('pholly.ui.preferences.v1',JSON.stringify(preferences));}catch{}
}
function announce(text){
  liveRegion.textContent='';
  setTimeout(()=>{liveRegion.textContent=text;},20);
}
function postPlugin(type,payload={}){
  try{parent.postMessage({pluginMessage:{type,...payload}},'*');}catch{}
}
function closePlugin(){postPlugin('close');}
function callPlugin(method,params={},timeoutMs=15000){
  const id=`ui-${Date.now().toString(36)}-${++requestSeq}`;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{
      directRequests.delete(id);
      reject(new Error('Figma did not respond to the request.'));
    },timeoutMs);
    directRequests.set(id,{resolve,reject,timer});
    postPlugin('request',{id,method,params});
  });
}
function sendBridge(message){
  if(!connected())return false;
  try{ws.send(JSON.stringify(message));return true;}catch{return false;}
}

function setStatus(text,state){
  connectionState=state;
  statusLabel.textContent=text;
  statusLabel.title=text;
  statusPill.dataset.state=state;
  settingsStatusLabel.textContent=text;
  settingsStatusLabel.title=text;
  settingsStatusPill.dataset.state=state;
  updateSettingsStatus();
  updateContext();
}
function updateSettingsStatus(){
  const settingsState=connectionState==='connected'?'connected':connectionState==='error'?'error':'warning';
  settingsStatusPill.dataset.state=settingsState;
}
function updateHeader(){
  const firstPrompt=transcript.querySelector('.user-bubble')?.textContent?.trim()||'';
  if(currentScreen==='chat'&&hasMessages())headerTitle.textContent=firstPrompt||'Assistant';
  else headerTitle.textContent='New chat';
  newChatButton.hidden=!(currentScreen==='chat'&&hasMessages());
}
function updateContext(){
  const live=connected();
  let ctx='';
  let tip='';
  if(live){
    const file=info?.name||'';
    const page=info?.pageName||'';
    ctx=file&&page?`${file} · ${page}`:(file||page);
    const parts=[];
    if(file)parts.push(`File: ${file}`);
    if(page)parts.push(`Page: ${page}`);
    parts.push(`Selection: ${nodeCount(selectionCount)}`);
    tip=parts.join(' · ');
  }else if(connectionState==='error'&&!busy){
    ctx=`Port ${port}`;
    tip=`Disconnected from bridge on port ${port}`;
  }
  headerContext.textContent=ctx;
  headerContext.hidden=!ctx;
  headerSep.hidden=!ctx;
  headerSub.title=tip||statusLabel.textContent||'';
  updateHeader();
}
function displayCount(count){
  const safe=Math.max(0,Math.floor(Number(count)||0));
  return safe>999?'999+':String(safe);
}
function nodeCount(count){
  return `${displayCount(count)} node${count===1?'':'s'}`;
}
function selectionLabel(selection){
  return `${nodeCount(selection.count)} selected`;
}
function attachLabel(selection){
  return `${nodeCount(selection.count)} attached`;
}
function attachedSelectionMatches(){
  if(!attachedSelection)return true;
  if(attachedSelection.count!==selectionCount)return false;
  const attached=attachedSelection.nodeIds;
  if(attached.length!==selectionIds.length)return false;
  for(let i=0;i<attached.length;i++)if(attached[i]!==selectionIds[i])return false;
  return true;
}
function applySelection(count,nodeIds,truncated,pageId,pageName){
  selectionCount=Math.max(0,Math.floor(Number(count)||0));
  selectionIds=Array.isArray(nodeIds)?nodeIds.filter(id=>typeof id==='string'&&id).slice(0,200):[];
  selectionTruncated=Boolean(truncated)||selectionCount>selectionIds.length;
  selectionPageId=typeof pageId==='string'?pageId:'';
  selectionPageName=typeof pageName==='string'?pageName:'';
  if(selectionPageName)info={...info,pageId:selectionPageId||info?.pageId,pageName:selectionPageName};
  updateContext();
  updateComposer();
  renderSelectionAttachment();
}
function updateFileInfo(message){
  info={...info,...message};
  updateContext();
}
function hasMessages(){return transcript.children.length>0;}
function scrollTranscript(force=false){
  if(!force&&!stickToBottom)return;
  transcript.scrollTop=transcript.scrollHeight;
}
function showScreen(name){
  if(name==='settings'&&currentScreen!=='settings')previousScreen=currentScreen;
  currentScreen=name;
  app.dataset.screen=name;
  for(const [key,node] of Object.entries(views))node.hidden=key!==name;
  if(name==='empty'){
    emptyComposerHost.appendChild(composer);
    chatSuggestions.hidden=true;
  }
  if(name==='chat'){
    chatComposerHost.appendChild(composer);
    if(chatSuggestions.children.length&&!run)chatSuggestions.hidden=false;
  }
  if(name==='disconnected'){
    disconnectedComposerHost.appendChild(composer);
    chatSuggestions.hidden=true;
  }
  updateEmptyState();
  updateComposer();
  updateContext();
  if(name==='chat')scrollTranscript(true);
  if(name==='empty')setTimeout(()=>{if(currentScreen==='empty')promptInput.focus();},0);
  if(name==='disconnected')promptInput.blur();
}
function openSettings(){
  if(currentScreen!=='settings')previousScreen=currentScreen;
  updateSettings();
  showScreen('settings');
}
function closeSettings(){
  if(!connected()&&connectionState==='error')return showScreen('disconnected');
  if(previousScreen==='chat'||hasMessages())return showScreen('chat');
  return showScreen('empty');
}
function updateEmptyState(){
  emptyView.classList.toggle('has-messages',hasMessages());
}
function startNewChat(){
  chatEpoch++;
  queue=[];
  clearTimeout(queueTimer);
  queueTimer=undefined;
  if(run){
    if(!run.pending)sendBridge({type:'prompt-cancel',id:run.id});
    finishRun('stopped');
  }
  transcript.replaceChildren();
  chatSuggestions.replaceChildren();
  chatSuggestions.hidden=true;
  promptInput.value='';
  attachedSelection=null;
  renderSelectionAttachment();
  autoResize();
  showScreen('empty');
  updateComposer();
  sendBridge({type:'prompt-reset'});
  announce('New chat started');
}

const composer=document.createElement('form');
composer.className='composer';
composer.id='composer';
composer.setAttribute('aria-label','Message Pholly');
const promptInput=document.createElement('textarea');
promptInput.id='prompt';
promptInput.rows=1;
promptInput.maxLength=8000;
promptInput.spellcheck=true;
promptInput.placeholder='Describe a change…';
promptInput.setAttribute('aria-label','Message Pholly');
const composerTools=element('div','composer-tools');
const plusButton=element('button','composer-icon');
plusButton.type='button';
plusButton.setAttribute('aria-label','Start a new chat');
plusButton.title='New chat';
plusButton.appendChild(icon('plus'));
const useSelectionButton=element('button','use-selection');
useSelectionButton.type='button';
const useSelectionLabel=document.createTextNode('Use selection');
useSelectionButton.append(icon('selection'),useSelectionLabel);
const composerAttachments=element('div','composer-attachments');
composerAttachments.hidden=true;
const composerSpacer=element('span','spacer');
const modelChip=element('button','model-chip');
modelChip.type='button';
modelChip.title='Model settings';
const modelDot=element('span','model-dot');
const modelName=element('span','model-name','No model');
modelChip.append(modelDot,modelName);
const sendButton=element('button','send-button');
sendButton.id='send';
sendButton.type='submit';
sendButton.setAttribute('aria-label','Send message');
sendButton.appendChild(icon('send-up'));
const stopButton=element('button','send-button is-stop');
stopButton.id='stop';
stopButton.type='button';
stopButton.hidden=true;
stopButton.setAttribute('aria-label','Stop the assistant');
stopButton.appendChild(icon('stop'));
composerTools.append(plusButton,useSelectionButton,composerSpacer,modelChip,sendButton,stopButton);
composer.append(composerAttachments,promptInput,composerTools);

function autoResize(){
  promptInput.style.height='auto';
  const next=Math.min(120,Math.max(42,promptInput.scrollHeight));
  promptInput.style.height=`${next}px`;
}
function renderSelectionAttachment(){
  composerAttachments.replaceChildren();
  composerAttachments.hidden=!attachedSelection;
  if(!attachedSelection)return;
  const changed=!attachedSelectionMatches();
  const chip=element('span','selection-attachment');
  chip.classList.toggle('is-stale',changed);
  const label=element('span','selection-attachment-label',`${attachLabel(attachedSelection)}${changed?' · changed':''}`);
  chip.append(icon('selection'),label);
  const page=attachedSelection.pageName?` on ${attachedSelection.pageName}`:'';
  chip.title=changed
    ?`The canvas selection changed after this selection was attached${page}. Refresh to attach the current selection.`
    :`${attachedSelection.truncated?`First ${attachedSelection.nodeIds.length} of ${attachedSelection.count} selected nodes are shared by ID; the assistant can inspect the full selection.`:'Selected nodes attached'}${page}.`;
  if(changed&&selectionCount>0){
    const refresh=element('button','selection-attachment-refresh');
    refresh.type='button';
    refresh.setAttribute('aria-label','Update attached selection to the current selection');
    refresh.title='Update attached selection';
    refresh.appendChild(icon('retry'));
    refresh.addEventListener('click',attachSelection);
    chip.appendChild(refresh);
  }
  const remove=element('button','selection-attachment-remove');
  remove.type='button';
  remove.setAttribute('aria-label','Remove attached selection');
  remove.title='Remove selection';
  remove.appendChild(icon('close'));
  remove.addEventListener('click',()=>{
    attachedSelection=null;
    renderSelectionAttachment();
    updateComposer();
    scrollTranscript();
    promptInput.focus();
    announce('Selection removed');
  });
  chip.appendChild(remove);
  composerAttachments.appendChild(chip);
}
function attachSelection(){
  if(!connected()||selectionCount<1)return;
  const replacing=Boolean(attachedSelection);
  attachedSelection={count:selectionCount,nodeIds:selectionIds.slice(),truncated:selectionTruncated,pageId:selectionPageId,pageName:selectionPageName};
  renderSelectionAttachment();
  updateComposer();
  scrollTranscript();
  promptInput.focus();
  announce(`${nodeCount(selectionCount)} ${replacing?'updated':'attached'}`);
}
function renderSuggestions(container,items,handler,withTrailing=false){
  container.replaceChildren();
  for(const item of items){
    const label=typeof item==='string'?item:item.label;
    const prompt=typeof item==='string'?item:item.prompt;
    const iconName=typeof item==='string'?'arrow-right':(item.icon||'arrow-right');
    const button=element('button','suggestion');
    button.type='button';
    button.appendChild(icon(iconName));
    button.appendChild(element('span','suggestion-copy',label));
    if(withTrailing){
      const chevron=icon('chevron-right');
      chevron.classList.add('suggestion-trailing');
      button.appendChild(chevron);
    }
    button.addEventListener('click',()=>handler(prompt));
    container.appendChild(button);
  }
}
function fillPrompt(text){
  promptInput.value=text;
  autoResize();
  promptInput.focus();
}
function applyChatSuggestions(status){
  const items=status==='failed'?FAILED_SUGGESTIONS:SUCCESS_SUGGESTIONS;
  renderSuggestions(chatSuggestions,items,fillPrompt);
  chatSuggestions.hidden=currentScreen!=='chat'||Boolean(run);
}
function updateComposer(){
  const live=connected();
  const running=Boolean(run);
  promptInput.disabled=!live||!agentConfigured;
  sendButton.disabled=!live||!agentConfigured||running||!promptInput.value.trim();
  stopButton.hidden=!running;
  stopButton.disabled=!running;
  sendButton.hidden=running;
  newChatButton.disabled=false;
  plusButton.disabled=false;
  useSelectionButton.disabled=!live||selectionCount<1;
  useSelectionLabel.textContent=selectionCount>0?`Use selection · ${displayCount(selectionCount)}`:'Use selection';
  useSelectionButton.title=selectionCount>0
    ?`Attach ${nodeCount(selectionCount)} to the message`
    :'Select at least one layer to attach it';
  modelChip.disabled=!live;
  if(!live)promptInput.placeholder=currentScreen==='disconnected'?'Connect to start chatting…':'Waiting for the bridge…';
  else if(running)promptInput.placeholder='Queue a follow-up…';
  else if(attachedSelection)promptInput.placeholder=`Describe what to do with ${nodeCount(attachedSelection.count)}…`;
  else if(currentScreen==='empty')promptInput.placeholder='Describe a change to your Figma file…';
  else promptInput.placeholder='Describe a change…';
  modelName.textContent=agentModel||'No model';
  modelChip.title=agentModel?`Model: ${agentModel}`:'Model settings';
  modelChip.setAttribute('aria-label',agentModel?`Model: ${agentModel}. Open settings`:'Open model settings');
  modelChip.hidden=false;
  const showHint=currentScreen==='chat'&&(running||!live||!agentConfigured);
  composerHint.hidden=!showHint;
  composerHint.dataset.tone=live?'':'error';
  if(!showHint)composerHint.replaceChildren();
  else{
    composerHint.replaceChildren();
    composerHint.appendChild(element('span','dot'));
    let text='';
    if(!live)text=busy?busyText:'Waiting for the bridge…';
    else if(!agentConfigured)text='Assistant not configured on the bridge';
    else if(running){
      const queued=queue.length?`${queue.length} follow-up${queue.length===1?'':'s'} queued`:'';
      if(run.pending)text=queued?`Preparing the run… · ${queued}`:'Preparing the run…';
      else text=queued?`${queued} · Pholly is working`:'Pholly is working · you can type to queue a follow-up';
    }
    composerHint.appendChild(document.createTextNode(text));
  }
  updateSettings();
  if(!live)updateContext();
}
function updateSettings(){
  portInput.value=port;
  bridgeVersion.textContent=`Local design bridge · v${version}`;
  apiKeyInput.value='';
  apiKeyInput.placeholder='••••••••••••';
  apiKeyInput.disabled=true;
  if(modelSelect.options.length===0){
    const option=document.createElement('option');
    option.value=agentModel||'';
    option.textContent=agentModel||'Not configured';
    modelSelect.appendChild(option);
  }else{
    modelSelect.options[0].value=agentModel||'';
    modelSelect.options[0].textContent=agentModel||'Not configured';
  }
  modelSelect.value=agentModel||'';
  modelSelect.disabled=true;
  modelSelect.title='The model is configured by the local bridge';
  confirmSwitch.setAttribute('aria-checked','false');
  confirmSwitch.disabled=true;
  confirmSwitch.title='Confirmation is not available from this bridge yet';
  selectSwitch.setAttribute('aria-checked',String(preferences.selectChanged));
  selectSwitch.disabled=false;
  expandSwitch.setAttribute('aria-checked',String(preferences.expandSteps));
  expandSwitch.disabled=false;
  themeLight.setAttribute('aria-pressed',String(preferences.theme==='light'));
  themeDark.setAttribute('aria-pressed',String(preferences.theme==='dark'));
  themeSystem.setAttribute('aria-pressed',String(preferences.theme==='system'));
}
function sendPrompt(){
  if(!connected()||!agentConfigured)return;
  const text=promptInput.value.trim();
  if(!text)return;
  const selection=attachedSelection;
  if(run){
    queue.push({text,selection});
    promptInput.value='';
    attachedSelection=null;
    renderSelectionAttachment();
    autoResize();
    updateComposer();
    announce('Follow-up queued');
    return;
  }
  promptInput.value='';
  attachedSelection=null;
  renderSelectionAttachment();
  autoResize();
  beginRun(text,selection,false);
}
function beginRun(text,selection,queued){
  const id=typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID():`p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  startRun(id,text,selection);
  void transmitPrompt(id,text,selection,queued);
  updateComposer();
}
async function transmitPrompt(id,text,selection,queued){
  const target=run;
  if(!target||target.id!==id)return;
  target.pending=true;
  updateComposer();
  try{
    target.changeSnapshot=await callPlugin('snapshot_changes',{},5000);
  }catch{
    target.changesResetFailed=true;
    announce('Could not snapshot the change list; results may include earlier edits.');
  }
  if(!run||run.id!==id||target.cancelled)return;
  if(!connected()){
    if(queued)queue.unshift({text,selection});
    target.pending=false;
    target.error='Connection lost before the prompt was sent.';
    if(!target.text.trim())target.text=`**I wasn’t able to complete this one.**\n\n${target.error}`;
    finishRun('failed');
    return;
  }
  target.pending=false;
  const sent=sendBridge({type:'prompt',id,text,...(selection?{selection}:{})});
  if(!sent){
    if(queued)queue.unshift({text,selection});
    target.error='The bridge connection closed before the prompt was sent.';
    if(!target.text.trim())target.text=`**I wasn’t able to complete this one.**\n\n${target.error}`;
    try{ws?.close();}catch{}
    if(run?.id===id)finishRun('failed');
    return;
  }
  updateComposer();
  announce('Message sent to Pholly');
}
function createProgressCard(){
  const card=element('details','progress-card');
  card.open=true;
  const summary=element('summary','progress-summary');
  const body=element('div','progress-body');
  card.append(summary,body);
  return {card,summary,body};
}
function createRunDom(id,prompt,selection){
  const user=element('div','msg-user');
  const message=element('div','user-message');
  const userCopy=element('button','copy-button user-copy');
  userCopy.type='button';
  userCopy.setAttribute('aria-label','Copy message');
  userCopy.title='Copy message';
  userCopy.appendChild(icon('copy'));
  bindCopyButton(userCopy,()=>prompt,'Copy message');
  const stack=element('div','user-stack');
  stack.appendChild(element('div','user-bubble',prompt));
  if(selection){
    const tag=element('span','user-selection-tag');
    const page=selection.pageName?` on ${selection.pageName}`:'';
    tag.title=`${selection.truncated?`First ${selection.nodeIds.length} selected node IDs were shared`:'Selection shared with the assistant'}${page}`;
    tag.append(icon('selection'),document.createTextNode(selectionLabel(selection)));
    stack.appendChild(tag);
  }
  message.append(stack,userCopy);
  user.appendChild(message);
  const block=element('div','agent-block');
  const head=element('div','agent-head');
  const pill=element('div','agent-pill');
  pill.append(icon('sparkle'),document.createTextNode('Pholly Agent'));
  head.append(pill);
  const progress=createProgressCard();
  const response=element('div','response-body is-streaming');
  const feedback=element('div','feedback-row');
  feedback.hidden=true;
  block.append(head,progress.card,response,feedback);
  transcript.append(user,block);
  return {id,prompt,selection,text:'',status:'running',startedAt:performance.now(),endedAt:0,steps:[],block,card:progress.card,summary:progress.summary,progressBody:progress.body,body:response,feedback,resultCard:null,pending:false,cancelled:false,changesResetFailed:false,seq:0,epoch:0};
}
function startRun(id,text,selection){
  runSeq++;
  const next=createRunDom(id,text,selection);
  next.seq=runSeq;
  next.epoch=chatEpoch;
  run=next;
  chatSuggestions.hidden=true;
  showScreen('chat');
  run.body.classList.add('is-streaming');
  renderProgress(run);
  updateComposer();
  scrollTranscript(true);
}
function stepDuration(step){
  if(step.duration!==undefined)return step.duration;
  if(!step.startedAt)return 0;
  const end=step.endedAt||performance.now();
  return (end-step.startedAt)/1000;
}
function elapsed(runRef){
  const end=runRef.endedAt||performance.now();
  return (end-runRef.startedAt)/1000;
}
function formatSeconds(value){
  if(!Number.isFinite(value)||value<0)return '0.0s';
  return `${value.toFixed(1)}s`;
}
function describeTool(name,args){
  const a=args&&typeof args==='object'?args:{};
  switch(name){
    case 'get_styles':return `Read ${a.type?String(a.type).toLowerCase()+' ':''}styles`;
    case 'find_nodes':return a.query?`Searched “${String(a.query)}”`:'Searched the page';
    case 'find_text':return a.query?`Searched text “${String(a.query)}”`:'Searched text';
    case 'get_selection':return 'Read the selection';
    case 'inspect_selection':return 'Inspected the selection';
    case 'get_document':return 'Read the page';
    case 'get_metadata':return 'Read file details';
    case 'rename_style':return a.newName?`Renamed to “${String(a.newName)}”`:'Renamed a style';
    case 'create_style':return a.name?`Created style “${String(a.name)}”`:'Created a style';
    case 'update_style':return 'Updated a style';
    case 'set_text_content':return 'Updated text';
    case 'set_text_properties':return 'Updated text styling';
    case 'set_node_properties':return 'Updated layer properties';
    case 'set_solid_fill':return 'Updated a fill';
    case 'set_gradient_fill':return 'Updated a gradient';
    case 'set_effects':return 'Updated effects';
    case 'set_stroke_properties':return 'Updated a stroke';
    case 'set_auto_layout':return 'Updated auto layout';
    case 'render_design':return 'Rendered a layout';
    case 'batch':return Array.isArray(a.operations)?`Applied ${a.operations.length} operation${a.operations.length===1?'':'s'}`:'Applied a batch edit';
    case 'create_frame':return 'Created a frame';
    case 'create_text':return 'Created text';
    case 'create_shape':return 'Created a shape';
    case 'create_svg':return 'Created SVG layers';
    case 'boolean_operation':return 'Combined shapes';
    case 'get_components':return 'Listed local components';
    case 'reset_instance_overrides':return 'Reset instance overrides';
    case 'manage_pages':return a.action==='create'?'Created a page':a.action==='switch'?'Switched page':a.action==='rename'?'Renamed page':'Listed pages';
    case 'create_variable':return 'Created a variable';
    case 'bind_variable':return 'Bound a variable';
    case 'get_variable_defs':return 'Read variable definitions';
    case 'extract_design_tokens':return 'Extracted design tokens';
    case 'duplicate_nodes':return 'Duplicated layers';
    case 'group_nodes':return 'Grouped layers';
    case 'reparent_nodes':return 'Moved layers';
    default:return name.replace(/_/g,' ');
  }
}
function cleanSummary(summary){
  if(typeof summary!=='string')return '';
  const text=summary.trim();
  if(!text||text.includes('[tool output omitted'))return '';
  if(text.startsWith('{')||text.startsWith('[')){
    try{
      const parsed=JSON.parse(text);
      if(parsed?.error)return String(parsed.error);
      if(parsed?.message)return String(parsed.message);
      if(parsed?.name&&parsed?.previousName)return `Renamed to “${String(parsed.name)}”`;
      if(typeof parsed?.total==='number')return `${parsed.total} result${parsed.total===1?'':'s'}`;
      return '';
    }catch{}
  }
  return text.length>86?`${text.slice(0,83)}…`:text;
}
function renderStatusIcon(state){
  const holder=element('span','step-status');
  holder.dataset.state=state;
  if(state==='running')holder.appendChild(element('span','spinner'));
  else if(state==='failed')holder.appendChild(element('span','step-bang','!'));
  else holder.appendChild(icon('check'));
  return holder;
}
function groupSteps(steps){
  const groups=[];
  for(const step of steps){
    const last=groups[groups.length-1];
    if(last&&step.ok===false&&last.ok===false&&last.name===step.name){
      last.count++;
      last.duration+=stepDuration(step);
      last.summary=step.summary||last.summary;
      continue;
    }
    groups.push({name:step.name,arguments:step.arguments,ok:step.ok,summary:step.summary,count:1,duration:stepDuration(step)});
  }
  return groups;
}
function renderProgress(runRef){
  const card=runRef.card;
  card.dataset.state=runRef.status==='failed'?'failed':'normal';
  card.open=runRef.status==='running'?true:preferences.expandSteps;
  const summary=runRef.summary;
  summary.replaceChildren();
  const iconHolder=element('span','progress-icon');
  iconHolder.dataset.state=runRef.status==='failed'?'failed':runRef.status==='running'?'running':runRef.status==='stopped'?'failed':'ok';
  if(runRef.status==='running')iconHolder.appendChild(element('span','spinner'));
  else iconHolder.appendChild(element('span','progress-dot'));
  const title=element('span','progress-title');
  if(runRef.status==='running')title.textContent='Working on it…';
  else if(runRef.status==='failed')title.textContent='Methods tried';
  else if(runRef.status==='stopped')title.textContent='Stopped';
  else title.textContent='Completed';
  const meta=element('span','progress-meta');
  const completed=runRef.steps.filter(step=>step.ok!==undefined).length;
  const failed=runRef.steps.filter(step=>step.ok===false).length;
  if(runRef.status==='running')meta.textContent=`${completed} step${completed===1?'':'s'} · ${formatSeconds(elapsed(runRef))}`;
  else if(runRef.status==='failed')meta.textContent=`${failed} of ${runRef.steps.length} failed`;
  else meta.textContent=`${runRef.steps.length} step${runRef.steps.length===1?'':'s'} · ${formatSeconds(elapsed(runRef))}`;
  const chevron=icon('chevron');
  chevron.classList.add('chevron');
  summary.append(iconHolder,title,meta,chevron);

  const body=runRef.progressBody;
  body.replaceChildren();
  let visible=runRef.steps;
  let runningStep=null;
  if(runRef.status==='running'&&visible.length&&visible[visible.length-1].ok===undefined){
    runningStep=visible[visible.length-1];
    visible=visible.slice(0,-1);
  }
  for(const group of groupSteps(visible)){
    const row=element('div','progress-row');
    row.dataset.state=group.ok===false?'failed':'ok';
    row.appendChild(renderStatusIcon(group.ok===false?'failed':'ok'));
    row.appendChild(element('span','step-name',group.name));
    let description=cleanSummary(group.summary)||describeTool(group.name,group.arguments);
    if(group.ok===false&&group.count>1)description=`${description||'Failed'} · tried ${group.count}×`;
    const desc=element('span','step-desc',description);
    if(group.ok===false)desc.classList.add('is-failed');
    const duration=element('span','step-duration',formatSeconds(group.duration));
    row.append(desc,duration);
    body.appendChild(row);
  }
  if(runRef.status==='running'){
    const current=element('div','progress-now');
    current.appendChild(element('span','spinner'));
    let text='Looking for another route…';
    if(runningStep)text=`Running ${runningStep.name}…`;
    else if(!runRef.steps.some(step=>step.ok===false))text='Working on it…';
    current.appendChild(document.createTextNode(text));
    body.appendChild(current);
  }
}
function applyExpandPreference(){
  for(const card of transcript.querySelectorAll('.progress-card')){
    if(run&&card===run.card)continue;
    card.open=preferences.expandSteps;
  }
}
const MAX_ASSISTANT_TEXT_CHARS=250000;
const TRUNCATION_NOTE='\n\n[Output truncated: assistant response limit reached]';

function handleAgentEvent(id,event){
  if(!serverVerified||!id||!run||run.id!==id)return;
  if(event.kind==='text-delta'){
    if(event.text===TRUNCATION_NOTE){
      if(!run.text.endsWith(TRUNCATION_NOTE)){
        run.text+=TRUNCATION_NOTE;
        scheduleMarkdown(run);
        scrollTranscript();
      }
      return;
    }
    if(run.text.length<MAX_ASSISTANT_TEXT_CHARS){
      const remaining=MAX_ASSISTANT_TEXT_CHARS-run.text.length;
      if(event.text.length<=remaining){
        run.text+=event.text;
      }else{
        run.text+=event.text.slice(0,remaining)+TRUNCATION_NOTE;
      }
      scheduleMarkdown(run);
      scrollTranscript();
    }
    return;
  }
  if(event.kind==='tool-start'){
    const step={callId:event.callId,name:event.name,arguments:event.arguments,startedAt:performance.now(),ok:undefined,summary:''};
    run.steps.push(step);
    renderProgress(run);
    scrollTranscript();
    return;
  }
  if(event.kind==='tool-result'){
    const step=run.steps.find(item=>item.callId===event.callId);
    if(step){
      step.ok=event.ok;
      step.summary=event.summary;
      step.endedAt=performance.now();
      step.duration=(step.endedAt-step.startedAt)/1000;
    }
    renderProgress(run);
    scrollTranscript();
    return;
  }
  if(event.kind==='done'){
    if(!run.text&&typeof event.text==='string'){
      if(event.text.length<=MAX_ASSISTANT_TEXT_CHARS){
        run.text=event.text;
      }else{
        run.text=event.text.slice(0,MAX_ASSISTANT_TEXT_CHARS)+TRUNCATION_NOTE;
      }
    }else if(typeof event.text==='string'&&event.text.endsWith(TRUNCATION_NOTE)&&!run.text.endsWith(TRUNCATION_NOTE)){
      run.text+=TRUNCATION_NOTE;
    }
    finishRun('done');
    return;
  }
  if(event.kind==='stopped'){
    finishRun('stopped');
    return;
  }
  if(event.kind==='error'){
    run.error=event.message||'The assistant failed.';
    if(!run.text.trim()){
      run.text=`**I wasn’t able to complete this one.**\n\n${run.error}`;
    }else{
      run.text+=`\n\n**Error:** ${run.error}`;
    }
    scheduleMarkdown(run);
    finishRun('failed');
  }
}
function scheduleMarkdown(targetRun){
  if(markdownFrame)return;
  markdownFrame=requestAnimationFrame(()=>{
    markdownFrame=0;
    if(targetRun&&run===targetRun){
      renderMarkdownInto(targetRun.body,targetRun.text);
      scrollTranscript();
    }
  });
}
function flushMarkdown(targetRun){
  if(markdownFrame){
    cancelAnimationFrame(markdownFrame);
    markdownFrame=0;
  }
  if(targetRun)renderMarkdownInto(targetRun.body,targetRun.text);
}
function finishRun(status){
  if(!run)return;
  const finished=run;
  finished.status=status;
  finished.endedAt=performance.now();
  flushMarkdown(finished);
  finished.body.classList.remove('is-streaming');
  renderProgress(finished);
  showFeedback(finished);
  renderResultCard(finished,{total:0,nodes:[]});
  run=null;
  applyChatSuggestions(status);
  updateComposer();
  scrollTranscript();
  if(!finished.pending)void loadChanges(finished);
  if(queue.length)scheduleQueue();
  if(currentScreen==='chat'&&connected()&&agentConfigured)setTimeout(()=>{if(currentScreen==='chat'&&!run)promptInput.focus({preventScroll:true});},0);
}
function scheduleQueue(){
  if(queueTimer||run||!queue.length||!connected()||!agentConfigured)return;
  queueTimer=setTimeout(()=>{
    queueTimer=undefined;
    if(run||!queue.length||!connected()||!agentConfigured)return;
    const next=queue.shift();
    beginRun(next.text,next.selection,true);
  },350);
}
function showFeedback(runRef){
  const row=runRef.feedback;
  row.replaceChildren();
  row.hidden=false;
  const copy=element('button','feedback-button');
  copy.type='button';
  copy.setAttribute('aria-label','Copy response');
  copy.title='Copy response';
  copy.disabled=!runRef.text.trim();
  copy.appendChild(icon('copy'));
  bindCopyButton(copy,()=>runRef.body.innerText,'Copy response');
  const retry=element('button','feedback-button');
  retry.type='button';
  retry.setAttribute('aria-label','Retry this request');
  retry.title='Retry';
  retry.appendChild(icon('retry'));
  retry.addEventListener('click',()=>{
    if(run)return;
    promptInput.value=runRef.prompt;
    attachedSelection=runRef.selection;
    renderSelectionAttachment();
    autoResize();
    promptInput.focus();
    if(connected()&&agentConfigured)sendPrompt();
    else announce('Reconnect before retrying');
  });
  row.append(copy,retry);
}
function bindCopyButton(button,getText,label){
  button.addEventListener('click',async()=>{
    const text=typeof getText==='function'?getText():getText;
    if(!text||!text.trim())return;
    const copied=await writeClipboard(text);
    if(!copied){announce('Could not copy to the clipboard');return;}
    setIcon(button,'check');
    button.classList.add('is-copied');
    button.setAttribute('aria-label','Copied');
    button.title='Copied';
    clearTimeout(copyTimers.get(button));
    copyTimers.set(button,setTimeout(()=>{
      setIcon(button,'copy');
      button.classList.remove('is-copied');
      button.setAttribute('aria-label',label);
      button.title=label;
    },1500));
  });
}
async function writeClipboard(text){
  if(navigator.clipboard?.writeText){
    try{await navigator.clipboard.writeText(text);return true;}catch{}
  }
  return copyFallback(text);
}
function copyFallback(text){
  const active=document.activeElement;
  const area=document.createElement('textarea');
  area.value=text;
  area.setAttribute('readonly','');
  area.style.position='fixed';
  area.style.top='0';
  area.style.left='0';
  area.style.opacity='0';
  document.body.appendChild(area);
  area.focus({preventScroll:true});
  area.select();
  area.setSelectionRange(0,area.value.length);
  let copied=false;
  try{copied=document.execCommand('copy');}catch{}
  area.remove();
  if(active&&typeof active.focus==='function')active.focus({preventScroll:true});
  return copied;
}
function renderResultCard(runRef,changes){
  if(runRef.resultCard){runRef.resultCard.remove();runRef.resultCard=null;}
  const renamed=runRef.steps.filter(step=>step.ok===true&&step.name==='rename_style');
  const hasChanges=changes&&changes.total>0;
  const canSelect=hasChanges&&!runRef.changesResetFailed;
  if(!hasChanges&&!renamed.length)return;
  const card=element('div','result-card');
  if(hasChanges&&renamed.length){
    const step=renamed[renamed.length-1];
    const args=step.arguments&&typeof step.arguments==='object'?step.arguments:{};
    const oldName=typeof args.name==='string'?args.name:'Previous style';
    const newName=typeof args.newName==='string'?args.newName:'Renamed style';
    card.appendChild(element('div','result-kicker',`${renamed.length} style${renamed.length===1?'':'s'} renamed · ${changes.total} layer${changes.total===1?'':'s'} linked`));
    const main=element('div','result-main');
    main.appendChild(element('div','result-swatch'));
    const copy=element('div','result-copy');
    const old=element('div','result-old');
    old.appendChild(element('s','',oldName));
    copy.append(old,element('div','result-new',newName));
    main.appendChild(copy);
    card.appendChild(main);
  }else if(hasChanges){
    const total=changes.total;
    card.appendChild(element('div','result-kicker',`${total} layer${total===1?'':'s'} changed`));
    const main=element('div','result-main');
    main.appendChild(element('div','result-swatch'));
    const copy=element('div','result-copy');
    const first=Array.isArray(changes.nodes)&&changes.nodes[0]?changes.nodes[0].name:'Selection updated';
    copy.appendChild(element('div','result-new',total===1?first:`${first} and ${total-1} more`));
    main.appendChild(copy);
    card.appendChild(main);
  }else{
    const step=renamed[renamed.length-1];
    const args=step.arguments&&typeof step.arguments==='object'?step.arguments:{};
    const oldName=typeof args.name==='string'?args.name:'Previous style';
    const newName=typeof args.newName==='string'?args.newName:'Renamed style';
    card.appendChild(element('div','result-kicker',`${renamed.length} style${renamed.length===1?'':'s'} renamed`));
    const main=element('div','result-main');
    main.appendChild(element('div','result-swatch'));
    const copy=element('div','result-copy');
    const old=element('div','result-old');
    old.appendChild(element('s','',oldName));
    copy.append(old,element('div','result-new',newName));
    main.appendChild(copy);
    card.appendChild(main);
  }
  if(runRef.changesResetFailed){
    card.appendChild(element('div','result-warning','Change history may include edits from an earlier run.'));
  }
  const commitCount=runRef.changesResetFailed?0:(typeof changes?.commitCount==='number'?changes.commitCount:0);
  const actions=element('div','result-actions');
  const undo=element('button','secondary-button');
  undo.type='button';
  undo.appendChild(icon('retry'));
  undo.appendChild(document.createTextNode('Undo'));
  undo.disabled=commitCount<=0;
  if(runRef.changesResetFailed)undo.title='Change history is unreliable for this run';
  const select=element('button','secondary-button');
  select.type='button';
  select.appendChild(icon('selection'));
  select.appendChild(document.createTextNode('Select in Figma'));
  select.disabled=!canSelect;
  if(runRef.changesResetFailed)select.title='Change history is unreliable for this run';
  else if(!hasChanges)select.title='Style changes do not create a layer selection';
  undo.addEventListener('click',async()=>{
    if(commitCount<=0)return;
    undo.disabled=true;
    select.disabled=true;
    try{
      for(let i=0;i<commitCount;i++){
        await callPlugin('undo');
      }
      undo.textContent='Undone';
      announce('Undo requested in Figma');
    }catch(error){
      undo.disabled=false;
      select.disabled=!canSelect;
      announce(error instanceof Error?error.message:'Could not undo');
    }
  });
  select.addEventListener('click',async()=>{
    if(!canSelect)return;
    select.disabled=true;
    try{
      await callPlugin('set_selection',{nodeIds:changes.nodes.map(node=>node.id)});
      select.textContent='Selected';
      announce(`${changes.total} changed layer${changes.total===1?'':'s'} selected`);
    }catch(error){
      select.disabled=false;
      announce(error instanceof Error?error.message:'Could not select the changed layers');
    }
  });
  actions.append(undo,select);
  card.appendChild(actions);
  runRef.block.insertBefore(card,runRef.feedback);
  runRef.resultCard=card;
  scrollTranscript();
}
async function loadChanges(runRef){
  try{
    const params=runRef.changeSnapshot?{sinceSeq:runRef.changeSnapshot.seq,sinceCommits:runRef.changeSnapshot.commitCount}:{};
    const changes=await callPlugin('get_changes',params);
    if(!changes||typeof changes.total!=='number')return;
    if(runRef.epoch!==chatEpoch||!transcript.contains(runRef.block))return;
    renderResultCard(runRef,changes);
    if(preferences.selectChanged&&!runRef.changesResetFailed&&changes.total>0&&!run&&runRef.seq===runSeq){
      await callPlugin('set_selection',{nodeIds:changes.nodes.map(node=>node.id)});
      if(runRef.epoch!==chatEpoch||!transcript.contains(runRef.block)||runRef.seq!==runSeq)return;
      announce(`${changes.total} changed layer${changes.total===1?'':'s'} selected`);
    }
  }catch(error){
    if(runRef.epoch===chatEpoch&&transcript.contains(runRef.block))announce(error instanceof Error?error.message:'Could not read the changed layers');
  }
}
function selectChangedLayers(){
  callPlugin('get_changes').then(changes=>{
    if(!changes||!changes.total)return announce('No changed layers to select');
    return callPlugin('set_selection',{nodeIds:changes.nodes.map(node=>node.id)}).then(()=>announce(`${changes.total} changed layer${changes.total===1?'':'s'} selected`));
  }).catch(error=>announce(error instanceof Error?error.message:'Could not select the changed layers'));
}

emptyMark.appendChild(icon('grid'));
plugTile.appendChild(icon('plug'));
setIcon(settingsButton,'sliders');
setIcon(settingsBack,'arrow-left');
setIcon(settingsClose,'close');
setIcon(newChatButton,'plus');
tryAgainButton.append(icon('retry'),document.createTextNode('Try again'));
renderSuggestions(emptySuggestions,EMPTY_SUGGESTIONS,fillPrompt,true);
renderSuggestions(chatSuggestions,[],fillPrompt);
emptyComposerHost.appendChild(composer);
disconnectedPort.textContent=port;
bridgeVersion.textContent=`Local design bridge · v${version}`;
portInput.value=port;
promptInput.addEventListener('input',()=>{autoResize();updateComposer();});
promptInput.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();composer.requestSubmit();}
});
composer.addEventListener('submit',event=>{event.preventDefault();sendPrompt();});
stopButton.addEventListener('click',()=>{
  if(!run)return;
  if(queue.length){
    queue=[];
    clearTimeout(queueTimer);
    queueTimer=undefined;
    announce('Queued follow-ups cleared');
  }
  if(run.pending){
    run.cancelled=true;
    finishRun('stopped');
    announce('Run stopped before it was sent');
    return;
  }
  if(sendBridge({type:'prompt-cancel',id:run.id})){
    composerHint.replaceChildren(element('span','dot'),document.createTextNode('Stopping…'));
    composerHint.hidden=false;
  }
});
plusButton.addEventListener('click',startNewChat);
useSelectionButton.addEventListener('click',attachSelection);
modelChip.addEventListener('click',openSettings);
newChatButton.addEventListener('click',startNewChat);
settingsButton.addEventListener('click',openSettings);
settingsClose.addEventListener('click',closePlugin);
settingsBack.addEventListener('click',closeSettings);
openSettingsButton.addEventListener('click',openSettings);
tryAgainButton.addEventListener('click',()=>{connect();showScreen(previousScreen==='chat'?'chat':'empty');});
reconnectButton.addEventListener('click',connect);
themeLight.addEventListener('click',()=>setThemePreference('light'));
themeDark.addEventListener('click',()=>setThemePreference('dark'));
themeSystem.addEventListener('click',()=>setThemePreference('system'));
if(themeQuery){
  const onThemeChange=()=>{if(!themeOverride&&preferences.theme==='system')applyTheme();};
  if(typeof themeQuery.addEventListener==='function')themeQuery.addEventListener('change',onThemeChange);
  else if(typeof themeQuery.addListener==='function')themeQuery.addListener(onThemeChange);
}
if(typeof MutationObserver==='function'){
  new MutationObserver(()=>{if(!themeOverride&&preferences.theme==='system')applyTheme();}).observe(document.documentElement,{attributes:true,attributeFilter:['class']});
}
selectSwitch.addEventListener('click',()=>{
  preferences.selectChanged=selectSwitch.getAttribute('aria-checked')!=='true';
  selectSwitch.setAttribute('aria-checked',String(preferences.selectChanged));
  savePreferences();
});
expandSwitch.addEventListener('click',()=>{
  preferences.expandSteps=expandSwitch.getAttribute('aria-checked')!=='true';
  expandSwitch.setAttribute('aria-checked',String(preferences.expandSteps));
  savePreferences();
  applyExpandPreference();
});
transcript.addEventListener('scroll',()=>{
  stickToBottom=transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<48;
});
window.addEventListener('message',event=>{
  if(fixtureMode&&event.data?.type==='pholly-fixture'){
    applyFixture(event.data.fixture);
    return;
  }
  const message=event.data?.pluginMessage;
  if(!message)return;
  if(message.type==='selection'){
    if(typeof message.count==='number')applySelection(message.count,message.nodeIds,message.truncated,message.pageId,message.pageName);
    return;
  }
  if(message.type==='file-info'){
    updateFileInfo(message);
    if(ws?.readyState===1){
      const {type:_drop,...fileInfo}=message;
      beginHello(fileInfo.fileKey,fileInfo);
    }
    return;
  }
  if(message.type==='response'){
    const direct=directRequests.get(message.id);
    if(direct){
      directRequests.delete(message.id);
      clearTimeout(direct.timer);
      if(message.ok)direct.resolve(message.result);
      else direct.reject(new Error(message.error?.message||'Figma request failed'));
      return;
    }
    if(ws?.readyState===1){
      const method=pendingMethods.get(message.id);
      pendingMethods.delete(message.id);
      if(method==='get_selection'&&message.ok&&Array.isArray(message.result))applySelection(message.result.length,message.result.map(node=>node.id),false,info?.pageId,info?.pageName);
      if(method==='inspect_selection'&&message.ok&&typeof message.result?.selectionCount==='number'){
        const sameCount=message.result.selectionCount===selectionCount;
        applySelection(message.result.selectionCount,sameCount?selectionIds:[],!sameCount,message.result.file?.pageId,message.result.file?.pageName);
      }
      if(method==='get_metadata'&&message.ok&&message.result)updateFileInfo(message.result);
      ws.send(JSON.stringify(message));
    }
  }
});
applyTheme();
updateSettings();
showScreen('empty');
updateComposer();
