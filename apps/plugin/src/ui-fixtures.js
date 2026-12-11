function applyFixture(fixture){
  if(!fixtureMode||!fixture)return;
  themeOverride=fixture.theme==='dark'||fixture.theme==='light'?fixture.theme:'';
  applyTheme();
  clearTimeout(retryTimer);
  stopRegistration();
  if(ws){try{ws.close();}catch{}ws=undefined;}
  run=null;
  queue=[];
  clearTimeout(queueTimer);
  queueTimer=undefined;
  chatEpoch++;
  markdownFrame=0;
  transcript.replaceChildren();
  chatSuggestions.replaceChildren();
  chatSuggestions.hidden=true;
  info=undefined;
  attachedSelection=null;
  renderSelectionAttachment();
  applySelection(fixture.selectionCount??0,fixture.selectionIds??[],fixture.selectionTruncated===true,fixture.selectionPageId,fixture.selectionPageName);
  if(fixture.screen==='disconnected'){
    serverVerified=false;
    agentConfigured=false;
    setStatus('Disconnected','error');
    showScreen('disconnected');
    return;
  }
  serverVerified=true;
  agentConfigured=fixture.configured!==false;
  agentModel=typeof fixture.model==='string'?fixture.model:'deepseek-flash';
  updateFileInfo({fileKey:'fixture',name:fixture.fileName||'Design file - Turn Random',pageName:fixture.pageName||'Design Inspo'});
  setStatus('Connected','connected');
  updateSettings();
  if(fixture.screen==='empty'){showScreen('empty');return;}
  if(fixture.screen==='settings'){showScreen('settings');return;}
  showScreen('chat');
  const id=`fixture-${Date.now().toString(36)}`;
  startRun(id,fixture.prompt||'Rename the PocketApp color style to “New Color Style”',fixture.selection);
  const target=run;
  const now=performance.now();
  const steps=Array.isArray(fixture.steps)?fixture.steps:[];
  const total=steps.reduce((sum,step)=>sum+Number(step.duration||0),0);
  target.startedAt=now-total*1000-(fixture.screen==='streaming'?1500:0);
  target.steps=steps.map((step,index)=>({
    callId:`fixture-${index}`,
    name:String(step.name||'get_styles'),
    arguments:step.arguments&&typeof step.arguments==='object'?step.arguments:{},
    summary:typeof step.summary==='string'?step.summary:'',
    ok:step.ok,
    startedAt:now,
    endedAt:now,
    duration:Number(step.duration||0)
  }));
  target.text=typeof fixture.response==='string'?fixture.response:'';
  if(fixture.screen==='streaming'){
    target.status='running';
    renderProgress(target);
    renderMarkdownInto(target.body,target.text);
    target.body.classList.add('is-streaming');
    updateComposer();
    scrollTranscript(true);
    return;
  }
  target.status=fixture.screen==='failed'?'failed':'done';
  target.endedAt=now;
  flushMarkdown(target);
  target.body.classList.remove('is-streaming');
  renderProgress(target);
  showFeedback(target);
  if(fixture.screen==='success'&&fixture.result)renderResultCard(target,fixture.result);
  run=null;
  applyChatSuggestions(target.status);
  updateComposer();
  scrollTranscript(true);
  setTimeout(()=>{if(!run)promptInput.focus({preventScroll:true});},0);
}
