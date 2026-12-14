function safeHref(raw){
  if(!/^(https?:|mailto:)/i.test(raw))return null;
  try{const url=new URL(raw);return url.protocol==='http:'||url.protocol==='https:'||url.protocol==='mailto:'?url.href:null;}catch{return null;}
}
function parseLink(text){
  if(text[0]!=='[')return null;
  const close=text.indexOf(']');
  if(close<1||text[close+1]!=='(')return null;
  let depth=0;
  for(let index=close+1;index<text.length;index++){
    const character=text[index];
    if(character==='\\'){index++;continue;}
    if(character==='(')depth++;
    else if(character===')'){
      depth--;
      if(depth===0)return {label:text.slice(1,close),url:text.slice(close+2,index).trim(),length:index+1};
    }
  }
  return null;
}
function appendInline(parent,text){
  let index=0;
  while(index<text.length){
    const rest=text.slice(index);
    if(rest[0]==='\\'&&rest.length>1&&/[`*_~\[<\\]/.test(rest[1])){
      parent.appendChild(document.createTextNode(rest[1]));index+=2;continue;
    }
    if(rest[0]==='`'){
      const end=rest.indexOf('`',1);
      if(end>0){const code=document.createElement('code');code.textContent=rest.slice(1,end);parent.appendChild(code);index+=end+1;continue;}
    }
    if(rest.startsWith('![')){
      const image=parseLink(rest.slice(1));
      if(image){
        const label=document.createElement('span');
        label.textContent=image.label?`[image: ${image.label}]`:'[image]';
        parent.appendChild(label);index+=image.length+1;continue;
      }
    }
    if(rest[0]==='['){
      const link=parseLink(rest);
      if(link){
        const href=safeHref(link.url);
        if(href){const anchor=document.createElement('a');anchor.href=href;anchor.target='_blank';anchor.rel='noreferrer noopener';appendInline(anchor,link.label);parent.appendChild(anchor);}
        else{appendInline(parent,link.label);const suffix=document.createElement('span');suffix.textContent=' ('+link.url+')';parent.appendChild(suffix);}
        index+=link.length;continue;
      }
    }
    const auto=rest.match(/^<(https?:\/\/[^>\s]+)>/);
    if(auto){const anchor=document.createElement('a');anchor.href=auto[1];anchor.target='_blank';anchor.rel='noreferrer noopener';anchor.textContent=auto[1];parent.appendChild(anchor);index+=auto[0].length;continue;}
    const boldItalic=rest.match(/^(\*\*\*|___)(.+?)\1/);
    if(boldItalic){const strong=document.createElement('strong');const em=document.createElement('em');appendInline(em,boldItalic[2]);strong.appendChild(em);parent.appendChild(strong);index+=boldItalic[0].length;continue;}
    const strong=rest.match(/^(\*\*|__)(.+?)\1/);
    if(strong){
      const before=index===0?'':text[index-1];
      const after=text[index+strong[0].length]??'';
      if(!(strong[1]==='__'&&/[A-Za-z0-9]/.test(before)&&/[A-Za-z0-9]/.test(after))){
        const el=document.createElement('strong');appendInline(el,strong[2]);parent.appendChild(el);index+=strong[0].length;continue;
      }
    }
    const strike=rest.match(/^~~(.+?)~~/);
    if(strike){const el=document.createElement('del');appendInline(el,strike[1]);parent.appendChild(el);index+=strike[0].length;continue;}
    const em=rest.match(/^(\*|_)([^\s*_](?:[^*_]*[^\s*_])?)\1/);
    if(em){
      const before=index===0?'':text[index-1];
      const after=index+em[0].length<text.length?text[index+em[0].length]:'';
      if(!(em[1]==='_'&&/[A-Za-z0-9]/.test(before)&&/[A-Za-z0-9]/.test(after))){
        const el=document.createElement('em');appendInline(el,em[2]);parent.appendChild(el);index+=em[0].length;continue;
      }
    }
    const next=rest.slice(1).search(/[`*_~\[<\\]/);
    const chunk=next<0?rest:rest.slice(0,next+1);
    parent.appendChild(document.createTextNode(chunk));index+=chunk.length;
  }
}
function fenceMatch(line){
  const match=line.match(/^\s*(`{3,}|~{3,})(.*)$/);
  if(!match)return null;
  if(match[1][0]==='`'&&match[2].includes('`'))return null;
  return {marker:match[1][0],min:match[1].length,info:match[2]};
}
function fenceClose(line,fence){
  const match=line.match(/^\s*(`{3,}|~{3,})\s*$/);
  return Boolean(match&&match[1][0]===fence.marker&&match[1].length>=fence.min);
}
function stripIndent(value,width){
  let used=0;
  let index=0;
  while(index<value.length&&used<width){
    if(value[index]===' '){used++;index++;}
    else if(value[index]==='\t'){used+=2;index++;}
    else break;
  }
  return value.slice(index);
}
function tableSeparator(line){
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line||'');
}
function tableCells(line){
  let value=line.trim();
  if(value.startsWith('|'))value=value.slice(1);
  if(value.endsWith('|'))value=value.slice(0,-1);
  return value.split('|').map(cell=>cell.trim());
}
function indentWidth(value){return value.replace(/\t/g,'  ').length;}
function tableStart(lines,index){return Boolean(lines[index]&&lines[index].includes('|')&&tableSeparator(lines[index+1]));}
function blockStart(line){
  return Boolean(fenceMatch(line))||/^#{1,6}\s+/.test(line)||/^\s*>/.test(line)||/^\s*([-+*]|\d+[.)])\s+/.test(line)||/^\s{0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line);
}
function renderList(lines,state,ordered,indent){
  const list=document.createElement(ordered?'ol':'ul');
  while(state.i<lines.length){
    const match=lines[state.i].match(/^(\s*)([-+*]|\d+[.)])\s+(.*)$/);
    if(!match)break;
    const itemIndent=indentWidth(match[1]);
    const itemOrdered=/\d/.test(match[2]);
    if(itemIndent<indent||(itemIndent===indent&&itemOrdered!==ordered)||itemIndent>indent)break;
    if(ordered&&!list.children.length){const start=parseInt(match[2],10);if(Number.isFinite(start)&&start!==1)list.start=Math.min(start,999999);}
    const item=document.createElement('li');
    appendInline(item,match[3]);
    state.i++;
    while(state.i<lines.length){
      while(state.i<lines.length){
        const raw=lines[state.i];
        if(!raw.trim()||/^\s*([-+*]|\d+[.)])\s+/.test(raw)||!/^\s{2,}/.test(raw))break;
        const trimmed=raw.trimStart();
        const fence=fenceMatch(trimmed);
        if(fence){
          const strip=indentWidth(raw.slice(0,raw.length-trimmed.length));
          const language=fence.info.trim().split(/\s+/)[0];
          const codeLines=[];
          state.i++;
          while(state.i<lines.length&&!fenceClose(lines[state.i],fence)){codeLines.push(stripIndent(lines[state.i],strip));state.i++;}
          if(state.i<lines.length)state.i++;
          const pre=document.createElement('pre');
          const code=document.createElement('code');
          if(language&&/^[A-Za-z0-9_+-]+$/.test(language))code.className='language-'+language;
          code.textContent=codeLines.join('\n');
          pre.appendChild(code);item.appendChild(pre);continue;
        }
        item.appendChild(document.createElement('br'));appendInline(item,raw.trim());state.i++;
      }
      const nested=lines[state.i]?.match(/^(\s*)([-+*]|\d+[.)])\s+(.*)$/);
      if(!nested||indentWidth(nested[1])<=itemIndent)break;
      item.appendChild(renderList(lines,state,/\d/.test(nested[2]),indentWidth(nested[1])));
    }
    list.appendChild(item);
  }
  return list;
}
function renderBlocks(root,lines,depth=0){
  let index=0;
  while(index<lines.length){
    const line=lines[index];
    if(!line.trim()){index++;continue;}
    const fence=fenceMatch(line);
    if(fence){
      const language=fence.info.trim().split(/\s+/)[0];
      const codeLines=[];
      index++;
      while(index<lines.length&&!fenceClose(lines[index],fence))codeLines.push(lines[index++]);
      if(index<lines.length)index++;
      const pre=document.createElement('pre');
      const code=document.createElement('code');
      if(language&&/^[A-Za-z0-9_+-]+$/.test(language))code.className='language-'+language;
      code.textContent=codeLines.join('\n');
      pre.appendChild(code);root.appendChild(pre);continue;
    }
    const heading=line.match(/^(#{1,6})\s+(.*)$/);
    if(heading){
      const element=document.createElement('h'+heading[1].length);
      appendInline(element,heading[2].replace(/\s+#+\s*$/,''));
      root.appendChild(element);index++;continue;
    }
    if(/^\s{0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line)){root.appendChild(document.createElement('hr'));index++;continue;}
    if(/^\s*>/.test(line)){
      const quoteLines=[];
      while(index<lines.length&&/^\s*>/.test(lines[index]))quoteLines.push(lines[index++].replace(/^\s*>\s?/,''));
      const quote=document.createElement('blockquote');
      if(depth>=12){const flat=document.createElement('p');flat.textContent=quoteLines.join('\n');quote.appendChild(flat);}
      else renderBlocks(quote,quoteLines,depth+1);
      root.appendChild(quote);continue;
    }
    if(tableStart(lines,index)){
      const headers=tableCells(line);
      const aligns=tableCells(lines[index+1]).map(cell=>{const left=cell.startsWith(':'),right=cell.endsWith(':');return left&&right?'center':right?'right':left?'left':'';});
      index+=2;
      const wrap=document.createElement('div');wrap.className='table-wrap';
      const table=document.createElement('table');
      const head=document.createElement('thead');const headRow=document.createElement('tr');
      headers.forEach((cell,column)=>{const th=document.createElement('th');if(aligns[column])th.style.textAlign=aligns[column];appendInline(th,cell);headRow.appendChild(th);});
      head.appendChild(headRow);table.appendChild(head);
      const body=document.createElement('tbody');
      while(index<lines.length&&lines[index].trim()&&lines[index].includes('|')){
        const cells=tableCells(lines[index]);
        const row=document.createElement('tr');
        headers.forEach((_,column)=>{const td=document.createElement('td');if(aligns[column])td.style.textAlign=aligns[column];appendInline(td,cells[column]??'');row.appendChild(td);});
        body.appendChild(row);index++;
      }
      if(body.children.length)table.appendChild(body);
      wrap.appendChild(table);root.appendChild(wrap);continue;
    }
    const listMatch=line.match(/^(\s*)([-+*]|\d+[.)])\s+(.*)$/);
    if(listMatch){
      const state={i:index};
      root.appendChild(renderList(lines,state,/\d/.test(listMatch[2]),indentWidth(listMatch[1])));
      index=state.i;continue;
    }
    const paragraphLines=[];
    const paragraphStart=index;
    while(index<lines.length){
      const current=lines[index];
      if(!current.trim()||blockStart(current)||(index>paragraphStart&&tableStart(lines,index)))break;
      paragraphLines.push(current);index++;
    }
    if(!paragraphLines.length){paragraphLines.push(line);index++;}
    const paragraph=document.createElement('p');
    paragraphLines.forEach((part,lineIndex)=>{if(lineIndex)paragraph.appendChild(document.createElement('br'));appendInline(paragraph,part.trim());});
    root.appendChild(paragraph);
  }
}
function renderMarkdown(text){
  const root=document.createElement('div');root.className='markdown';
  renderBlocks(root,text.replace(/\r\n?/g,'\n').split('\n'));
  return root;
}
function renderMarkdownInto(container,text){container.replaceChildren(renderMarkdown(text));}
