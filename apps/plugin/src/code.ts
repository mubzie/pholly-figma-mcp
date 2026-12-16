import uiHtml from 'virtual:ui-html';
import { normalizeColor, clamp01 } from '../../server/src/color';
import { assertConfirm, clampDepth, ChangeJournal, filterLibraryCollections, filterLibraryVariables, gradientPaintType, isPaintVariableField, isTextVariableField, matchesQuery, normalizeBatchOperation, normalizeLetterSpacing, normalizeLineHeight, normalizePadding, normalizeTextRange, normalizeVariableResolvedType, paintTarget, pickFields, resolveFontStyleFromAvailable, resolveInstancePosition, selectStyle, shouldCommit, STYLE_ID_FIELDS, TEXT_VARIABLE_FIELDS, textCharacters, type LibraryVariableEntry } from './policy';

figma.showUI(uiHtml, {width: 360, height: 575, themeColors: true});
const maxSelectionIds = 200;
const selectionMessage = () => {
  const selection = figma.currentPage.selection;
  return {
    type: 'selection',
    count: selection.length,
    nodeIds: selection.slice(0, maxSelectionIds).map(node => node.id),
    truncated: selection.length > maxSelectionIds,
    pageId: figma.currentPage.id,
    pageName: figma.currentPage.name
  };
};
figma.on('selectionchange', () => {
  figma.ui.postMessage(selectionMessage());
});

const changeJournal = new ChangeJournal();
function recordChange(n:any){if(n&&n.id)changeJournal.recordChange(n.id);}

const storedFileKey = figma.root.getPluginData('pholly-file-key');
const fileKey = figma.fileKey || storedFileKey || `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
if (!figma.fileKey && !storedFileKey) figma.root.setPluginData('pholly-file-key', fileKey);

const sendFileInfo = () => figma.ui.postMessage({
  type: 'file-info',
  fileKey,
  name: figma.root.name,
  pageId: figma.currentPage.id,
  pageName: figma.currentPage.name,
  editorType: figma.editorType
});
figma.on('currentpagechange', () => {
  sendFileInfo();
  figma.ui.postMessage(selectionMessage());
});

figma.ui.onmessage = async (msg) => {
  if (msg.type === 'resize') {
    const width = Math.round(Number(msg.width));
    const height = Math.round(Number(msg.height));
    if (Number.isFinite(width) && Number.isFinite(height)) figma.ui.resize(Math.max(360, Math.min(1200, width)), Math.max(480, Math.min(1200, height)));
    return;
  }
  if (msg.type === 'close') { figma.closePlugin(); return; }
  if (msg.type === 'ready') { sendFileInfo(); figma.ui.postMessage(selectionMessage()); return; }
  if (msg.type !== 'request') return;
  try { const result = await execute(msg.method, msg.params ?? {}); figma.ui.postMessage({type:'response', id:msg.id, ok:true, result}); }
  catch (e) { figma.ui.postMessage({type:'response', id:msg.id, ok:false, error:{code:'PLUGIN_ERROR',message:e instanceof Error?e.message:String(e)}}); }
};

sendFileInfo();
setTimeout(sendFileInfo, 250);
setTimeout(sendFileInfo, 1000);
setTimeout(sendFileInfo, 2500);

async function execute(method:string, p:any):Promise<any> {
  const before=changeJournal.getSeq();
  const commit=()=>{if(shouldCommit(method,p)&&changeJournal.getSeq()>before){figma.commitUndo();changeJournal.recordCommit(method,p);}};
  try{
    const result=await dispatch(method,p);
    commit();
    return result;
  }catch(error){
    commit();
    throw error;
  }
}
async function dispatch(method:string, p:any):Promise<any> {
  switch(method) {
    case 'get_metadata': return {fileKey,name:figma.root.name,pages:figma.root.children.map(x=>({id:x.id,name:x.name})),currentPage:{id:figma.currentPage.id,name:figma.currentPage.name}};
    case 'get_selection': { const sel=figma.currentPage.selection; const d=clampDepth(p.depth,sel.length>4?3:6); return sel.map(node=>serialize(node,d,p.includeDetails===true)); }
    case 'inspect_selection': return inspectSelection(p);
    case 'export_selection_assets': return exportSelectionAssets(p);
    case 'get_document': return serialize(figma.currentPage, clampDepth(p.depth, 6), p.includeDetails===true);
    case 'get_node': { const n=figma.getNodeById(requireId(p.nodeId)); if(!n) throw new Error(`Node not found: ${p.nodeId}`); return pickFields(serialize(n, clampDepth(p.depth, 4), p.includeDetails!==false, p.includeDetails===true), p.fields); }
    case 'get_design_context': { const n=figma.getNodeById(requireId(p.nodeId)); if(!n) throw new Error(`Node not found: ${p.nodeId}`); return pickFields(serialize(n, clampDepth(p.depth, 3), p.includeDetails===true), p.fields); }
    case 'get_styles': { const type=styleType(p.type); const query=typeof p.query==='string'?p.query.trim():''; const filter=(styles:any[])=>query?styles.filter(style=>matchesQuery(style.name,query)):styles; const result:any={}; if(!type||type==='PAINT')result.paint=filter((await figma.getLocalPaintStylesAsync()).map(styleSummary)); if(!type||type==='TEXT')result.text=filter((await figma.getLocalTextStylesAsync()).map(styleSummary)); if(!type||type==='EFFECT')result.effect=filter((await figma.getLocalEffectStylesAsync()).map(styleSummary)); if(!type||type==='GRID')result.grid=filter((await figma.getLocalGridStylesAsync()).map(styleSummary)); return result; }
    case 'rename_style': { if(typeof p.newName!=='string'||!p.newName.trim())throw new Error('newName must be a non-empty string'); const newName=p.newName.trim(); const type=styleType(p.type); const style=selectStyle(await localStyles(type),{styleId:p.styleId,name:p.name,type}); const previousName=style.name; style.name=newName; return {id:style.id,type:style.type,previousName,name:style.name}; }
    case 'create_style': return createLocalStyle(p);
    case 'update_style': return updateLocalStyle(p);
    case 'get_variable_defs': { const collections=await figma.variables.getLocalVariableCollectionsAsync();return Promise.all(collections.map(async c=>({id:c.id,name:c.name,modes:c.modes,variables:(await Promise.all(c.variableIds.map(id=>figma.variables.getVariableByIdAsync(id)))).filter(Boolean).map(variableSummary)}))); }
    case 'get_library_variables': return listLibraryVariables(p);
    case 'create_variable_collection': { if(typeof p.name!=='string'||!p.name.trim())throw new Error('name must be a non-empty string'); const c=figma.variables.createVariableCollection(p.name); return variableCollectionSummary(c); }
    case 'create_variable': { if(!['BOOLEAN','COLOR','FLOAT','STRING'].includes(p.resolvedType))throw new Error('resolvedType must be BOOLEAN, COLOR, FLOAT, or STRING'); const c=await figma.variables.getVariableCollectionByIdAsync(p.collectionId); if(!c)throw new Error('Variable collection not found'); const v=figma.variables.createVariable(p.name,c,p.resolvedType); for(const [mode,value] of Object.entries(p.valuesByMode??{}))v.setValueForMode(mode,normalizeVariableValue(p.resolvedType,value)); return variableSummary(v); }
    case 'set_variable_values': { const v=await figma.variables.getVariableByIdAsync(p.variableId);if(!v)throw new Error('Variable not found');for(const [mode,value] of Object.entries(p.valuesByMode??{}))v.setValueForMode(mode,normalizeVariableValue(v.resolvedType,value));return variableSummary(v); }
    case 'bind_variable': {
      const n=requireNode(p.nodeId) as any;
      if(typeof p.field!=='string'||!p.field.trim())throw new Error('field must be a non-empty string');
      const field=p.field.trim();
      const shouldUnbind=p.unbind===true||p.variableId===null||p.variableId===undefined||p.variableId==='';
      if(!shouldUnbind&&typeof p.variableId!=='string')throw new Error('variableId must be a string or null');
      const v=shouldUnbind?null:await resolveVariableByIdOrKey(p.variableId);
      const range=n.type==='TEXT'?normalizeTextRange(p.start,p.end,typeof n.characters==='string'?n.characters.length:0):null;
      if(isPaintVariableField(field)){
        if(n.type==='TEXT')await loadTextFonts(n);
        bindPaintColorVariable(n,paintTarget(field),v,p.paintIndex,range);
      }else if(shouldUnbind&&(field==='text'||field==='typography'||field==='allText')){
        await clearTextVariableBindings(n,TEXT_VARIABLE_FIELDS,range);
      }else if(n.type==='TEXT'&&isTextVariableField(field)){
        await loadTextFonts(n);
        if(range){
          n.setRangeBoundVariable(range.start,range.end,field,v);
        }else if(shouldUnbind){
          await clearTextVariableBindings(n,[field]);
        }else{
          n.setBoundVariable(field,v);
        }
      }else{
        n.setBoundVariable(field,v);
      }
      recordChange(n);
      return serialize(n,0,true);
    }
    case 'get_screenshot': { const n=figma.getNodeById(requireId(p.nodeId)) as any; if(!n||!('exportAsync' in n)) throw new Error('Exportable node not found'); const scale=typeof p.scale==='number'&&Number.isFinite(p.scale)&&p.scale>0?Math.max(0.1,Math.min(4,p.scale)):undefined; const bytes=await n.exportAsync({format:p.format??'PNG',constraint:scale?{type:'SCALE',value:scale}:undefined}); return {format:p.format??'PNG',base64:toBase64(bytes)}; }
    case 'save_screenshots': { const ids=Array.isArray(p.nodeIds)?p.nodeIds:[]; if(!ids.length)throw new Error('nodeIds must be a non-empty array'); const format=p.format==='JPG'?'JPG':'PNG'; const scale=Math.max(0.1,Math.min(4,Number.isFinite(p.scale)?p.scale:1)); const screenshots:any[]=[]; const failures:any[]=[]; for(const id of ids){try{const n=figma.getNodeById(id) as any;if(!n||!('exportAsync' in n))throw new Error('Node not found or not exportable');const bytes=await n.exportAsync({format,constraint:{type:'SCALE',value:scale}});screenshots.push({nodeId:id,name:n.name,format,base64:toBase64(bytes)});}catch(error){failures.push({nodeId:id,message:error instanceof Error?error.message:String(error)});}} return {file:{fileKey,name:figma.root.name,pageId:figma.currentPage.id,pageName:figma.currentPage.name},screenshots,failures}; }
    case 'set_node_properties': { const n=requireNode(p.nodeId) as any; if(!p.properties||typeof p.properties!=='object')throw new Error('properties must be an object'); await applyProps(n,p.properties); recordChange(n); return serialize(n,0,true); }
    case 'set_text_content': { const n=requireNode(p.nodeId); if(n.type!=='TEXT')throw new Error('Node is not text'); if(typeof p.text!=='string')throw new Error('text must be a string'); await loadTextFonts(n); n.characters=p.text; recordChange(n); return serialize(n); }
    case 'set_text_properties': return applyTextProperties(p);
    case 'set_solid_fill': { const n=requireNode(p.nodeId) as any; if(!p.paint||typeof p.paint!=='object')throw new Error('paint must be an object'); const rawColor=p.paint.color??(typeof p.paint==='string'||typeof p.paint.r==='number'?p.paint:undefined); const color=rawColor!==undefined?normalizeColor(rawColor):{r:0,g:0,b:0,a:1}; if(rawColor===undefined&&!p.paint.variableId)throw new Error('paint must include color or variableId'); const base=typeof p.paint.opacity==='number'?clamp01(p.paint.opacity):1; let paint:any={type:'SOLID',color:{r:color.r,g:color.g,b:color.b},opacity:clamp01(base*(typeof color.a==='number'?color.a:1))}; if(typeof p.paint.variableId==='string'&&p.paint.variableId){const v=await resolveVariableByIdOrKey(p.paint.variableId);paint=figma.variables.setBoundVariableForPaint(paint,'color',v);} n[paintTarget(p.target)]=[paint]; recordChange(n); return serialize(n); }
    case 'set_gradient_fill': { const n=requireNode(p.nodeId) as any; const stops=p.gradientStops??[]; if(!Array.isArray(stops)||stops.length<2)throw new Error('Gradient requires at least 2 stops'); const gradientType=gradientPaintType(p.gradientType); if(p.gradientTransform!==undefined&&(!Array.isArray(p.gradientTransform)||p.gradientTransform.length!==2||p.gradientTransform.some((row:any)=>!Array.isArray(row)||row.length!==3)))throw new Error('gradientTransform must be a 2x3 array'); const paint:any={type:gradientType,gradientStops:stops.map((s:any)=>{if(typeof s?.position!=='number')throw new Error('Each gradient stop needs a numeric position');return {position:clamp01(s.position),color:normalizeColor(s.color,s.opacity)}}),gradientTransform:p.gradientTransform??[[1,0,0],[0,1,0]],opacity:typeof p.opacity==='number'?clamp01(p.opacity):1}; n[paintTarget(p.target)]=[paint]; recordChange(n); return serialize(n); }
    case 'set_effects': { const n=requireNode(p.nodeId) as any; n.effects=normalizeEffectInputList(p.effects??[]); recordChange(n); return serialize(n); }
    case 'set_stroke_properties': { const n=requireNode(p.nodeId) as any; if(p.strokeWeight!==undefined){if(typeof p.strokeWeight!=='number'||p.strokeWeight<0)throw new Error('strokeWeight must be a non-negative number');n.strokeWeight=p.strokeWeight;} if(p.strokeAlign!==undefined){if(!['INSIDE','OUTSIDE','CENTER'].includes(p.strokeAlign))throw new Error('strokeAlign must be INSIDE, OUTSIDE, or CENTER');n.strokeAlign=p.strokeAlign;} if(p.dashPattern!==undefined){if(!Array.isArray(p.dashPattern)||p.dashPattern.some((v:any)=>typeof v!=='number'||v<0))throw new Error('dashPattern must be an array of non-negative numbers');n.dashPattern=p.dashPattern;} if(p.strokeCap!==undefined){if(!['NONE','ROUND','SQUARE','ARROW_LINES','ARROW_EQUILATERAL'].includes(p.strokeCap))throw new Error('Invalid strokeCap');n.strokeCap=p.strokeCap;} if(p.strokeJoin!==undefined){if(!['MITER','BEVEL','ROUND'].includes(p.strokeJoin))throw new Error('Invalid strokeJoin');n.strokeJoin=p.strokeJoin;} if(p.strokeMiterLimit!==undefined)n.strokeMiterLimit=p.strokeMiterLimit; recordChange(n); return serialize(n); }
    case 'set_node_visibility': { const n=requireNode(p.nodeId) as any; if(typeof p.visible!=='boolean')throw new Error('visible must be a boolean'); const previous=n.visible; n.visible=p.visible; recordChange(n); return {nodeId:n.id,type:n.type,name:n.name,previous,visible:n.visible}; }
    case 'set_auto_layout': { const n=requireNode(p.nodeId) as any;if(!('layoutMode'in n))throw new Error('Node does not support auto layout'); applyLayout(n,p.layout??{}); recordChange(n);return serialize(n); }
    case 'set_selection': { if(!Array.isArray(p.nodeIds))throw new Error('nodeIds must be an array'); figma.currentPage.selection=p.nodeIds.map(requireNode);return figma.currentPage.selection.map(node=>serialize(node)); }
    case 'scroll_and_zoom_into_view': { if(!Array.isArray(p.nodeIds))throw new Error('nodeIds must be an array'); const nodes=p.nodeIds.map(requireNode);figma.viewport.scrollAndZoomIntoView(nodes);return {framed:p.nodeIds}; }
    case 'create_frame': return createNode('FRAME',p.node,p.parentId);
    case 'create_text': return createNode('TEXT',p.node,p.parentId);
    case 'create_shape': { const type=p.node?.type??'RECTANGLE'; if(!['RECTANGLE','ELLIPSE','LINE'].includes(type))throw new Error('create_shape supports RECTANGLE, ELLIPSE, or LINE'); return createNode(type,p.node,p.parentId); }
    case 'create_svg': return createSvgNode(p);
    case 'boolean_operation': return runBooleanOperation(p);
    case 'create_image': return createImage(p);
    case 'get_components': return listComponents(p);
    case 'create_component': { const source=requireNode(p.nodeId);if(source.type==='COMPONENT')return serialize(source);const c=figma.createComponentFromNode(source);if(p.name)c.name=p.name;recordChange(c);return serialize(c); }
    case 'create_instance': { const c=requireNode(p.componentId);if(c.type!=='COMPONENT')throw new Error('Node is not a component');const parent=(p.parentId?requireNode(p.parentId):figma.currentPage) as any;const i=c.createInstance();parent.appendChild(i);const anchor=(c.parent?.type==='COMPONENT_SET'?c.parent:c) as any;const box=anchor.absoluteBoundingBox??(typeof anchor.x==='number'&&typeof anchor.y==='number'&&typeof anchor.width==='number'&&typeof anchor.height==='number'?{x:anchor.x,y:anchor.y,width:anchor.width,height:anchor.height}:null);const pos=resolveInstancePosition({x:p.x,y:p.y,isCurrentPageParent:parent===figma.currentPage,samePage:pageOf(c)===figma.currentPage,anchorBox:box});if(pos.x!==undefined)i.x=pos.x;if(pos.y!==undefined)i.y=pos.y;recordChange(i);return serialize(i); }
    case 'set_instance_properties': { const i=requireNode(p.nodeId);if(i.type!=='INSTANCE')throw new Error('Node is not an instance');i.setProperties(p.properties??{});recordChange(i);return serialize(i); }
    case 'swap_instance_component': { const i=requireNode(p.nodeId);const c=requireNode(p.componentId);if(i.type!=='INSTANCE'||c.type!=='COMPONENT')throw new Error('Expected instance and component');i.swapComponent(c);recordChange(i);return serialize(i); }
    case 'detach_instance': { const i=requireNode(p.nodeId);if(i.type!=='INSTANCE')throw new Error('Node is not an instance');const d=i.detachInstance();recordChange(d);return serialize(d); }
    case 'reset_instance_overrides': { const i=requireNode(p.nodeId);if(i.type!=='INSTANCE')throw new Error('Node is not an instance');i.resetOverrides();recordChange(i);return serialize(i); }
    case 'manage_pages': return managePages(p);
    case 'commit_undo': figma.commitUndo(); return {committed:true};
    case 'undo': figma.triggerUndo(); return {done:true};
    case 'redo': throw new Error("Figma's plugin API has no redo. Use the editor's Redo command.");
    case 'get_path': { const target=requireNode(p.nodeId); const path:{id:string;type:string;name:string}[]=[{id:target.id,type:target.type,name:target.name}]; let current:BaseNode|null=target; while(current.parent&&current.parent.type!=='DOCUMENT'){current=current.parent;path.unshift({id:current.id,type:current.type,name:current.name});} return path; }
    case 'find_nodes': return findNodes(p);
    case 'find_text': { if(typeof p.query!=='string'||!p.query)throw new Error('query must be a non-empty string'); return findText(p); }
    case 'get_changes': {
      let ids: Set<string>;
      let commitCount: number;
      if (typeof p?.sinceSeq === 'number') {
        const diff = changeJournal.getDiff({ seq: p.sinceSeq, commitCount: p.sinceCommits ?? 0 });
        ids = diff.nodeIds;
        commitCount = diff.commitCount;
      } else {
        ids = changeJournal.getSessionNodeIds();
        commitCount = changeJournal.getCommitCount();
      }
      const nodes: any[] = [];
      for (const id of ids) {
        const n = figma.getNodeById(id);
        if (n) nodes.push({ id: n.id, type: n.type, name: n.name });
      }
      return { total: nodes.length, nodes, commitCount, seq: changeJournal.getSeq() };
    }
    case 'clear_changes': changeJournal.clearSession(); return { cleared: true };
    case 'snapshot_changes': return changeJournal.takeSnapshot();
    case 'extract_design_tokens': return extractDesignTokens(p);
    case 'batch': {
      const blocked=['delete_nodes','batch','undo','commit_undo','clear_changes','create_image','export_selection_assets','save_screenshots','list_files'];
      const ops=Array.isArray(p.operations)?p.operations:[];
      const continueOnError=p.continueOnError===true;
      const results:any[]=[];
      for(const rawOp of ops){
        const operation=normalizeBatchOperation(rawOp);
        if(blocked.includes(operation.method))throw new Error(`Method ${operation.method} is not allowed inside batch`);
        if(!continueOnError){
          results.push(await dispatch(operation.method,{...operation.params,fileKey:p.fileKey??operation.params.fileKey}));
        }else{
          try{
            const result=await dispatch(operation.method,{...operation.params,fileKey:p.fileKey??operation.params.fileKey});
            results.push({ok:true,method:operation.method,result});
          }catch(error){
            results.push({ok:false,method:operation.method,error:error instanceof Error?error.message:String(error)});
          }
        }
      }
      return results;
    }
    case 'duplicate_nodes': { if(!Array.isArray(p.nodeIds))throw new Error('nodeIds must be an array'); return p.nodeIds.map((id:string)=>requireNode(id).clone()).map((node:SceneNode)=>{recordChange(node);return serialize(node);}); }
    case 'reparent_nodes': { if(!Array.isArray(p.nodeIds))throw new Error('nodeIds must be an array'); const parent=requireNode(p.parentId);if(!('appendChild'in parent))throw new Error('Parent cannot contain children');const nodes=p.nodeIds.map(requireNode);for(const n of nodes)(parent as ChildrenMixin).appendChild(n);nodes.forEach((node:SceneNode)=>recordChange(node));return nodes.map((node:SceneNode)=>serialize(node)); }
    case 'group_nodes': { if(!Array.isArray(p.nodeIds))throw new Error('nodeIds must be an array'); const nodes=p.nodeIds.map(requireNode);if(!nodes.length)throw new Error('No nodes supplied');const parent=p.parentId?requireNode(p.parentId):nodes[0].parent;if(!parent||!('appendChild'in parent))throw new Error('Invalid group parent');if(!p.parentId&&new Set(nodes.map((node:SceneNode)=>node.parent?.id)).size>1)throw new Error('All nodes must share a parent');const group=figma.group(nodes,parent as BaseNode&ChildrenMixin);if(p.name)group.name=p.name;recordChange(group);return serialize(group); }
    case 'ungroup_node': { const n=requireNode(p.nodeId);if(n.type!=='GROUP'&&n.type!=='FRAME')throw new Error('Node cannot be ungrouped');return figma.ungroup(n as SceneNode&ChildrenMixin).map(node=>{recordChange(node);return serialize(node);}); }
    case 'validate_design': return validateTree(p.tree);
    case 'render_design': { const mode=p.mode??'append'; if(mode!=='append'&&mode!=='reconcile')throw new Error('mode must be append or reconcile'); const check=validateTree(p.tree); if(!check.valid) throw new Error(check.errors.join('\n')); const root=p.parentId?requireNode(p.parentId):figma.currentPage; const removals:any[]=[]; if(mode==='reconcile')reconcileRemovals(root,p.tree,removals); if(removals.length&&p.confirmDelete!==true)throw new Error(`render_design reconcile would delete ${removals.length} keyed node(s). Pass confirmDelete:true to allow deletion.`); const result=await renderTree(p.tree,root,mode);const rootId=Array.isArray(result)?result[0]?.id:result?.id;if(rootId)recordChange(figma.getNodeById(rootId));return result; }
    case 'delete_nodes': { assertConfirm(p.confirm); if(!Array.isArray(p.nodeIds))throw new Error('nodeIds must be an array'); const deleted:string[]=[];const missing:string[]=[];for(const id of p.nodeIds){if(typeof id!=='string'||!id)throw new Error('nodeIds must be strings');const n=figma.getNodeById(id);if(!n){missing.push(id);continue;}if(n.type==='PAGE'||n.type==='DOCUMENT')throw new Error(`Refusing to delete ${n.type} node ${id}`);n.remove();deleted.push(id);} return {deleted,missing}; }
    default: throw new Error(`Unsupported method: ${method}`);
  }
}
function pageOf(node:BaseNode|null):PageNode|null { let current:BaseNode|null=node; while(current&&current.type!=='PAGE')current=current.parent; return current?.type==='PAGE'?current:null; }
function requireNode(id:string):SceneNode { const n=figma.getNodeById(id);if(!n)throw new Error(`Node not found: ${id}`);return n as SceneNode; }
function requireId(value:any):string { if(typeof value!=='string'||!value)throw new Error('A non-empty node id is required'); return value; }
function applyLayout(n:any,l:any){
  if(!l||typeof l!=='object'||!('layoutMode'in n))return;
  const upper=(v:unknown)=>typeof v==='string'?v.trim().toUpperCase():undefined;
  const mode=upper(l.direction??l.mode);
  if(mode==='HORIZONTAL'||mode==='VERTICAL'||mode==='NONE')n.layoutMode=mode;
  const padding=normalizePadding(l);
  for(const key of ['paddingTop','paddingRight','paddingBottom','paddingLeft'] as const){
    if(padding[key]!==undefined)n[key]=padding[key];
  }
  const gap=l.gap??l.itemSpacing;
  if(gap!==undefined)n.itemSpacing=gap;
  if(l.counterAxisSpacing!==undefined)n.counterAxisSpacing=l.counterAxisSpacing;
  const pa=upper(l.primaryAxisAlignItems);if(pa)n.primaryAxisAlignItems=pa;
  const ca=upper(l.counterAxisAlignItems);if(ca)n.counterAxisAlignItems=ca;
  const ps=upper(l.primaryAxisSizingMode);if(ps)n.primaryAxisSizingMode=ps;
  const cs=upper(l.counterAxisSizingMode);if(cs)n.counterAxisSizingMode=cs;
  const wrap=upper(l.wrap??l.layoutWrap);
  if(wrap)n.layoutWrap=wrap;
}
const STYLE_ASYNC_SETTERS: Record<(typeof STYLE_ID_FIELDS)[number], string> = {
  fillStyleId: 'setFillStyleIdAsync',
  strokeStyleId: 'setStrokeStyleIdAsync',
  effectStyleId: 'setEffectStyleIdAsync',
  gridStyleId: 'setGridStyleIdAsync',
  textStyleId: 'setTextStyleIdAsync'
};
async function resolveVariableByIdOrKey(id:string):Promise<Variable>{let v:Variable|null=null;try{v=await figma.variables.getVariableByIdAsync(id);}catch{}if(!v){try{v=await figma.variables.importVariableByKeyAsync(id);}catch{}}if(!v)throw new Error(`Variable not found: ${id}. Pass a variable ID or library key from get_variable_defs (local) or get_library_variables (enabled team libraries).`);return v;}
async function resolveFontName(family:string,styleOrWeight:unknown):Promise<FontName>{
  if(typeof styleOrWeight==='string'&&styleOrWeight.trim()){
    const exact:FontName={family:family.trim(),style:styleOrWeight.trim()};
    try{await figma.loadFontAsync(exact);return exact;}catch{}
  }
  const available=await figma.listAvailableFontsAsync();
  const resolved=resolveFontStyleFromAvailable(available,family,styleOrWeight);
  await figma.loadFontAsync(resolved);
  return resolved;
}
function nodeFontFamily(n:any,range:{start:number;end:number}|null):string{
  if(range&&range.end>range.start){
    try{
      const segs=n.getStyledTextSegments(['fontName'],range.start,range.end);
      if(segs[0]?.fontName?.family)return segs[0].fontName.family;
    }catch{}
  }
  if(n.fontName&&typeof n.fontName==='object'&&n.fontName.family)return n.fontName.family;
  return 'Inter';
}
async function clearTextVariableBindings(n:any,fields:readonly string[]=TEXT_VARIABLE_FIELDS,range:{start:number;end:number}|null=null){
  if(!n||n.type!=='TEXT')return;
  await loadTextFonts(n);
  const len=typeof n.characters==='string'?n.characters.length:0;
  for(const field of fields){
    if(range&&'setRangeBoundVariable'in n){
      try{n.setRangeBoundVariable(range.start,range.end,field,null);}catch{}
      continue;
    }
    try{n.setBoundVariable(field,null);}catch{}
    if(len>0&&'setRangeBoundVariable'in n){
      const bound=safeReadRaw(n,'boundVariables')?.[field];
      if(Array.isArray(bound)&&bound.length){
        try{n.setRangeBoundVariable(0,len,field,null);}catch{}
      }
    }
  }
}
function applyPaintBindingToList(paints:any[],variable:Variable|null,paintIndex?:unknown):any[]{
  const next=[...paints];
  if(paintIndex!==undefined){
    const idx=Number(paintIndex);
    if(!Number.isInteger(idx)||idx<0||idx>=next.length)throw new Error(`paintIndex ${String(paintIndex)} is out of bounds (length ${next.length})`);
    const paint=next[idx];
    if(!paint||paint.type!=='SOLID')throw new Error(`Paint at index ${idx} is ${String(paint?.type)}; only SOLID paints support color variable bindings`);
    next[idx]=figma.variables.setBoundVariableForPaint(paint,'color',variable);
    return next;
  }
  if(variable===null){
    return next.map(paint=>paint?.type==='SOLID'?figma.variables.setBoundVariableForPaint(paint,'color',null):paint);
  }
  if(!next.length)next.push({type:'SOLID',color:{r:0,g:0,b:0},opacity:1});
  if(next[0]?.type!=='SOLID')throw new Error(`Paint at index 0 is ${String(next[0]?.type)}; only SOLID paints support color variable bindings`);
  next[0]=figma.variables.setBoundVariableForPaint(next[0],'color',variable);
  return next;
}
function bindPaintColorVariable(n:any,target:'fills'|'strokes',variable:Variable|null,paintIndex?:unknown,range:{start:number;end:number}|null=null){
  if(!(target in n))throw new Error(`Node does not support ${target}`);
  const current=n[target];
  if(n.type==='TEXT'&&target==='fills'&&(typeof current==='symbol'||range!==null)){
    const segments=range?n.getStyledTextSegments(['fills'],range.start,range.end):n.getStyledTextSegments(['fills']);
    for(const segment of segments){
      const segPaints=Array.isArray(segment.fills)?segment.fills:[];
      n.setRangeFills(segment.start,segment.end,applyPaintBindingToList(segPaints,variable,paintIndex));
    }
    return;
  }
  if(typeof current==='symbol')throw new Error(`Cannot bind ${target} variable on a node with mixed ${target}`);
  const paints=Array.isArray(current)?current:[];
  n[target]=applyPaintBindingToList(paints,variable,paintIndex);
}
async function resolveStyleId(rawValue:unknown):Promise<{resolvedId:string;style:BaseStyle|null}>{
  const requested=typeof rawValue==='string'?rawValue.trim():'';
  if(!requested)return {resolvedId:'',style:null};
  let style:BaseStyle|null=null;
  try{style=await figma.getStyleByIdAsync(requested);}catch{}
  if(!style){try{style=await figma.importStyleByKeyAsync(requested);}catch{}}
  return {resolvedId:style?style.id:requested,style};
}
async function applyStyleProp(n:any,key:(typeof STYLE_ID_FIELDS)[number],rawValue:unknown,range:{start:number;end:number}|null=null){
  if(rawValue===undefined)return;
  if(rawValue!==null&&typeof rawValue!=='string')throw new Error(`${key} must be a style ID string or null`);
  const setter=STYLE_ASYNC_SETTERS[key];
  if(!(key in n)&&!(setter in n))throw new Error(`Node type ${n.type} does not support ${key}`);
  const {resolvedId,style}=await resolveStyleId(rawValue);
  if(n.type==='TEXT'){
    await loadTextFonts(n);
    if(key==='textStyleId'&&resolvedId){
      if(style&&style.type==='TEXT'&&(style as TextStyle).fontName)await figma.loadFontAsync((style as TextStyle).fontName);
      await clearTextVariableBindings(n,TEXT_VARIABLE_FIELDS,range);
    }
    if(range){
      if(key==='textStyleId'&&typeof n.setRangeTextStyleIdAsync==='function'){await n.setRangeTextStyleIdAsync(range.start,range.end,resolvedId);return;}
      if(key==='fillStyleId'&&typeof n.setRangeFillStyleIdAsync==='function'){await n.setRangeFillStyleIdAsync(range.start,range.end,resolvedId);return;}
    }
  }
  if(typeof n[setter]==='function')await n[setter](resolvedId);else n[key]=resolvedId;
}
async function applyTextProperties(p:any){
  const n=requireNode(p.nodeId) as any;
  if(n.type!=='TEXT')throw new Error('Node is not text');
  const x=p.properties??{};
  await loadTextFonts(n);
  const len=typeof n.characters==='string'?n.characters.length:0;
  const range=normalizeTextRange(x.start??p.start,x.end??p.end,len);
  if(x.unbindVariables===true)await clearTextVariableBindings(n,TEXT_VARIABLE_FIELDS,range);
  if(x.textStyleId!==undefined)await applyStyleProp(n,'textStyleId',x.textStyleId,range);
  if(x.fontName||x.fontFamily!==undefined||x.fontWeight!==undefined){
    let family:string;
    let styleOrWeight:unknown;
    if(x.fontName){
      if(typeof x.fontName!=='object'||!x.fontName.family)throw new Error('fontName must be {family, style?}');
      family=x.fontName.family;
      styleOrWeight=x.fontName.style??x.fontWeight;
    }else{
      family=typeof x.fontFamily==='string'&&x.fontFamily.trim()?x.fontFamily.trim():nodeFontFamily(n,range);
      styleOrWeight=x.fontWeight??(typeof n.fontName==='object'?n.fontName.style:undefined);
    }
    const resolvedFont=await resolveFontName(family,styleOrWeight);
    await clearTextVariableBindings(n,['fontFamily','fontStyle','fontWeight'],range);
    if(range)n.setRangeFontName(range.start,range.end,resolvedFont);
    else n.fontName=resolvedFont;
  }
  if(x.fontSize!==undefined){
    await clearTextVariableBindings(n,['fontSize'],range);
    if(range)n.setRangeFontSize(range.start,range.end,x.fontSize);else n.fontSize=x.fontSize;
  }
  if(x.lineHeight!==undefined){
    await clearTextVariableBindings(n,['lineHeight'],range);
    const lh=normalizeLineHeight(x.lineHeight);
    if(range)n.setRangeLineHeight(range.start,range.end,lh);else n.lineHeight=lh;
  }
  if(x.letterSpacing!==undefined){
    await clearTextVariableBindings(n,['letterSpacing'],range);
    const ls=normalizeLetterSpacing(x.letterSpacing);
    if(range)n.setRangeLetterSpacing(range.start,range.end,ls);else n.letterSpacing=ls;
  }
  if(x.textCase!==undefined){const tc=typeof x.textCase==='string'?x.textCase.trim().toUpperCase():x.textCase;if(range)n.setRangeTextCase(range.start,range.end,tc);else n.textCase=tc;}
  if(x.textDecoration!==undefined){const td=typeof x.textDecoration==='string'?x.textDecoration.trim().toUpperCase():x.textDecoration;if(range)n.setRangeTextDecoration(range.start,range.end,td);else n.textDecoration=td;}
  if(x.paragraphIndent!==undefined){await clearTextVariableBindings(n,['paragraphIndent'],range);n.paragraphIndent=x.paragraphIndent;}
  if(x.paragraphSpacing!==undefined){await clearTextVariableBindings(n,['paragraphSpacing'],range);n.paragraphSpacing=x.paragraphSpacing;}
  if(typeof x.autoRename==='boolean')n.autoRename=x.autoRename;
  if(typeof x.textAlignHorizontal==='string')n.textAlignHorizontal=x.textAlignHorizontal.trim().toUpperCase();
  if(typeof x.textAlignVertical==='string')n.textAlignVertical=x.textAlignVertical.trim().toUpperCase();
  if(typeof x.textAutoResize==='string')n.textAutoResize=x.textAutoResize.trim().toUpperCase();
  if(x.x!==undefined)n.x=x.x;
  if(x.y!==undefined)n.y=x.y;
  if(x.width!==undefined)n.resize(x.width,n.height);
  if(x.height!==undefined)n.resize(n.width,x.height);
  if(x.fillStyleId!==undefined)await applyStyleProp(n,'fillStyleId',x.fillStyleId,range);
  if(x.color!==undefined){
    const c=normalizeColor(x.color);
    const fills:Paint[]=[{type:'SOLID',color:{r:c.r,g:c.g,b:c.b},opacity:c.a}];
    if(range)n.setRangeFills(range.start,range.end,fills);else n.fills=fills;
  }else if(Array.isArray(x.fills)){
    if(range)n.setRangeFills(range.start,range.end,x.fills);else n.fills=x.fills;
  }
  recordChange(n);
  return serialize(n,0,true);
}
function normalizeEffectInputList(effects:unknown):any[]{
  if(!Array.isArray(effects))throw new Error('effects must be an array');
  return effects.map((e:any)=>{
    if(typeof e?.type!=='string'||!['DROP_SHADOW','INNER_SHADOW','LAYER_BLUR','BACKGROUND_BLUR'].includes(e.type))throw new Error(`Each effect needs a valid type, got: ${String(e?.type)}`);
    const effect:any={type:e.type,visible:e.visible!==false};
    if(e.type.includes('SHADOW')){
      effect.color=normalizeColor(e.color??'#000000',e.opacity);
      effect.offset={x:typeof e.offset?.x==='number'?e.offset.x:0,y:typeof e.offset?.y==='number'?e.offset.y:0};
      effect.radius=typeof e.radius==='number'?Math.max(0,e.radius):0;
      if(typeof e.spread==='number')effect.spread=e.spread;
    }else{
      effect.radius=typeof e.radius==='number'?Math.max(0,e.radius):0;
    }
    if(e.blendMode)effect.blendMode=e.blendMode;
    return effect;
  });
}
async function normalizePaintInputList(paints:unknown):Promise<Paint[]>{
  if(!Array.isArray(paints))throw new Error('paints must be an array');
  const out:Paint[]=[];
  for(const item of paints){
    if(typeof item==='string'){
      const c=normalizeColor(item);
      out.push({type:'SOLID',color:{r:c.r,g:c.g,b:c.b},opacity:c.a});
      continue;
    }
    if(item&&typeof item==='object'){
      const p=item as any;
      if(!p.type||p.type==='SOLID'){
        const c=p.color!==undefined?normalizeColor(p.color,p.opacity):{r:0,g:0,b:0,a:typeof p.opacity==='number'?clamp01(p.opacity):1};
        let paint:SolidPaint={type:'SOLID',color:{r:c.r,g:c.g,b:c.b},opacity:c.a};
        if(typeof p.variableId==='string'&&p.variableId){
          paint=figma.variables.setBoundVariableForPaint(paint,'color',await resolveVariableByIdOrKey(p.variableId));
        }
        out.push(paint);
        continue;
      }
      out.push(item as Paint);
      continue;
    }
    throw new Error('Each paint entry must be a color string or Paint object');
  }
  return out;
}
async function applyStyleFields(style:any,p:any,type:LocalStyleType){
  if(typeof p.name==='string'&&p.name.trim())style.name=p.name.trim();
  if(typeof p.newName==='string'&&p.newName.trim())style.name=p.newName.trim();
  if(typeof p.description==='string')style.description=p.description;
  if(type==='PAINT'){
    if(Array.isArray(p.paints)){
      style.paints=await normalizePaintInputList(p.paints);
    }else if(p.color!==undefined||p.variableId!==undefined){
      const c=p.color!==undefined?normalizeColor(p.color,p.opacity):{r:0,g:0,b:0,a:typeof p.opacity==='number'?clamp01(p.opacity):1};
      let paint:SolidPaint={type:'SOLID',color:{r:c.r,g:c.g,b:c.b},opacity:c.a};
      if(p.variableId===null||p.variableId===''){
        paint=figma.variables.setBoundVariableForPaint(paint,'color',null);
      }else if(typeof p.variableId==='string'&&p.variableId){
        paint=figma.variables.setBoundVariableForPaint(paint,'color',await resolveVariableByIdOrKey(p.variableId));
      }
      style.paints=[paint];
    }
    return;
  }
  if(type==='TEXT'){
    if(style.fontName){try{await figma.loadFontAsync(style.fontName);}catch{}}
    if(p.fontName||p.fontFamily!==undefined||p.fontWeight!==undefined){
      const family=p.fontName?.family??(typeof p.fontFamily==='string'&&p.fontFamily.trim()?p.fontFamily.trim():style.fontName?.family??'Inter');
      const styleOrWeight=p.fontName?.style??p.fontWeight??style.fontName?.style;
      style.fontName=await resolveFontName(family,styleOrWeight);
    }
    if(p.fontSize!==undefined)style.fontSize=p.fontSize;
    if(p.lineHeight!==undefined)style.lineHeight=normalizeLineHeight(p.lineHeight);
    if(p.letterSpacing!==undefined)style.letterSpacing=normalizeLetterSpacing(p.letterSpacing);
    if(p.textCase!==undefined)style.textCase=p.textCase;
    if(p.textDecoration!==undefined)style.textDecoration=p.textDecoration;
    if(p.paragraphIndent!==undefined)style.paragraphIndent=p.paragraphIndent;
    if(p.paragraphSpacing!==undefined)style.paragraphSpacing=p.paragraphSpacing;
    if(p.boundVariables&&typeof p.boundVariables==='object'){
      for(const [field,varId] of Object.entries(p.boundVariables)){
        if(!isTextVariableField(field))throw new Error(`Unsupported text style variable field: ${field}`);
        const v=varId===null||varId===''?null:await resolveVariableByIdOrKey(String(varId));
        style.setBoundVariable(field,v);
      }
    }
    return;
  }
  if(type==='EFFECT'){
    if(p.effects!==undefined)style.effects=normalizeEffectInputList(p.effects);
  }
}
async function createLocalStyle(p:any){
  const type=styleType(p.type);
  if(!type||type==='GRID')throw new Error('create_style supports type PAINT, TEXT, or EFFECT');
  if(typeof p.name!=='string'||!p.name.trim())throw new Error('name must be a non-empty string');
  const style=type==='PAINT'?figma.createPaintStyle():type==='TEXT'?figma.createTextStyle():figma.createEffectStyle();
  await applyStyleFields(style,p,type);
  return {type:style.type,...styleSummary(style)};
}
async function updateLocalStyle(p:any){
  const type=styleType(p.type);
  const style=selectStyle(await localStyles(type),{styleId:p.styleId,name:p.name,type});
  await applyStyleFields(style,{...p,name:undefined},style.type as LocalStyleType);
  return {type:style.type,...styleSummary(style)};
}
async function applyProps(n:any,p:any){
  if(!p||typeof p!=='object')return;
  for(const k of ['name','x','y','rotation','opacity','visible','locked','clipsContent','blendMode','isMask','autoRename','cornerRadius','topLeftRadius','topRightRadius','bottomRightRadius','bottomLeftRadius','constraints','layoutAlign','layoutGrow','layoutPositioning','minWidth','maxWidth','minHeight','maxHeight']){
    if(p[k]!==undefined&&k in n)n[k]=p[k];
  }
  if(p.width!==undefined||p.height!==undefined)n.resize(p.width??n.width,p.height??n.height);
  for(const styleField of STYLE_ID_FIELDS)if(p[styleField]!==undefined)await applyStyleProp(n,styleField,p[styleField]);
  if(p.fills)n.fills=p.fills;
  if(p.strokes)n.strokes=p.strokes;
  if(p.effects)n.effects=p.effects;
  if(p.layout)applyLayout(n,p.layout);
}
/*
 * A mixed-style text node exposes `fontName` as a symbol. Loading that symbol
 * throws, so the old code could not even move such a node. Load every font the
 * ranges actually use instead, and never force one font onto the node.
 */
async function loadTextFonts(n:any){const name=n.fontName;if(typeof name==='symbol'){const characters=typeof n.characters==='string'?n.characters:'';try{const fonts=n.getRangeAllFontNames(0,characters.length);await Promise.all(fonts.map((font:any)=>figma.loadFontAsync(font)));}catch{}return;}await figma.loadFontAsync(name as FontName);}
function normalizeVariableValue(resolvedType:string,value:any){if(resolvedType==='COLOR'){if(typeof value==='string')return normalizeColor(value);if(value&&typeof value==='object'&&typeof value.r==='number')return normalizeColor(value);}return value;}
async function createNode(type:string,s:any,parentId?:string){if(!['TEXT','ELLIPSE','LINE','FRAME','RECTANGLE'].includes(type))throw new Error(`Unsupported node type: ${type}`);const parent:any=parentId?requireNode(parentId):figma.currentPage;const n:any=type==='TEXT'?figma.createText():type==='ELLIPSE'?figma.createEllipse():type==='LINE'?figma.createLine():type==='FRAME'?figma.createFrame():figma.createRectangle();if(type==='TEXT'){const font=s?.fontName&&typeof s.fontName==='object'?await resolveFontName(s.fontName.family??'Inter',s.fontName.style??s.fontWeight):{family:'Inter',style:'Regular'};await figma.loadFontAsync(font);n.fontName=font;}parent.appendChild(n);await applyProps(n,s??{});if(type==='TEXT'){const characters=textCharacters(s);if(characters!==undefined)n.characters=characters;}recordChange(n);return serialize(n);}
async function createImage(p:any){if(typeof p.src!=='string'||!p.src.startsWith('data:'))throw new Error('create_image expects a data URI. Remote URLs are fetched by the bridge before they reach the plugin.');const encoded=p.src.split(',')[1];if(!encoded)throw new Error('Invalid data URI');if(encoded.length>20*1024*1024)throw new Error('Image exceeds the 15 MB limit');const parent:any=p.parentId?requireNode(p.parentId):figma.currentPage;const n:any=figma.createRectangle();parent.appendChild(n);const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));n.fills=[{type:'IMAGE',imageHash:figma.createImage(bytes).hash,scaleMode:'FILL'}];await applyProps(n,p.node??{});recordChange(n);return serialize(n);}
async function createSvgNode(p:any){
  if(typeof p.svg!=='string'||!p.svg.trim())throw new Error('svg must be a non-empty SVG string');
  const node=figma.createNodeFromSvg(p.svg);
  const parent:any=p.parentId?requireNode(p.parentId):figma.currentPage;
  if(!('appendChild'in parent))throw new Error('Parent cannot contain children');
  parent.appendChild(node);
  const props=p.properties??p.node;
  if(props)await applyProps(node,props);
  recordChange(node);
  return serialize(node);
}
function runBooleanOperation(p:any){
  const op=typeof p.operation==='string'?p.operation.toUpperCase():'';
  if(!['UNION','SUBTRACT','INTERSECT','EXCLUDE'].includes(op))throw new Error('operation must be UNION, SUBTRACT, INTERSECT, or EXCLUDE');
  if(!Array.isArray(p.nodeIds)||p.nodeIds.length<2)throw new Error('boolean_operation requires at least 2 nodeIds');
  const nodes=p.nodeIds.map(requireNode);
  const parent=(p.parentId?requireNode(p.parentId):nodes[0].parent) as (BaseNode&ChildrenMixin)|null;
  if(!parent||!('appendChild'in parent))throw new Error('Invalid parent for boolean_operation');
  const result=op==='UNION'?figma.union(nodes,parent):op==='SUBTRACT'?figma.subtract(nodes,parent):op==='INTERSECT'?figma.intersect(nodes,parent):figma.exclude(nodes,parent);
  if(typeof p.name==='string'&&p.name.trim())result.name=p.name.trim();
  recordChange(result);
  return serialize(result);
}
async function listComponents(p:any){
  const limit=Math.max(1,Math.min(200,Number.isFinite(p.limit)?Math.floor(p.limit):50));
  const query=typeof p.query==='string'?p.query.trim():'';
  const pages=p.allPages===true?figma.root.children:[pageTarget(p.pageId)];
  const results:any[]=[];
  for(const page of pages){
    if(p.allPages===true&&typeof (page as any).loadAsync==='function'){try{await (page as any).loadAsync();}catch{}}
    walkNodes(page,n=>{
      if(results.length>=limit)return true;
      if(n.type!=='COMPONENT'&&n.type!=='COMPONENT_SET')return;
      if(query&&!matchesQuery(n.name,query))return;
      results.push(compact({
        id:n.id,
        type:n.type,
        name:n.name,
        key:safeRead(n,'key'),
        description:safeRead(n,'description'),
        pageId:page.id,
        pageName:page.name,
        width:safeRead(n,'width'),
        height:safeRead(n,'height'),
        variantProperties:safeRead(n,'variantProperties'),
        componentPropertyDefinitions:safeRead(n,'componentPropertyDefinitions')
      }));
    });
    if(results.length>=limit)break;
  }
  return {total:results.length,components:results};
}
async function managePages(p:any){
  const action=typeof p.action==='string'?p.action.toLowerCase():'list';
  if(action==='list'){
    return {currentPageId:figma.currentPage.id,pages:figma.root.children.map(page=>({id:page.id,name:page.name}))};
  }
  if(action==='create'){
    const page=figma.createPage();
    if(typeof p.name==='string'&&p.name.trim())page.name=p.name.trim();
    if(p.switchTo===true)await figma.setCurrentPageAsync(page);
    return {id:page.id,name:page.name,currentPageId:figma.currentPage.id};
  }
  const target=p.pageId
    ?pageTarget(p.pageId)
    :typeof p.name==='string'&&p.name.trim()
      ?figma.root.children.find(page=>page.name.toLowerCase()===p.name.trim().toLowerCase())
      :figma.currentPage;
  if(!target)throw new Error(`Page not found: ${String(p.pageId??p.name)}`);
  if(action==='switch'){
    await figma.setCurrentPageAsync(target);
    return {id:target.id,name:target.name,currentPageId:figma.currentPage.id};
  }
  if(action==='rename'){
    const newName=typeof p.newName==='string'&&p.newName.trim()?p.newName.trim():typeof p.name==='string'&&p.name.trim()?p.name.trim():'';
    if(!newName)throw new Error('newName must be a non-empty string');
    const previousName=target.name;
    target.name=newName;
    return {id:target.id,previousName,name:target.name};
  }
  throw new Error('action must be list, create, switch, or rename');
}
function pageTarget(pageId?:string):PageNode{if(pageId){const page=figma.getNodeById(pageId);if(!page||page.type!=='PAGE')throw new Error(`Page not found: ${pageId}`);return page as PageNode;}return figma.currentPage;}
function walkNodes(node:BaseNode,cb:(n:SceneNode)=>boolean|void){if('children' in node)for(const child of (node as ChildrenMixin).children as SceneNode[]){const stop=cb(child);if(stop)return;walkNodes(child,cb);}}
function collectAliasIds(value:any,out:Set<string>){
  if(!value)return;
  if(Array.isArray(value)){for(const item of value)collectAliasIds(item,out);return;}
  if(typeof value==='object'){
    if(value.type==='VARIABLE_ALIAS'&&typeof value.id==='string'){out.add(value.id);return;}
    for(const child of Object.values(value))collectAliasIds(child,out);
  }
}
function nodeHasStyleId(n:any,targetId:string):boolean{
  for(const key of STYLE_ID_FIELDS){if(safeReadRaw(n,key)===targetId)return true;}
  if(n.type==='TEXT'){
    try{
      for(const seg of n.getStyledTextSegments(['textStyleId','fillStyleId'])){
        if(seg.textStyleId===targetId||seg.fillStyleId===targetId)return true;
      }
    }catch{}
  }
  return false;
}
function nodeHasVariableId(n:any,targetId:string):boolean{
  const ids=new Set<string>();
  collectAliasIds(safeReadRaw(n,'boundVariables'),ids);
  return ids.has(targetId);
}
function nodeHasSolidColor(n:any,targetHex:string):boolean{
  const fills=safeReadRaw(n,'fills');
  if(Array.isArray(fills)){
    for(const paint of fills){if(paint?.type==='SOLID'&&paint.color&&rgbToHex(paint.color)===targetHex)return true;}
  }
  if(n.type==='TEXT'&&typeof fills==='symbol'){
    try{
      for(const seg of n.getStyledTextSegments(['fills'])){
        if(Array.isArray(seg.fills))for(const paint of seg.fills){if(paint?.type==='SOLID'&&paint.color&&rgbToHex(paint.color)===targetHex)return true;}
      }
    }catch{}
  }
  return false;
}
function findNodes(p:any){
  if(p.query===undefined&&!p.type&&!p.styleId&&!p.variableId&&!p.color)throw new Error('Provide query, type, styleId, variableId, or color');
  const limit=Math.max(1,Math.min(200,Number.isFinite(p.limit)?Math.floor(p.limit):50));
  const typeFilter=typeof p.type==='string'&&p.type?p.type.toUpperCase():null;
  const query=typeof p.query==='string'?p.query.trim():'';
  const styleId=typeof p.styleId==='string'&&p.styleId.trim()?p.styleId.trim():null;
  const variableId=typeof p.variableId==='string'&&p.variableId.trim()?p.variableId.trim():null;
  const colorHex=p.color!==undefined?rgbToHex(normalizeColor(p.color)):null;
  const includeDetails=p.includeDetails===true;
  const results:any[]=[];
  const page=pageTarget(p.pageId);
  walkNodes(page,n=>{
    if(results.length>=limit)return true;
    if(typeFilter&&n.type!==typeFilter)return;
    if(query&&!matchesQuery(n.name,query))return;
    if(styleId&&!nodeHasStyleId(n,styleId))return;
    if(variableId&&!nodeHasVariableId(n,variableId))return;
    if(colorHex&&!nodeHasSolidColor(n,colorHex))return;
    results.push(includeDetails?serialize(n,0):{id:n.id,type:n.type,name:n.name,pageId:page.id,pageName:page.name});
  });
  return {query:p.query,pageId:page.id,total:results.length,results};
}
function findText(p:any){const limit=Math.max(1,Math.min(200,Number.isFinite(p.limit)?Math.floor(p.limit):50));const results:any[]=[];const page=pageTarget(p.pageId);walkNodes(page,n=>{if(results.length>=limit)return true;if(n.type!=='TEXT')return;const content=(n as any).characters??'';if(matchesQuery(content,p.query))results.push({id:n.id,type:'TEXT',name:n.name,pageId:page.id,pageName:page.name,preview:content.length>200?`${content.slice(0,200)}…`:content});});return {query:p.query,pageId:page.id,total:results.length,results};}
async function extractDesignTokens(p:any){
  const maxNodes=Math.max(1,Math.min(10000,Number.isFinite(p.maxNodes)?Math.floor(p.maxNodes):2000));
  const page=pageTarget(p.pageId);
  const fontSizes=new Map<number,number>();
  const fontFamilies=new Map<string,number>();
  const colors=new Map<string,number>();
  const radii=new Map<number,number>();
  const spacing=new Map<number,number>();
  const opacities=new Map<number,number>();
  const nodeTypes=new Map<string,number>();
  const styleCounts=new Map<string,number>();
  const variableCounts=new Map<string,number>();
  let visited=0;
  walkNodes(page,n=>{
    if(visited>=maxNodes)return true;
    visited++;
    const anyN:any=n;
    nodeTypes.set(n.type,(nodeTypes.get(n.type)??0)+1);
    for(const key of STYLE_ID_FIELDS){
      const sid=safeReadRaw(anyN,key);
      if(typeof sid==='string'&&sid)styleCounts.set(sid,(styleCounts.get(sid)??0)+1);
    }
    const varIds=new Set<string>();
    collectAliasIds(safeReadRaw(anyN,'boundVariables'),varIds);
    for(const vid of varIds)variableCounts.set(vid,(variableCounts.get(vid)??0)+1);
    if(n.type==='TEXT'){
      try{
        for(const segment of anyN.getStyledTextSegments(['fontName','fontSize','textStyleId','fillStyleId'])){
          if(segment.fontName?.family)fontFamilies.set(segment.fontName.family,(fontFamilies.get(segment.fontName.family)??0)+1);
          if(typeof segment.fontSize==='number'){const size=Math.round(segment.fontSize*100)/100;fontSizes.set(size,(fontSizes.get(size)??0)+1);}
          if(typeof segment.textStyleId==='string'&&segment.textStyleId&&anyN.textStyleId!==segment.textStyleId)styleCounts.set(segment.textStyleId,(styleCounts.get(segment.textStyleId)??0)+1);
          if(typeof segment.fillStyleId==='string'&&segment.fillStyleId&&anyN.fillStyleId!==segment.fillStyleId)styleCounts.set(segment.fillStyleId,(styleCounts.get(segment.fillStyleId)??0)+1);
        }
      }catch{}
    }else{
      if(typeof anyN.fontSize==='number'){const size=Math.round(anyN.fontSize*100)/100;fontSizes.set(size,(fontSizes.get(size)??0)+1);}
      if(anyN.fontName?.family)fontFamilies.set(anyN.fontName.family,(fontFamilies.get(anyN.fontName.family)??0)+1);
    }
    if(Array.isArray(anyN.fills))for(const paint of anyN.fills){if(paint?.type==='SOLID'&&paint.color&&typeof paint.color.r==='number'){const hex=rgbToHex(paint.color);colors.set(hex,(colors.get(hex)??0)+1);}}
    if(typeof anyN.cornerRadius==='number')radii.set(anyN.cornerRadius,(radii.get(anyN.cornerRadius)??0)+1);
    for(const key of ['itemSpacing','paddingTop','paddingRight','paddingBottom','paddingLeft'])if(typeof anyN[key]==='number')spacing.set(anyN[key],(spacing.get(anyN[key])??0)+1);
    if(typeof anyN.opacity==='number')opacities.set(anyN.opacity,(opacities.get(anyN.opacity)??0)+1);
  });
  const includeDetails=p.includeDetails===true;
  const usedStyles:any[]=[];
  for(const [id,count] of [...styleCounts.entries()].sort((a,b)=>b[1]-a[1]).slice(0,includeDetails?50:30)){
    try{
      const style=await figma.getStyleByIdAsync(id);
      usedStyles.push(style?(includeDetails?{count,type:style.type,...styleSummary(style)}:{id:style.id,name:style.name,type:style.type,count}):{id,count});
    }catch{usedStyles.push({id,count});}
  }
  const usedVariables:any[]=[];
  for(const [id,count] of [...variableCounts.entries()].sort((a,b)=>b[1]-a[1]).slice(0,includeDetails?80:40)){
    try{
      const v=await figma.variables.getVariableByIdAsync(id);
      usedVariables.push(v?(includeDetails?{count,...variableSummary(v)}:{id:v.id,name:v.name,resolvedType:v.resolvedType,count}):{id,count});
    }catch{usedVariables.push({id,count});}
  }
  return {pageId:page.id,pageName:page.name,nodeCount:visited,nodeTypes:topEntries(nodeTypes,20),typography:{fontSizes:topEntries(fontSizes,20),fontFamilies:topEntries(fontFamilies,20)},colors:topEntries(colors,30),radii:topEntries(radii,20),spacing:topEntries(spacing,20),opacities:topEntries(opacities,10),usedStyles,usedVariables};
}
function topEntries(map:Map<any,number>,max:number){return [...map.entries()].sort((a,b)=>b[1]-a[1]).slice(0,max).map(([value,count])=>({value,count}));}
function rgbToHex(color:any){const r=Math.round(color.r*255).toString(16).padStart(2,'0');const g=Math.round(color.g*255).toString(16).padStart(2,'0');const b=Math.round(color.b*255).toString(16).padStart(2,'0');return `#${r}${g}${b}`.toUpperCase();}
function reconcileRemovals(node:any,desired:any,out:any[],depth=0){if(depth>32||!desired||typeof desired!=='object'||!Array.isArray(desired.children)||!('children'in node))return;const wanted=new Set(desired.children.map((child:any)=>child?.key).filter((key:unknown)=>typeof key==='string'&&key));for(const child of [...node.children]){let key='';try{key=child.getPluginData('pholly-key');}catch{key='';}if(key&&!wanted.has(key))out.push(child);}for(const child of desired.children){let match:any=null;try{match=node.children.find((candidate:any)=>candidate.getPluginData('pholly-key')===child?.key);}catch{}if(match)reconcileRemovals(match,child,out,depth+1);}}
async function renderTree(tree:any,parent:any,mode:string):Promise<any>{const visit=async(d:any,p:any):Promise<SceneNode>=>{let n:any;if(mode==='reconcile'&&d.key&&'children'in p)n=(p as ChildrenMixin).children.find(x=>x.getPluginData('pholly-key')===d.key);if(n&&n.type!==d.type)throw new Error(`Reconcile key "${d.key}" is ${n.type} but the tree asks for ${d.type}. Remove the layer or use a different key.`);if(!n){const r=await createNode(d.type,{...d,content:undefined},p.id);n=figma.getNodeById(r.id)!;}else await applyProps(n,d);if(d.key)n.setPluginData('pholly-key',d.key);if(d.content!==undefined&&n.type==='TEXT'){await loadTextFonts(n);n.characters=d.content;}if(d.children&&'children'in n){for(const c of d.children)await visit(c,n);if(mode==='reconcile'){const desired=new Set(d.children.map((child:any)=>child?.key).filter((key:unknown)=>typeof key==='string'&&key));for(const child of [...n.children]){let key='';try{key=child.getPluginData('pholly-key');}catch{key='';}if(key&&!desired.has(key))child.remove();}}}return n;};return serialize(await visit(tree,parent));}
type LocalStyleType = 'PAINT'|'TEXT'|'EFFECT'|'GRID';
const STYLE_TYPES: LocalStyleType[] = ['PAINT','TEXT','EFFECT','GRID'];
function styleType(value:unknown):LocalStyleType|undefined{if(value===undefined||value===null||value==='')return undefined;if(typeof value!=='string')throw new Error('type must be PAINT, TEXT, EFFECT, or GRID');const type=value.toUpperCase();if(!STYLE_TYPES.includes(type as LocalStyleType))throw new Error('type must be PAINT, TEXT, EFFECT, or GRID');return type as LocalStyleType;}
async function localStyles(type?:LocalStyleType):Promise<any[]>{if(type==='PAINT')return figma.getLocalPaintStylesAsync();if(type==='TEXT')return figma.getLocalTextStylesAsync();if(type==='EFFECT')return figma.getLocalEffectStylesAsync();if(type==='GRID')return figma.getLocalGridStylesAsync();const [paint,text,effect,grid]=await Promise.all([figma.getLocalPaintStylesAsync(),figma.getLocalTextStylesAsync(),figma.getLocalEffectStylesAsync(),figma.getLocalGridStylesAsync()]);return [...paint,...text,...effect,...grid];}
function styleSummary(s:any){return compact({id:s.id,name:s.name,key:s.key,description:s.description,paints:s.paints,fontName:s.fontName,fontSize:s.fontSize,lineHeight:s.lineHeight,letterSpacing:s.letterSpacing,textCase:s.textCase,textDecoration:s.textDecoration,effects:s.effects,layoutGrids:s.layoutGrids,boundVariables:nonEmptyObject(safeRead(s,'boundVariables'))});}
function validateTree(tree:any){const errors:string[]=[];const keys=new Set<string>();const types=new Set(['FRAME','TEXT','RECTANGLE','ELLIPSE','LINE']);const visit=(n:any,path:string,depth:number)=>{if(depth>32){errors.push(`${path} is nested too deeply`);return;}if(!n||typeof n!=='object'){errors.push(`${path} must be an object`);return;}if(!types.has(n.type))errors.push(`${path}.type is unsupported: ${String(n.type)}`);if(n.key){if(typeof n.key!=='string')errors.push(`${path}.key must be a string`);else{if(keys.has(n.key))errors.push(`${path}.key is duplicated: ${n.key}`);keys.add(n.key);}}for(const field of ['width','height'])if(n[field]!==undefined&&(!(n[field]>0)||!Number.isFinite(n[field])))errors.push(`${path}.${field} must be a positive finite number`);if(n.opacity!==undefined&&(n.opacity<0||n.opacity>1))errors.push(`${path}.opacity must be between 0 and 1`);if(n.children!==undefined){if(!Array.isArray(n.children))errors.push(`${path}.children must be an array`);else if(n.type!=='FRAME')errors.push(`${path}.children is only supported on FRAME nodes`);else n.children.forEach((c:any,i:number)=>visit(c,`${path}.children[${i}]`,depth+1));}};visit(tree,'tree',0);return {valid:errors.length===0,errors,nodeCount:countTree(tree)};}
function countTree(n:any):number{return n&&typeof n==='object'?1+(Array.isArray(n.children)?n.children.reduce((sum:number,c:any)=>sum+countTree(c),0):0):0;}
function variableSummary(v:any){return {id:v.id,name:v.name,description:v.description,resolvedType:v.resolvedType,variableCollectionId:v.variableCollectionId,valuesByMode:v.valuesByMode,scopes:v.scopes};}
function variableCollectionSummary(c:any){return {id:c.id,name:c.name,modes:c.modes,defaultModeId:c.defaultModeId,variableIds:c.variableIds};}
async function listLibraryVariables(p:any){
  if(!figma.teamLibrary||typeof figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync!=='function'){
    throw new Error('Team library API is unavailable. Ensure manifest.json includes "teamlibrary" permission and re-import the plugin.');
  }
  // Validate query/resolvedType/collection inputs before talking to the team library API.
  const resolvedType=normalizeVariableResolvedType(p.resolvedType);
  filterLibraryVariables([],{query:p.query,resolvedType,limit:p.limit});
  const allCollections=await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync();
  const matchedCollections=filterLibraryCollections(allCollections,p.collection);
  const entries:LibraryVariableEntry[]=[];
  const errors:Array<{collection:string;libraryName:string;key:string;error:string}>=[];
  for(const collection of matchedCollections){
    try{
      const vars=await figma.teamLibrary.getVariablesInLibraryCollectionAsync(collection.key);
      for(const v of vars){
        entries.push({
          collection:collection.name,
          libraryName:collection.libraryName,
          name:v.name,
          key:v.key,
          resolvedType:v.resolvedType
        });
      }
    }catch(error){
      errors.push({
        collection:collection.name,
        libraryName:collection.libraryName,
        key:collection.key,
        error:error instanceof Error?error.message:String(error)
      });
    }
  }
  if(matchedCollections.length>0&&errors.length===matchedCollections.length){
    throw new Error(`Failed to read team library variables: ${errors[0].error}`);
  }
  const filtered=filterLibraryVariables(entries,{query:p.query,resolvedType,limit:p.limit});
  return {
    collections:allCollections.map(c=>({name:c.name,libraryName:c.libraryName,key:c.key})),
    ...filtered,
    ...(errors.length?{errors}:{}),
    ...(allCollections.length===0?{note:'No enabled team library variable collections were found in this file. Enable a library in Figma or use get_variable_defs for local variables.'}:{})
  };
}
function toBase64(bytes:Uint8Array){let binary='';for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(binary);}
function jsonSafe(value:any):any{if(typeof value==='symbol')return 'MIXED';if(Array.isArray(value))return value.map(jsonSafe);if(value&&typeof value==='object'){const out:any={};for(const key of Object.keys(value)){const next=jsonSafe(value[key]);if(next!==undefined)out[key]=next;}return out;}return value;}
function nonEmptyStyle(value:any){return typeof value==='string'&&value?value:undefined;}
function nonEmptyObject(value:any){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length?value:undefined;}
function serialize(n:any,depth=6,detailed=false,includeChildDetails=detailed):any{
  if(!n)return null;
  const o:any={id:n.id,type:n.type,name:n.name};
  if('characters'in n)o.content=jsonSafe(n.characters);
  if('x'in n){o.x=jsonSafe(n.x);o.y=jsonSafe(n.y);o.width=jsonSafe(n.width);o.height=jsonSafe(n.height);o.rotation=jsonSafe(n.rotation);o.opacity=jsonSafe(n.opacity);o.visible=jsonSafe(n.visible);}
  if('fills'in n)o.fills=jsonSafe(n.fills);
  if('strokes'in n)o.strokes=jsonSafe(n.strokes);
  if('effects'in n)o.effects=jsonSafe(n.effects);
  if('layoutMode'in n){
    const layoutObj=detailed
      ?{mode:n.layoutMode,itemSpacing:n.itemSpacing,counterAxisSpacing:n.counterAxisSpacing,paddingTop:n.paddingTop,paddingRight:n.paddingRight,paddingBottom:n.paddingBottom,paddingLeft:n.paddingLeft,primaryAxisAlignItems:n.primaryAxisAlignItems,counterAxisAlignItems:n.counterAxisAlignItems,primaryAxisSizingMode:n.primaryAxisSizingMode,counterAxisSizingMode:n.counterAxisSizingMode,layoutWrap:n.layoutWrap}
      :{mode:n.layoutMode,itemSpacing:n.itemSpacing,paddingTop:n.paddingTop,paddingRight:n.paddingRight,paddingBottom:n.paddingBottom,paddingLeft:n.paddingLeft};
    o.layout=jsonSafe(layoutObj);
  }
  if(n.type==='TEXT'){
    const textMeta=detailed
      ?{fontName:safeRead(n,'fontName'),fontSize:safeRead(n,'fontSize'),lineHeight:safeRead(n,'lineHeight'),letterSpacing:safeRead(n,'letterSpacing'),textCase:safeRead(n,'textCase'),textDecoration:safeRead(n,'textDecoration')}
      :{fontName:safeRead(n,'fontName'),fontSize:safeRead(n,'fontSize')};
    Object.assign(o,compact(textMeta));
  }
  const rawBound=nonEmptyObject(safeRead(n,'boundVariables'));
  const boundKeys=rawBound?Object.keys(rawBound):undefined;
  const styles=compact({
    fillStyleId:nonEmptyStyle(safeRead(n,'fillStyleId')),
    strokeStyleId:nonEmptyStyle(safeRead(n,'strokeStyleId')),
    effectStyleId:nonEmptyStyle(safeRead(n,'effectStyleId')),
    textStyleId:nonEmptyStyle(safeRead(n,'textStyleId')),
    gridStyleId:nonEmptyStyle(safeRead(n,'gridStyleId')),
    boundVariables:detailed?rawBound:undefined,
    boundVariableFields:!detailed&&boundKeys?.length?boundKeys:undefined
  });
  if(Object.keys(styles).length)o.styles=styles;
  if(depth>0&&'children'in n)o.children=n.children.map((x:any)=>serialize(x,depth-1,includeChildDetails,includeChildDetails));
  return o;
}

async function inspectSelection(p:any):Promise<any>{
  const depth=Math.max(0,Math.min(12,Number.isFinite(p.depth)?Math.floor(p.depth):8));
  const scale=Math.max(0.1,Math.min(4,Number.isFinite(p.scale)?p.scale:1));
  const includeHidden=p.includeHidden===true;
  const vectorMaxSize=Math.max(16,Math.min(4096,Number.isFinite(p.vectorMaxSize)?p.vectorMaxSize:512));
  const nodes:SceneNode[]=p.nodeId?[requireNode(p.nodeId)]:[...figma.currentPage.selection];
  if(!nodes.length)throw new Error('No Figma node is selected. Select a frame or pass nodeId.');
  const primary:any=nodes[0];
  const inventory=collectInventories(nodes,includeHidden,vectorMaxSize);
  const result:any={
    source:p.nodeId?'node':'selection',
    file:{fileKey,name:figma.root.name,pageId:figma.currentPage.id,pageName:figma.currentPage.name},
    selectionCount:nodes.length,
    primaryNodeId:primary.id,
    implementationRules:implementationRules(),
    textInventory:inventory.textInventory,
    assetInventory:inventory.assetInventory,
    nodes:nodes.map(node=>uiSpecification(node,depth,includeHidden))
  };
  if(p.includeScreenshot!==false&&'exportAsync'in primary){
    const format=p.format==='JPG'?'JPG':'PNG';
    const bytes=await primary.exportAsync({format,constraint:{type:'SCALE',value:scale}});
    result.screenshot={format,scale,base64:toBase64(bytes)};
  }
  return result;
}

async function exportSelectionAssets(p:any):Promise<any>{
  const includeHidden=p.includeHidden===true;
  const vectorMaxSize=Math.max(16,Math.min(4096,Number.isFinite(p.vectorMaxSize)?p.vectorMaxSize:512));
  const nodes:SceneNode[]=p.nodeId?[requireNode(p.nodeId)]:[...figma.currentPage.selection];
  if(!nodes.length)throw new Error('No Figma node is selected. Select a frame or pass nodeId.');
  const inventory=collectInventories(nodes,includeHidden,vectorMaxSize);
  const assets:any[]=[];
  const failures:any[]=[];
  if(p.includeRaster!==false){
    for(const candidate of inventory.assetInventory.filter((asset:any)=>asset.kind==='raster')){
      try{
        const image=figma.getImageByHash(candidate.imageHash);
        if(!image)throw new Error('Figma image data is unavailable');
        let bytes=await image.getBytesAsync();
        let mimeType=detectImageMime(bytes);
        let kind='raster';
        if(!mimeType){
          const owner:any=figma.getNodeById(candidate.nodeIds[0]);
          if(!owner||!('exportAsync'in owner))throw new Error('Unknown raster format and owning node is not exportable');
          bytes=await owner.exportAsync({format:'PNG'});
          mimeType='image/png';
          kind='raster-render';
        }
        assets.push({...candidate,kind,mimeType,base64:toBase64(bytes)});
      }catch(error){failures.push({assetKey:candidate.assetKey,kind:candidate.kind,nodeIds:candidate.nodeIds,message:error instanceof Error?error.message:String(error)});}
    }
  }
  if(p.includeVectors!==false){
    for(const candidate of inventory.assetInventory.filter((asset:any)=>asset.kind==='vector')){
      try{
        const node:any=figma.getNodeById(candidate.nodeId);
        if(!node||!('exportAsync'in node))throw new Error('Vector asset node is unavailable or not exportable');
        try{const bytes=await node.exportAsync({format:'SVG'});assets.push({...candidate,mimeType:'image/svg+xml',base64:toBase64(bytes)});}
        catch{const bytes=await node.exportAsync({format:'PNG',constraint:{type:'SCALE',value:2}});assets.push({...candidate,kind:'vector-render',mimeType:'image/png',base64:toBase64(bytes)});}
      }catch(error){failures.push({assetKey:candidate.assetKey,kind:candidate.kind,nodeIds:[candidate.nodeId],message:error instanceof Error?error.message:String(error)});}
    }
  }
  return {source:p.nodeId?'node':'selection',file:{fileKey,name:figma.root.name,pageId:figma.currentPage.id,pageName:figma.currentPage.name},selectionCount:nodes.length,implementationRules:implementationRules(),textInventory:inventory.textInventory,assetInventory:inventory.assetInventory,assets,failures};
}

function uiSpecification(node:SceneNode,depth:number,includeHidden=false):any{
  const n:any=node;
  const geometry=compact({x:safeRead(n,'x'),y:safeRead(n,'y'),width:safeRead(n,'width'),height:safeRead(n,'height'),rotation:safeRead(n,'rotation'),absoluteBoundingBox:safeRead(n,'absoluteBoundingBox')});
  const appearance=compact({visible:safeRead(n,'visible'),opacity:safeRead(n,'opacity'),blendMode:safeRead(n,'blendMode'),fills:normalizePaints(safeRead(n,'fills')),strokes:normalizePaints(safeRead(n,'strokes')),strokeWeight:safeRead(n,'strokeWeight'),strokeAlign:safeRead(n,'strokeAlign'),dashPattern:safeRead(n,'dashPattern'),cornerRadius:safeRead(n,'cornerRadius'),topLeftRadius:safeRead(n,'topLeftRadius'),topRightRadius:safeRead(n,'topRightRadius'),bottomRightRadius:safeRead(n,'bottomRightRadius'),bottomLeftRadius:safeRead(n,'bottomLeftRadius'),effects:normalizeEffects(safeRead(n,'effects'))});
  const layout=compact({mode:safeRead(n,'layoutMode'),wrap:safeRead(n,'layoutWrap'),itemSpacing:safeRead(n,'itemSpacing'),counterAxisSpacing:safeRead(n,'counterAxisSpacing'),paddingTop:safeRead(n,'paddingTop'),paddingRight:safeRead(n,'paddingRight'),paddingBottom:safeRead(n,'paddingBottom'),paddingLeft:safeRead(n,'paddingLeft'),primaryAxisAlignItems:safeRead(n,'primaryAxisAlignItems'),counterAxisAlignItems:safeRead(n,'counterAxisAlignItems'),primaryAxisSizingMode:safeRead(n,'primaryAxisSizingMode'),counterAxisSizingMode:safeRead(n,'counterAxisSizingMode'),layoutAlign:safeRead(n,'layoutAlign'),layoutGrow:safeRead(n,'layoutGrow'),layoutPositioning:safeRead(n,'layoutPositioning'),minWidth:safeRead(n,'minWidth'),maxWidth:safeRead(n,'maxWidth'),minHeight:safeRead(n,'minHeight'),maxHeight:safeRead(n,'maxHeight'),constraints:safeRead(n,'constraints'),clipsContent:safeRead(n,'clipsContent')});
  const styles=compact({fillStyleId:safeRead(n,'fillStyleId'),strokeStyleId:safeRead(n,'strokeStyleId'),effectStyleId:safeRead(n,'effectStyleId'),textStyleId:safeRead(n,'textStyleId'),gridStyleId:safeRead(n,'gridStyleId'),boundVariables:safeRead(n,'boundVariables')});
  const spec:any={id:n.id,type:n.type,name:n.name,geometry,appearance,layout,styles,css:cssHints(n,appearance,layout)};
  if(n.type==='TEXT')spec.text=textSpecification(n);
  if(n.type==='INSTANCE')spec.instance=compact({componentProperties:safeRead(n,'componentProperties'),mainComponent:safeNodeReference(safeReadRaw(n,'mainComponent'))});
  if(n.type==='COMPONENT'||n.type==='COMPONENT_SET')spec.component=compact({propertyDefinitions:safeRead(n,'componentPropertyDefinitions'),variantProperties:safeRead(n,'variantProperties')});
  if(depth>0&&'children'in n)spec.children=n.children.filter((child:SceneNode)=>includeHidden||(child as any).visible!==false).map((child:SceneNode)=>uiSpecification(child,depth-1,includeHidden));
  return compact(spec);
}

function collectInventories(nodes:SceneNode[],includeHidden:boolean,vectorMaxSize:number):{textInventory:any[];assetInventory:any[]}{
  const textInventory:any[]=[];
  const vectorAssets:any[]=[];
  const rasterAssets=new Map<string,any>();
  const visit=(node:SceneNode,parentPath:string,effectiveParentVisible:boolean)=>{
    const n:any=node;
    const ownVisible=safeReadRaw(n,'visible')!==false;
    const effectiveVisible=effectiveParentVisible&&ownVisible;
    if(!effectiveVisible&&!includeHidden)return;
    const segment=String(n.name||n.type||n.id).replace(/\//g,'∕');
    const layerPath=parentPath?`${parentPath}/${segment}`:segment;
    if(n.type==='TEXT')textInventory.push({nodeId:n.id,layerPath,visible:effectiveVisible,content:safeRead(n,'characters'),typography:textSpecification(n)});
    const fills=safeReadRaw(n,'fills');
    if(Array.isArray(fills))fills.forEach((paint:any,index:number)=>{if(paint?.type==='IMAGE'&&typeof paint.imageHash==='string'&&paint.imageHash){const key=`image:${paint.imageHash}`;const existing=rasterAssets.get(key);if(existing){if(!existing.nodeIds.includes(n.id))existing.nodeIds.push(n.id);if(!existing.layerPaths.includes(layerPath))existing.layerPaths.push(layerPath);}else rasterAssets.set(key,{assetKey:key,kind:'raster',imageHash:paint.imageHash,nodeIds:[n.id],layerPaths:[layerPath],suggestedName:`${n.name||'image'}-${index+1}`,scaleMode:paint.scaleMode});}});
    if(isVectorAssetRoot(n,effectiveVisible,vectorMaxSize)){vectorAssets.push({assetKey:`node:${n.id}`,kind:'vector',nodeId:n.id,nodeIds:[n.id],layerPaths:[layerPath],suggestedName:n.name||`vector-${n.id.replace(':','-')}`,exportFormat:'SVG',width:safeRead(n,'width'),height:safeRead(n,'height')});return;}
    if('children'in n)for(const child of n.children as SceneNode[])visit(child,layerPath,effectiveVisible);
  };
  for(const node of nodes)visit(node,'',true);
  return {textInventory,assetInventory:[...rasterAssets.values(),...vectorAssets]};
}

function isVectorAssetRoot(n:any,effectiveVisible:boolean,maxSize:number):boolean{
  if(!effectiveVisible)return false;
  const vectorTypes=new Set(['VECTOR','BOOLEAN_OPERATION','STAR','POLYGON']);
  if(vectorTypes.has(n.type))return true;
  if(!['GROUP','FRAME','COMPONENT','INSTANCE'].includes(n.type)||!('children'in n))return false;
  if(typeof n.width!=='number'||typeof n.height!=='number'||n.width<=0||n.height<=0||n.width>maxSize||n.height>maxSize)return false;
  const profile=subtreeProfile(n);
  return profile.hasVector&&!profile.hasText;
}

function subtreeProfile(node:any):{hasVector:boolean;hasText:boolean}{
  const vectorTypes=new Set(['VECTOR','BOOLEAN_OPERATION','STAR','POLYGON']);
  let hasVector=vectorTypes.has(node.type);let hasText=node.type==='TEXT';
  if('children'in node)for(const child of node.children as any[]){if(child.visible===false)continue;const profile=subtreeProfile(child);hasVector=hasVector||profile.hasVector;hasText=hasText||profile.hasText;if(hasVector&&hasText)break;}
  return {hasVector,hasText};
}

function implementationRules():string[]{return ['Use only visible copy from textInventory; do not invent, rewrite, or add text.','Call export_selection_assets and use the written asset paths instead of substituting icon libraries, emoji, gradients, or placeholders.','Respect layer order, geometry, auto-layout, typography, colors, radii, strokes, and effects from nodes.','If an asset appears in assetInventory but cannot be exported, report it explicitly instead of silently replacing it.'];}

function detectImageMime(bytes:Uint8Array):string|undefined{if(bytes.length>=8&&bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47)return'image/png';if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return'image/jpeg';if(bytes.length>=6&&String.fromCharCode(...bytes.subarray(0,6)).startsWith('GIF8'))return'image/gif';if(bytes.length>=12&&String.fromCharCode(...bytes.subarray(0,4))==='RIFF'&&String.fromCharCode(...bytes.subarray(8,12))==='WEBP')return'image/webp';return undefined;}

function textSpecification(n:any):any{
  let segments:any;
  try{segments=n.getStyledTextSegments(['fontName','fontSize','fontWeight','lineHeight','letterSpacing','textCase','textDecoration','fills']).map((segment:any)=>({...jsonSafe(segment),fills:normalizePaints(segment.fills)}));}catch{}
  return compact({content:safeRead(n,'characters'),fontName:safeRead(n,'fontName'),fontSize:safeRead(n,'fontSize'),fontWeight:safeRead(n,'fontWeight'),lineHeight:safeRead(n,'lineHeight'),letterSpacing:safeRead(n,'letterSpacing'),textAlignHorizontal:safeRead(n,'textAlignHorizontal'),textAlignVertical:safeRead(n,'textAlignVertical'),textAutoResize:safeRead(n,'textAutoResize'),paragraphIndent:safeRead(n,'paragraphIndent'),paragraphSpacing:safeRead(n,'paragraphSpacing'),textCase:safeRead(n,'textCase'),textDecoration:safeRead(n,'textDecoration'),hyperlink:safeRead(n,'hyperlink'),segments});
}

function cssHints(n:any,appearance:any,layout:any):any{
  const solidFills=Array.isArray(appearance.fills)?appearance.fills.filter((paint:any)=>paint?.type==='SOLID'&&paint.css).map((paint:any)=>paint.css):[];
  const shadows=Array.isArray(appearance.effects)?appearance.effects.filter((effect:any)=>effect?.css).map((effect:any)=>effect.css):[];
  const padding=[layout.paddingTop,layout.paddingRight,layout.paddingBottom,layout.paddingLeft];
  const radius=appearance.cornerRadius!=='MIXED'&&appearance.cornerRadius!==undefined?px(appearance.cornerRadius):undefined;
  return compact({display:layout.mode&&layout.mode!=='NONE'?'flex':undefined,flexDirection:layout.mode==='HORIZONTAL'?'row':layout.mode==='VERTICAL'?'column':undefined,flexWrap:layout.wrap==='WRAP'?'wrap':undefined,gap:px(layout.itemSpacing),padding:padding.every(value=>typeof value==='number')?padding.map(px).join(' '):undefined,justifyContent:axisAlignment(layout.primaryAxisAlignItems),alignItems:axisAlignment(layout.counterAxisAlignItems),width:px(safeRead(n,'width')),height:px(safeRead(n,'height')),opacity:appearance.opacity,background:solidFills.length?solidFills.join(', '):undefined,borderRadius:radius,boxShadow:shadows.length?shadows.join(', '):undefined,overflow:layout.clipsContent?'hidden':undefined});
}

function normalizePaints(value:any):any{
  if(value===undefined)return undefined;if(value==='MIXED'||typeof value==='symbol')return 'MIXED';if(!Array.isArray(value))return jsonSafe(value);
  return value.map((paint:any)=>{const out:any=jsonSafe(paint);if(paint?.type==='SOLID'&&paint.color)out.css=cssColor(paint.color,paint.opacity);if(Array.isArray(paint?.gradientStops))out.gradientStops=paint.gradientStops.map((stop:any)=>({...jsonSafe(stop),css:cssColor(stop.color)}));if(paint?.type==='IMAGE')out.contentHint='Raster image fill';return out;});
}

function normalizeEffects(value:any):any{
  if(value===undefined)return undefined;if(value==='MIXED'||typeof value==='symbol')return 'MIXED';if(!Array.isArray(value))return jsonSafe(value);
  return value.map((effect:any)=>{const out:any=jsonSafe(effect);if((effect?.type==='DROP_SHADOW'||effect?.type==='INNER_SHADOW')&&effect.color){const inset=effect.type==='INNER_SHADOW'?'inset ':'';const x=effect.offset?.x??0;const y=effect.offset?.y??0;const blur=effect.radius??0;const spread=effect.spread??0;out.css=`${inset}${px(x)} ${px(y)} ${px(blur)} ${px(spread)} ${cssColor(effect.color)}`;}return out;});
}

function safeRead(target:any,key:string):any{try{return jsonSafe(target[key]);}catch{return undefined;}}
function safeReadRaw(target:any,key:string):any{try{return target[key];}catch{return undefined;}}
function safeNodeReference(node:any):any{return node&&typeof node==='object'?compact({id:safeRead(node,'id'),type:safeRead(node,'type'),name:safeRead(node,'name')}):undefined;}
function compact(value:Record<string,any>):any{const out:any={};for(const [key,next] of Object.entries(value))if(next!==undefined)out[key]=next;return out;}
function px(value:any):string|undefined{return typeof value==='number'&&Number.isFinite(value)?`${Math.round(value*100)/100}px`:undefined;}
function axisAlignment(value:any):string|undefined{return value==='MIN'?'flex-start':value==='MAX'?'flex-end':value==='CENTER'?'center':value==='SPACE_BETWEEN'?'space-between':value==='BASELINE'?'baseline':undefined;}
function cssColor(color:any,paintOpacity?:any):string|undefined{if(!color||typeof color.r!=='number'||typeof color.g!=='number'||typeof color.b!=='number')return undefined;const r=Math.round(color.r*255);const g=Math.round(color.g*255);const b=Math.round(color.b*255);const alpha=Math.max(0,Math.min(1,(typeof color.a==='number'?color.a:1)*(typeof paintOpacity==='number'?paintOpacity:1)));if(alpha<0.999)return `rgba(${r}, ${g}, ${b}, ${Math.round(alpha*1000)/1000})`;return `#${[r,g,b].map(value=>value.toString(16).padStart(2,'0')).join('').toUpperCase()}`;}
