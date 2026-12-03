// ── Bibliotecas carregadas só quando usadas ───────────────────────
const LIBS={
  jspdf:{src:'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',ok:()=>!!window.jspdf},
  pptx:{src:'https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js',ok:()=>typeof PptxGenJS!=='undefined'}
};
const _libLoads={};
function loadLib(name){
  const lib=LIBS[name];
  if(lib.ok())return Promise.resolve();
  return _libLoads[name]||(_libLoads[name]=new Promise((res,rej)=>{
    const s=document.createElement('script');
    s.src=lib.src;s.async=true;
    s.onload=()=>res();
    s.onerror=()=>{delete _libLoads[name];s.remove();rej(new Error('Não foi possível carregar a biblioteca. Verifique a conexão.'));};
    document.head.appendChild(s);
  }));
}
// ── Backend: API PHP ──────────────────────────────────────────────
const API_BASE='api/';
let currentUser=null;      // {id,name,email} vindo do servidor
let libraryCache=[];       // última lista da biblioteca

async function api(path,data){
  const opt={method:data===undefined?'GET':'POST',credentials:'same-origin',headers:{'Accept':'application/json'}};
  if(data!==undefined){opt.headers['Content-Type']='application/json';opt.body=JSON.stringify(data);}
  let res;
  try{res=await fetch(API_BASE+path,opt);}
  catch(e){throw new Error('Sem conexão com o servidor.');}
  let json={};
  try{json=await res.json();}catch(e){}
  if(res.status===401&&currentUser&&!path.startsWith('auth.php')){
    currentUser=null;showToast('Sua sessão expirou. Entre novamente.');doLogout(true);
  }
  if(!res.ok)throw new Error(json.error||('Erro '+res.status));
  return json;
}

function getSession(){return currentUser;}

let _syncTimer=null;
function saveCustomModels(){
  clearTimeout(_syncTimer);
  _syncTimer=setTimeout(async()=>{
    // Personalizados + modelos prontos editados + marcadores dos prontos excluídos
    const list=MODELS.filter(m=>m.id.startsWith('custom_')||(m.builtin&&m.edited))
      .map(m=>({id:m.id,name:m.name,desc:m.desc,fields:m.fields}));
    hiddenBuiltins.forEach(id=>list.push({id,name:builtinModel(id).name,hidden:true,fields:[]}));
    try{await api('models.php?action=sync',{models:list});}
    catch(e){showToast('Não foi possível salvar os modelos: '+e.message);}
  },150);
}
async function loadCustomModels(){
  // Volta ao padrão (remove modelos e alterações de um usuário anterior)
  resetModels();
  try{
    const {models}=await api('models.php?action=list');
    models.forEach(m=>{
      const idx=MODELS.findIndex(x=>x.builtin&&x.id===m.id);
      if(idx>=0){
        if(m.hidden){MODELS.splice(idx,1);hiddenBuiltins.add(m.id);}
        else MODELS[idx]={...MODELS[idx],name:m.name,desc:m.desc,fields:m.fields,edited:true};
      }else if(!m.hidden){
        // Modelos prontos antigos (ex.: "breno" editado) viram modelos pessoais, para não se perderem
        const id=m.team||m.id.startsWith('custom_')?m.id:'custom_'+m.id;
        MODELS.push({...m,id,available:true,sample:null});
      }
    });
  }catch(e){}
  modelsLoaded=true;
  if(activeModel)activeModel=MODELS.find(m=>m.id===activeModel.id)||null;
  if(!activeModel&&MODELS.length===1)activeModel=MODELS[0];
}

// ── Modelos ───────────────────────────────────────────────────────
// Modelos prontos: o usuário pode editar ou excluir (fica salvo só para ele)
function builtinModel(id){
  const all={
    breno:{
      id:'breno', name:'Breno', available:true, builtin:true,
      desc:'Módulo, Origem, Esfera e Status',
      fields:[
        {key:'modulo',  label:'Módulo',  color:'#7C3AED'},
        {key:'origem',  label:'Origem',  color:'#2563EB'},
        {key:'esfera',  label:'Esfera',  color:'#059669'},
        {key:'status',  label:'Status',  color:'#06B6D4'},
      ],
      sample:sampleBreno,
    },
  };
  return all[id];
}
// O sistema começa sem modelos prontos: cada pessoa cria os seus (com a IA ou a partir de uma planilha)
const BUILTIN_IDS=[];
const hiddenBuiltins=new Set();
const MODELS=[];
let modelsLoaded=false; // true depois de carregar os modelos da conta (o pop-up do primeiro modelo espera isso)
function resetModels(){
  hiddenBuiltins.clear();
  MODELS.splice(0,MODELS.length,...BUILTIN_IDS.map(builtinModel));
}
resetModels();


let activeModel = null;
let wb = null, activeSheetIdx = 0;
let sheetData = [], cols = [];
let allRows = [], filters = []; // sheetData = allRows depois dos filtros {index,value}
let sidebarVisible = true;
let crFilter = 'all';
let editingModelId = null; // null = criando, 'id' = editando
const PAL = ['#7C3AED','#2563EB','#059669','#06B6D4','#DB2777','#D97706','#DC2626'];

function norm(s){return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').trim();}
function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function tally(arr){const c={};arr.forEach(v=>{const k=String(v).trim();c[k]=(c[k]||0)+1;});return c;}
function col26(n){let s='';n++;while(n>0){n--;s=String.fromCharCode(65+(n%26))+s;n=Math.floor(n/26);}return s;}
function inferType(v){
  if(!v.length)return'empty';
  const n=v.filter(x=>!isNaN(parseFloat(x))&&isFinite(x));
  if(n.length/v.length>.75)return'numeric';
  const u=new Set(v.map(x=>String(x).toLowerCase().trim()));
  if(u.size<=Math.min(30,v.length*.5))return'categorical';
  return'text';
}
function matchField(name){
  const n=norm(name);
  if(!activeModel)return null;
  return activeModel.fields.find(f=>n===f.key||n.startsWith(f.key)||n.endsWith(f.key)||n.includes(f.key))||null;
}

// Tema global
function toggleTheme(){
  const t=document.documentElement.getAttribute('data-theme');
  if(!t)document.documentElement.setAttribute('data-theme','dark');
  else if(t==='dark')document.documentElement.setAttribute('data-theme','light');
  else document.documentElement.removeAttribute('data-theme');
}
document.getElementById('theme-btn').addEventListener('click',toggleTheme);
document.getElementById('cr-theme-btn').addEventListener('click',toggleTheme);

// ── Seletor de modelos – cards ─────────────────────────────────────
function buildModelGrid(){
  const grid = document.getElementById('model-grid');
  grid.innerHTML = '';
  // Atualiza estado do drop zone (depende de activeModel)
  const dz=document.getElementById('drop-zone');
  const hint=document.getElementById('dz-model-hint');
  if(dz){
    if(!activeModel){dz.classList.add('dz-disabled');if(hint)hint.style.display='';}
    else{dz.classList.remove('dz-disabled');if(hint)hint.style.display='none';}
  }
  if(hint)hint.textContent=MODELS.length?'← Selecione um modelo acima primeiro':'Crie um modelo acima para enviar a planilha';
  // "Carregar exemplo" só faz sentido para modelos que têm dados de exemplo
  const sh=document.querySelector('#upload-screen .sample-hint');
  if(sh)sh.hidden=!(activeModel&&activeModel.sample);
  if(!MODELS.length){
    grid.innerHTML=`<div class="model-empty">
      <strong>Você ainda não tem modelos de análise</strong>
      <span>O modelo diz quais colunas da planilha viram quadros no painel. Crie o primeiro:</span>
      <div class="model-empty-btns">
        <button type="button" class="ab-btn primary" data-first-model="ai">Montar com a IA</button>
        <button type="button" class="ab-btn" data-first-model="sheet">A partir de uma planilha</button>
      </div>
    </div>`;
    return;
  }
  MODELS.forEach(m => {
    const card = document.createElement('div');
    card.className = 'model-card'+(activeModel&&m.id===activeModel.id?' active':'')+(m.available?'':' soon');
    const fieldDots = m.fields.map(f=>`<span class="mc-dot" style="background:${f.color}"></span>`).join('');
    const gradIdx = MODELS.indexOf(m) % PAL.length;
    card.innerHTML = `
      ${!m.available?'<span class="mc-soon">em breve</span>':''}
      ${m.team?`<span class="mc-team" title="Modelo da equipe ${esc(m.teamName||'')}">${esc(m.teamName||'Equipe')}</span>`:''}
      <div class="mc-check"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg></div>
      <div class="mc-icon" style="background:${m.available?'color-mix(in srgb,'+PAL[gradIdx]+' 12%,var(--pearl))':'var(--pearl)'}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${m.available?PAL[gradIdx]:'var(--muted)'}" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9h6M9 13h4"/></svg>
      </div>
      <div class="mc-name">${esc(m.name)}</div>
      <div class="mc-desc">${esc(m.desc||'')}</div>
      ${m.fields.length?`<div class="mc-fields">${fieldDots}</div>`:''}
    `;
    if(m.available){
      card.addEventListener('click',(e)=>{
        if(e.target.closest('.mc-edit-btn,.mc-del-btn,.mc-team-btn'))return;
        activeModel=m;buildModelGrid();updateDropZone();
      });
    }
    // Botões editar / excluir (personalizados, prontos e da equipe — estes só para editor/admin)
    if(m.id.startsWith('custom_')||m.builtin||(m.team&&m.canEdit)){
      const actions=document.createElement('div');
      actions.className='mc-actions';
      const canShare=m.id.startsWith('custom_')&&teamCanEdit();
      actions.innerHTML=`<button class="mc-edit-btn" title="Editar modelo">Editar</button><button class="mc-del-btn" title="Excluir modelo">Excluir</button>${canShare?'<button class="mc-edit-btn mc-team-btn" title="Copiar este modelo para uma equipe">Equipe</button>':''}`;
      actions.querySelector('.mc-edit-btn').addEventListener('click',e=>{e.stopPropagation();showCreateScreen(m);});
      if(canShare)actions.querySelector('.mc-team-btn').addEventListener('click',e=>{e.stopPropagation();shareModelWithTeam(m);});
      actions.querySelector('.mc-del-btn').addEventListener('click',async e=>{
        e.stopPropagation();
        const msg=m.builtin
          ?`Excluir o modelo pronto "${m.name}"?\n\nVocê pode restaurá-lo depois em Configurações.`
          :m.team?`Excluir o modelo "${m.name}" da equipe "${m.teamName||''}"? Ele some para todos os membros.`
          :`Excluir o modelo "${m.name}"?`;
        if(!confirm(msg))return;
        if(m.team){
          try{await api('models.php?action=team_delete',{id:m.id,team_id:m.team});}catch(er){showToast(er.message);return;}
          const i=MODELS.findIndex(x=>x.id===m.id&&x.team===m.team);if(i>=0)MODELS.splice(i,1);
          if(activeModel&&activeModel.id===m.id)activeModel=null;
          buildModelGrid();showToast(`Modelo "${m.name}" excluído da equipe.`);return;
        }
        const idx=MODELS.findIndex(x=>x.id===m.id);
        if(idx>=0)MODELS.splice(idx,1);
        if(m.builtin)hiddenBuiltins.add(m.id);
        if(activeModel&&activeModel.id===m.id)activeModel=null;
        saveCustomModels();
        buildModelGrid();
        showToast(`Modelo "${m.name}" excluído.`);
      });
      card.appendChild(actions);
    }
    grid.appendChild(card);
  });
}
buildModelGrid();

// ── Sidebar toggle ────────────────────────────────────────────────
document.getElementById('sb-toggle-btn').addEventListener('click',()=>{
  sidebarVisible = !sidebarVisible;
  document.getElementById('dash-body').classList.toggle('sb-hidden',!sidebarVisible);
  const btn = document.getElementById('sb-toggle-btn');
  btn.title = sidebarVisible ? 'Ocultar barra lateral' : 'Mostrar barra lateral';
  btn.querySelector('svg').style.opacity = sidebarVisible ? '1' : '.5';
});

// ── Drop zone ─────────────────────────────────────────────────────
const dz=document.getElementById('drop-zone'),fi=document.getElementById('file-input');
dz.addEventListener('dragover',e=>{e.preventDefault();dz.classList.add('over');});
dz.addEventListener('dragleave',()=>dz.classList.remove('over'));
dz.addEventListener('drop',e=>{e.preventDefault();dz.classList.remove('over');if(e.dataTransfer.files[0])handle(e.dataTransfer.files[0]);});
fi.addEventListener('change',e=>{if(e.target.files[0])handle(e.target.files[0]);});
document.getElementById('sample-btn').addEventListener('click',()=>{
  if(!activeModel){showToast('Selecione um modelo primeiro');return;}
  activeModel.sample&&activeModel.sample();
});
document.getElementById('new-btn').addEventListener('click',()=>{
  document.getElementById('dashboard-screen').style.display='none';
  document.getElementById('upload-screen').style.display='flex';
  fi.value='';wb=null;
});
// Menus suspensos do cabeçalho: abrem no clique, fecham com Esc, clique fora ou ao escolher; setas navegam
function setupMenu(btnId,menuId,onPick){
  const btn=document.getElementById(btnId),menu=document.getElementById(menuId);
  const items=()=>[...menu.querySelectorAll('[role="menuitem"]')];
  const close=(focusBtn)=>{if(menu.hidden)return;menu.hidden=true;btn.setAttribute('aria-expanded','false');if(focusBtn)btn.focus();};
  const open=()=>{
    document.querySelectorAll('.hmenu-list').forEach(m=>{if(m!==menu&&!m.hidden){m.hidden=true;}});
    if(onPick&&onPick.beforeOpen&&onPick.beforeOpen()===false)return;
    menu.hidden=false;btn.setAttribute('aria-expanded','true');items()[0]?.focus();
  };
  btn.addEventListener('click',e=>{e.stopPropagation();menu.hidden?open():close();});
  menu.addEventListener('click',e=>{const it=e.target.closest('[role="menuitem"]');if(!it)return;close();if(onPick&&onPick.pick)onPick.pick(it);});
  menu.addEventListener('keydown',e=>{
    const list=items(),i=list.indexOf(document.activeElement);
    if(e.key==='Escape'){e.preventDefault();close(true);}
    else if(e.key==='ArrowDown'){e.preventDefault();list[(i+1)%list.length].focus();}
    else if(e.key==='ArrowUp'){e.preventDefault();list[(i-1+list.length)%list.length].focus();}
    else if(e.key==='Tab')close();
  });
  document.addEventListener('click',e=>{if(!menu.contains(e.target)&&e.target!==btn)close();});
}
setupMenu('export-btn','export-menu',{
  beforeOpen(){
    if(!sheetData.length){showToast('Carregue uma planilha primeiro');return false;}
    const n=sheetData.length,all=allRows.length;
    document.getElementById('exp-menu-rows').textContent=n===all?`${n.toLocaleString('pt-BR')} linhas`:`${n.toLocaleString('pt-BR')} de ${all.toLocaleString('pt-BR')} linhas`;
  },
  pick(it){quickExport(it.dataset.exp);},
});
setupMenu('more-btn','more-menu');
// Exporta direto (o modal só mostra o andamento)
function quickExport(fmt){openExportModal();runExport(fmt);}
document.getElementById('present-btn').addEventListener('click',()=>startPresentation());
document.getElementById('save-lib-btn').addEventListener('click',async ev=>{
  if(!activeModel||!sheetData.length)return showToast('Carregue uma planilha primeiro');
  const data=presentationData();
  if(!data.fields.length)return showToast('Nenhum campo prioritário visível para salvar.');
  ev.currentTarget.disabled=true;
  if(await saveToLibrary(data))showToast(filters.length?'Visão filtrada salva na biblioteca':'Salvo na biblioteca');
  document.getElementById('save-lib-btn').disabled=false;
});

// ── Drop zone state ───────────────────────────────────────────────
function updateDropZone(){
  const dz=document.getElementById('drop-zone');
  const hint=document.getElementById('dz-model-hint');
  if(!activeModel){
    dz.classList.add('dz-disabled');
    if(hint)hint.style.display='';
  } else {
    dz.classList.remove('dz-disabled');
    if(hint)hint.style.display='none';
  }
}

// ── Handle file ───────────────────────────────────────────────────
function handle(file){
  if(!activeModel){showToast('Selecione um modelo de análise primeiro');return;}
  document.getElementById('file-lbl').textContent=file.name;
  document.getElementById('upload-screen').style.display='none';
  document.getElementById('dashboard-screen').style.display='flex';
  document.getElementById('dash-model-tag').textContent=activeModel.name;
  document.getElementById('dash-main').innerHTML='<div class="empty"><div class="spin"></div><span>Lendo planilha…</span></div>';
  const r=new FileReader();
  r.onload=e=>{
    try{
      // CSV como texto puro: senão o SheetJS lê 03/04/2024 como data americana (4 de março)
      const csv=file.name.toLowerCase().endsWith('.csv');
      wb=XLSX.read(e.target.result,{type:csv?'string':'array',cellNF:true,raw:csv});
      sheetSource=null;updateSourceUi();
      activeSheetIdx=0;buildSheetList();loadSheet(0);
    }catch(err){
      alert('Erro ao ler o arquivo.');
      document.getElementById('dashboard-screen').style.display='none';
      document.getElementById('upload-screen').style.display='flex';
    }
  };
  file.name.toLowerCase().endsWith('.csv')?r.readAsText(file):r.readAsArrayBuffer(file);
}

// ── Abas ──────────────────────────────────────────────────────────
function buildSheetList(){
  const el=document.getElementById('sheet-list');el.innerHTML='';
  document.getElementById('sheet-count').textContent=wb.SheetNames.length;
  wb.SheetNames.forEach((name,i)=>{
    const b=document.createElement('button');
    b.className='sh-btn'+(i===activeSheetIdx?' active':'');
    b.innerHTML=`<span class="dot" style="background:${PAL[i%PAL.length]}"></span>${esc(name)}`;
    b.addEventListener('click',()=>{activeSheetIdx=i;loadSheet(i);buildSheetList();});
    el.appendChild(b);
  });
  // Mais de uma aba (sem contar as já combinadas): oferece juntar todas
  if(wb.SheetNames.filter(n=>!n.startsWith('Combinado')).length>1){
    const m=document.createElement('button');
    m.className='sh-merge';m.type='button';
    m.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v6a4 4 0 0 0 4 4h0a4 4 0 0 1 4 4v4M16 3v6a4 4 0 0 1-4 4"/></svg>Juntar todas as abas';
    m.addEventListener('click',mergeAllSheets);
    el.appendChild(m);
  }
}

// ── Load sheet ────────────────────────────────────────────────────
function loadSheet(idx,opts={}){
  if(!opts.silent)lastSavedItemId=null;
  const parsed=parseSheet(wb.Sheets[wb.SheetNames[idx]]);
  if(!parsed){document.getElementById('dash-main').innerHTML='<div class="empty"><span>Aba sem dados.</span></div>';return;}
  const {headers}=parsed;
  allRows=parsed.rows;
  sheetData=allRows;filters=[];dateFilter=null;cmpMode='';fltCol=null;askState={q:'',busy:false,html:'',error:''};aiSummary=null;
  cols=headers.map((name,i)=>{
    const vals=sheetData.map(r=>r[i]).filter(v=>v!==''&&v!==null&&v!==undefined);
    const dated=vals.filter(v=>toIsoDate(v)).length;
    const type=vals.length&&dated/vals.length>=0.8?'date':inferType(vals);
    return{name,index:i,type,values:vals,pf:matchField(name)};
  });
  initPanels();resetAnalysisCfg();
  buildColList();render();
  // A Cápsula monta o painel quando a planilha abre (não nos filtros, que redesenham o painel)
  if(!opts.silent)dashMascotRun();
  if(!opts.silent)autoSaveInfographic();
}
// Painel: o mascote leva o bloco de indicadores e os quadros visíveis na tela até o lugar deles
function dashMascotRun(){
  if(dispCfg.mascot===false)return;
  setTimeout(()=>{
    const host=document.getElementById('dash-main');
    if(!host||document.getElementById('dashboard-screen').style.display!=='flex')return;
    const hr=host.getBoundingClientRect();
    const items=[];
    [['.kpi-block','kpi'],['.panel','card'],['.panel .colchart','bar'],['.panel .donut','donut'],['.ana-sec','card'],['.ana-sec .tl-wrap','bar'],['.obs','card']]
      .forEach(([sel,type])=>host.querySelectorAll(sel).forEach(node=>{
        const r=node.getBoundingClientRect();
        // Só o que está na tela agora: o resto aparece normalmente ao rolar
        if(!r.width||!r.height||r.top>innerHeight-40||r.bottom<0)return;
        items.push({node,box:{type,x:r.left-hr.left,y:r.top-hr.top,w:r.width,h:r.height}});
      }));
    const n=Math.min(items.filter(i=>['kpi','card'].includes(i.box.type)).length,8);
    mascotRun({host,w:host.clientWidth,h:Math.min(host.clientHeight,innerHeight),exit:true,items,pace:n>5?.5:n>3?.7:.9});
  },250);
}

// Lê uma aba: acha o cabeçalho (e uma possível linha de legenda) → {headers, rows} ou null
function parseSheet(ws){
  normalizeDateCells(ws);
  const raw=XLSX.utils.sheet_to_json(ws,{header:1,defval:''});
  if(!raw||raw.length<2)return null;
  // Proporção de células de texto (datas não contam como texto)
  function tRatio(row){const f=row.filter(c=>String(c).trim());if(!f.length)return 0;return f.filter(c=>(isNaN(parseFloat(c))||!isFinite(c))&&!toIsoDate(c)).length/f.length;}
  function fRatio(row){return row.filter(c=>String(c).trim()).length/Math.max(row.length,1);}
  let hIdx=0;
  for(let r=0;r<Math.min(raw.length,10);r++){if(fRatio(raw[r])>=0.4&&tRatio(raw[r])>=0.6){hIdx=r;break;}}
  let legIdx=-1;
  const ni=hIdx+1;
  if(ni<raw.length){
    const nr=raw[ni];
    const allText=tRatio(nr)>=0.8;
    const avgLen=nr.filter(c=>String(c).trim()).reduce((s,c)=>s+String(c).trim().length,0)/Math.max(nr.filter(c=>String(c).trim()).length,1);
    const afterNums=(ni+1)<raw.length&&raw[ni+1].some(c=>!isNaN(parseFloat(c))&&isFinite(c));
    if(allText&&(afterNums||avgLen>8))legIdx=ni;
  }
  const hRow=raw[hIdx];
  const used={};
  const headers=hRow.map((h,i)=>{
    let name=String(h||'').trim();
    const gen=!name||(name.length<=2&&/^[A-Za-z0-9]+$/.test(name));
    if(legIdx>=0){const leg=String(raw[legIdx][i]||'').trim();if(leg&&(gen||!name))name=leg;}
    if(!name)name=`Campo ${col26(i)}`;
    if(used[name]!==undefined){used[name]++;return `${name} (${used[name]})`;}
    used[name]=1;return name;
  });
  const ds=legIdx>=0?legIdx+1:hIdx+1;
  const rows=raw.slice(ds).filter(r=>r.some(c=>c!==''));
  return rows.length?{headers,rows}:null;
}

// ── Juntar abas / planilhas ───────────────────────────────────────
// As linhas são unidas pelo NOME da coluna; a coluna "Fonte" diz de onde veio cada linha.
const SOURCE_COL='Fonte';
function mergeSources(sources){
  const union=[];
  sources.forEach(s=>s.headers.forEach(h=>{if(!union.includes(h))union.push(h);}));
  const addSource=!union.includes(SOURCE_COL);
  const header=addSource?[...union,SOURCE_COL]:union;
  const rows=[];
  sources.forEach(s=>{
    const pos=union.map(h=>s.headers.indexOf(h));
    s.rows.forEach(r=>{
      const row=pos.map(p=>p<0?'':(r[p]??''));
      if(addSource)row.push(s.name);
      else{const fi=union.indexOf(SOURCE_COL);if(row[fi]==='')row[fi]=s.name;}
      rows.push(row);
    });
  });
  return[header,...rows];
}
function loadMerged(aoa,sheetName,msg){
  const state=captureState();
  const name=sheetName.slice(0,31);
  let n=name,i=2;while(wb.SheetNames.includes(n))n=`${name.slice(0,27)} (${i++})`;
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(aoa),n);
  sheetSource=null;updateSourceUi();
  activeSheetIdx=wb.SheetNames.length-1;buildSheetList();loadSheet(activeSheetIdx,{silent:true});
  restoreState(state);
  const fc=cols.find(c=>c.name===SOURCE_COL);
  if(fc&&canBePanel(fc)&&!panelCfg.some(p=>p.index===fc.index&&!p.hidden)){addPanel(fc.index);buildColList();render();}
  showToast(msg);
}
function mergeAllSheets(){
  const sources=wb.SheetNames.filter(n=>!n.startsWith('Combinado')).map(n=>{const p=parseSheet(wb.Sheets[n]);return p&&{name:n,...p};}).filter(Boolean);
  if(sources.length<2)return showToast('É preciso pelo menos duas abas com dados.');
  const aoa=mergeSources(sources);
  loadMerged(aoa,'Combinado',`${sources.length} abas juntas: ${(aoa.length-1).toLocaleString('pt-BR')} registros.`);
}
// Junta outra planilha (arquivo) com a aba aberta
function mergeFile(file){
  const r=new FileReader();
  r.onload=e=>{
    try{
      const csv=file.name.toLowerCase().endsWith('.csv');
      const other=XLSX.read(e.target.result,{type:csv?'string':'array',cellNF:true,raw:csv});
      const theirs=other.SheetNames.map(n=>parseSheet(other.Sheets[n])).find(Boolean);
      if(!theirs)return showToast('A planilha escolhida não tem dados.');
      const curName=wb.SheetNames[activeSheetIdx];
      const mine=parseSheet(wb.Sheets[curName]);
      const label=document.getElementById('file-lbl').textContent;
      const common=theirs.headers.filter(h=>mine.headers.includes(h)).length;
      if(!common)return showToast('As planilhas não têm nenhuma coluna com o mesmo nome.');
      const aoa=mergeSources([{name:curName.startsWith('Combinado')?curName:label,...mine},{name:file.name.replace(/\.[^.]+$/,''),...theirs}]);
      if(!curName.startsWith('Combinado'))document.getElementById('file-lbl').textContent=`${label} + ${file.name}`;
      loadMerged(aoa,'Combinado',`Planilha "${file.name}" junta: ${(aoa.length-1).toLocaleString('pt-BR')} registros (${common} colunas em comum).`);
    }catch(err){showToast('Não foi possível ler a planilha escolhida.');}
  };
  file.name.toLowerCase().endsWith('.csv')?r.readAsText(file):r.readAsArrayBuffer(file);
}
(function(){
  const inp=document.createElement('input');
  inp.type='file';inp.accept='.xlsx,.xls,.csv';inp.hidden=true;document.body.appendChild(inp);
  inp.addEventListener('change',()=>{if(inp.files[0])mergeFile(inp.files[0]);inp.value='';});
  document.getElementById('add-sheet-btn').addEventListener('click',()=>{if(!wb)return showToast('Carregue uma planilha primeiro');inp.click();});
})();

// ── Datas ─────────────────────────────────────────────────────────
// Células de data do Excel chegam como número (ex.: 45366). Troca por texto dd/mm/aaaa.
function normalizeDateCells(ws){
  Object.keys(ws).forEach(addr=>{
    if(addr[0]==='!')return;
    const c=ws[addr];
    if(c.t!=='n'||!c.z||!XLSX.SSF.is_date(c.z))return;
    // Arredonda ao minuto: o SheetJS grava datas do navegador alguns segundos antes da meia-noite
    const d=XLSX.SSF.parse_date_code(Math.round(c.v*1440)/1440);
    if(!d||!d.y)return;
    c.t='s';c.v=`${String(d.d).padStart(2,'0')}/${String(d.m).padStart(2,'0')}/${d.y}`;delete c.w;
  });
}
// Texto de data no padrão brasileiro → 'aaaa-mm-dd'; senão null. Aceita (com ou sem hora):
//   dd/mm/aaaa · dd-mm-aa · dd.mm.aaaa · 15 de março de 2024 · 15/mar/2024 · 15-mar-24
//   mm/aaaa (competência → dia 1º) · aaaa-mm-dd (ISO)
// Dia sempre antes do mês: 03/04/2024 = 3 de abril. Formato americano (mês/dia) não é aceito.
const MESES=['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
function toIsoDate(v){
  const s=String(v).trim();
  let y,m,d,r;
  const year=t=>t.length===2?+t+(+t<70?2000:1900):+t;
  if((r=s.match(/^(\d{4})[\-\/](\d{1,2})[\-\/](\d{1,2})(?:[ T].*)?$/)))[y,m,d]=[+r[1],+r[2],+r[3]];
  else if((r=s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})(?:[ T,].*)?$/)))[d,m,y]=[+r[1],+r[2],year(r[3])];
  else if((r=s.match(/^(\d{1,2})(?:\s+de\s+|[\s\/\-]+)([a-zçA-ZÇ]{3,9})\.?(?:\s+de\s+|[\s\/\-]+)(\d{2}|\d{4})(?:[ T,].*)?$/))){
    const mi=MESES.indexOf(norm(r[2]).slice(0,3));
    if(mi<0)return null;
    [d,m,y]=[+r[1],mi+1,year(r[3])];
  }
  else if((r=s.match(/^(\d{1,2})\/(\d{4})$/)))[d,m,y]=[1,+r[1],+r[2]];
  else return null;
  const dt=new Date(Date.UTC(y,m-1,d));
  if(dt.getUTCFullYear()!==y||dt.getUTCMonth()!==m-1||dt.getUTCDate()!==d)return null;
  return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}
function isoToBr(iso){const [y,m,d]=iso.split('-');return `${d}/${m}/${y}`;}

let dateFilter=null; // {index, from:'aaaa-mm-dd'|'', to:'aaaa-mm-dd'|''}
// Comparar o período escolhido com outro: '' (não), 'prev' (período anterior, mesma duração) ou 'year' (um ano antes)
let cmpMode='';
const CMP_LABELS={'':'Nada','prev':'Período anterior','year':'Mesmo período do ano passado'};
let fltCol=null;      // coluna escolhida no "Filtrar" (esperando o valor)
let askState={q:'',busy:false,html:'',error:''}; // Pergunte aos dados
let aiSummary=null;   // {key, text, busy, error, ai} resumo do painel
function dateCols(){return cols.filter(c=>c.type==='date');}
function dateFilterText(){
  if(!dateFilter)return'';
  const {from,to}=dateFilter;
  return from&&to?`${isoToBr(from)} a ${isoToBr(to)}`:from?`a partir de ${isoToBr(from)}`:`até ${isoToBr(to)}`;
}
function renderDateBar(){
  const dcs=dateCols();
  if(!dcs.length)return'';
  const idx=dateFilter?dateFilter.index:dcs[0].index;
  const isos=allRows.map(r=>toIsoDate(r[idx]??'')).filter(Boolean).sort();
  const min=isos[0]||'',max=isos[isos.length-1]||'';
  const sel=dcs.length>1
    ?`<select class="date-input" id="date-col" aria-label="Coluna de data">${dcs.map(c=>`<option value="${c.index}"${c.index===idx?' selected':''}>${esc(c.name)}</option>`).join('')}</select>`
    :`<span class="date-col-name">${esc(dcs[0].name)}</span>`;
  return `<div class="date-bar${dateFilter?' on':''}">
    <span class="filter-lbl">Período</span>${sel}
    <label class="date-field">De <input type="date" class="date-input" id="date-from" min="${min}" max="${max}" value="${dateFilter?dateFilter.from:''}"></label>
    <label class="date-field">Até <input type="date" class="date-input" id="date-to" min="${min}" max="${max}" value="${dateFilter?dateFilter.to:''}"></label>
    ${dateFilter&&dateFilter.from&&dateFilter.to?`<label class="date-field">Comparar com <select class="date-input" id="date-cmp">${Object.entries(CMP_LABELS).map(([v,l])=>`<option value="${v}"${cmpMode===v?' selected':''}>${l}</option>`).join('')}</select></label>`:''}
    ${dateFilter?'<button class="filter-clear" id="date-clear">Limpar período</button>':''}
    ${min?`<span class="date-hint">Dados de ${isoToBr(min)} a ${isoToBr(max)}</span>`:''}
  </div>`;
}
document.getElementById('dash-main').addEventListener('change',e=>{
  if(!['date-col','date-from','date-to'].includes(e.target.id))return;
  const index=Number(document.getElementById('date-col')?.value??dateCols()[0].index);
  let from=document.getElementById('date-from').value,to=document.getElementById('date-to').value;
  if(e.target.id==='date-col'){from=dateFilter?dateFilter.from:'';to=dateFilter?dateFilter.to:'';}
  if(from&&to&&from>to)[from,to]=[to,from];
  dateFilter=from||to?{index,from,to}:null;
  if(!dateFilter&&e.target.id==='date-col'){render();return;}
  applyFilters();
});

// ── Filtros (clicar numa barra do painel) ─────────────────────────
function applyFilters(){
  sheetData=allRows.filter(r=>filters.every(f=>String(r[f.index]??'').trim()===f.value)&&inDateRange(r));
  cols.forEach(c=>{c.values=sheetData.map(r=>r[c.index]).filter(v=>v!==''&&v!==null&&v!==undefined);});
  render();
}
function inDateRange(r){
  if(!dateFilter)return true;
  const iso=toIsoDate(r[dateFilter.index]??'');
  return !!iso&&(!dateFilter.from||iso>=dateFilter.from)&&(!dateFilter.to||iso<=dateFilter.to);
}
function toggleFilter(index,value){
  const i=filters.findIndex(f=>f.index===index);
  if(i>=0&&filters[i].value===value)filters.splice(i,1);
  else if(i>=0)filters[i].value=value;
  else filters.push({index,value});
  applyFilters();
}
document.getElementById('dash-main').addEventListener('click',e=>{
  const chip=e.target.closest('[data-unfilter]');
  if(chip){
    const idx=Number(chip.dataset.unfilter);
    filters=idx<0?[]:filters.filter(f=>f.index!==idx);
    if(idx<0)dateFilter=null;
    applyFilters();return;
  }
  if(e.target.id==='date-clear'){dateFilter=null;applyFilters();return;}
  const dl=e.target.closest('[data-dl]');
  if(dl){if(sheetData.length)quickExport(dl.dataset.dl);else showToast('Nenhuma linha com os filtros atuais.');return;}
  const view=e.target.closest('[data-view]');
  if(view){viewMode=view.dataset.view;try{localStorage.setItem('acredite.view',viewMode);}catch(er){}render();return;}
  const look=e.target.closest('[data-look-open]');
  if(look){openLook(look.dataset.lookOpen);return;}
  const edit=e.target.closest('[data-edit-panel]');
  if(edit){editPanel(Number(edit.dataset.editPanel));return;}
  const act=e.target.closest('[data-panels]');
  if(act){
    if(act.dataset.panels==='reset'){initPanels();buildColList();render();showToast('Quadros do modelo restaurados.');}
    else savePanelsToModel();
    return;
  }
  const cell=e.target.closest('[data-cross]');
  if(cell){crossCellFilter(cell);return;}
  const row=e.target.closest('[data-col][data-key]');
  if(row)toggleFilter(Number(row.dataset.col),row.dataset.key);
});
document.getElementById('dash-main').addEventListener('change',e=>{
  if(e.target.id!=='panel-add'||!e.target.value)return;
  addPanel(Number(e.target.value));buildColList();render();
});

// Guarda os quadros atuais (título, cor e ordem) como campos do modelo
function savePanelsToModel(){
  const vis=panelCfg.filter(p=>!p.hidden);
  if(!vis.length)return showToast('Nenhum quadro visível para salvar.');
  if(activeModel.team&&!activeModel.canEdit)return showToast('Leitores não podem alterar modelos da equipe.');
  const msg=activeModel.team
    ?`Salvar estes ${vis.length} quadros no modelo da equipe "${activeModel.name}"? A mudança vale para todos os membros.`
    :activeModel.builtin
    ?`Salvar estes ${vis.length} quadros no modelo pronto "${activeModel.name}"?\n\nVocê pode restaurar o original em Configurações.`
    :`Salvar estes ${vis.length} quadros no modelo "${activeModel.name}"?`;
  if(!confirm(msg))return;
  const fields=vis.map(p=>({key:p.key||norm(cols.find(c=>c.index===p.index).name),label:p.title,color:p.color,...(p.goal?{goal:p.goal}:{})}));
  const idx=MODELS.findIndex(m=>m.id===activeModel.id);
  const updated={...activeModel,fields,desc:fields.map(f=>f.label).join(', '),edited:true};
  if(idx>=0)MODELS[idx]=updated;
  activeModel=updated;
  if(updated.team)teamSaveModel(updated);else saveCustomModels();
  vis.forEach((p,i)=>{p.key=fields[i].key;});
  cols.forEach(c=>{c.pf=matchField(c.name);});
  buildColList();render();
  showToast(`Modelo "${activeModel.name}" atualizado.`);
}

// Editar um quadro: título, cor, ordem, quantidade, posição, ocultar
function editPanel(index){
  const p=panelCfg.find(x=>x.index===index);if(!p)return;
  const vis=panelCfg.filter(x=>!x.hidden),pos=vis.indexOf(p);
  const col=cols.find(c=>c.index===index);
  // Categorias da planilha inteira (não só as que sobraram nos filtros)
  const goalCats=Object.entries(tally(allRows.map(r=>r[index]??'').filter(v=>String(v).trim()))).sort((a,b)=>b[1]-a[1]).map(([k])=>k);
  if(p.goal&&!goalCats.includes(p.goal.cat))goalCats.unshift(p.goal.cat);
  libModal(`
    <div class="exp-title">Editar quadro</div>
    <div class="exp-sub">Coluna da planilha: ${esc(col?col.name:'')}</div>
    <label class="lib-field-lbl" for="pe-title">Título</label>
    <input class="lib-field" id="pe-title" maxlength="60" value="${esc(p.title)}">
    <div class="lib-field-lbl">Cor</div>
    <div class="pe-swatches">${SWATCH_COLORS.map(c=>`<button type="button" class="pe-sw${c.toUpperCase()===p.color.toUpperCase()?' on':''}" data-color="${c}" style="background:${c}" aria-label="Cor ${c}"></button>`).join('')}</div>
    <label class="lib-field-lbl" for="pe-chart">Gráfico</label>
    <select class="lib-field" id="pe-chart">${[['','Padrão do painel ('+VIEW_LABELS[viewMode]+')'],...Object.entries(CHART_LABELS)].map(([v,l])=>`<option value="${v}"${(dispCfg.charts[panelChartKey(p)]||'')===v?' selected':''}>${l}</option>`).join('')}</select>
    <div class="pe-grid">
      <div><label class="lib-field-lbl" for="pe-sort">Ordenar por</label>
        <select class="lib-field" id="pe-sort"><option value="count"${p.sort==='count'?' selected':''}>Mais frequentes</option><option value="az"${p.sort==='az'?' selected':''}>Ordem alfabética</option></select></div>
      <div><label class="lib-field-lbl" for="pe-limit">Mostrar</label>
        <select class="lib-field" id="pe-limit">${[[5,'5 principais'],[10,'10 principais'],[20,'20 principais'],[0,'Todas']].map(([v,l])=>`<option value="${v}"${p.limit===v?' selected':''}>${l}</option>`).join('')}</select></div>
    </div>
    <div class="lib-field-lbl">Meta (opcional)</div>
    <div class="pe-goal">
      <select class="lib-field" id="pe-goal-cat" aria-label="Categoria da meta"><option value="">Sem meta</option>${goalCats.map(k=>`<option value="${esc(k)}"${p.goal&&p.goal.cat===k?' selected':''}>${esc(k)}</option>`).join('')}</select>
      <select class="lib-field" id="pe-goal-op" aria-label="Tipo da meta"><option value="min"${!p.goal||p.goal.op!=='max'?' selected':''}>no mínimo</option><option value="max"${p.goal&&p.goal.op==='max'?' selected':''}>no máximo</option></select>
      <span class="pe-goal-val"><input class="lib-field" id="pe-goal-val" type="number" min="0" max="100" step="0.1" value="${p.goal?p.goal.val:50}" aria-label="Percentual da meta">%</span>
    </div>
    <div class="pe-hint">Ex.: “Aprovado no mínimo 60%” ou “Pendente no máximo 15%”. O quadro fica verde, amarelo (a até 5 p.p.) ou vermelho.</div>
    <div class="lib-field-lbl">Posição</div>
    <div class="pe-move">
      <button type="button" class="exp-cancel" id="pe-left" ${pos<=0?'disabled':''}>← Antes</button>
      <span>${pos+1} de ${vis.length}</span>
      <button type="button" class="exp-cancel" id="pe-right" ${pos>=vis.length-1?'disabled':''}>Depois →</button>
    </div>
    <div class="lib-modal-actions">
      <button class="exp-cancel lib-danger-btn" id="pe-hide">Ocultar quadro</button>
      <button class="exp-cancel" onclick="libModalClose()">Cancelar</button>
      <button class="lib-primary" id="pe-save">Aplicar</button>
    </div>`);
  let color=p.color;
  const box=document.getElementById('lib-modal-box');
  box.querySelectorAll('.pe-sw').forEach(b=>b.addEventListener('click',()=>{
    color=b.dataset.color;box.querySelectorAll('.pe-sw').forEach(x=>x.classList.toggle('on',x===b));
  }));
  const apply=()=>{
    p.title=document.getElementById('pe-title').value.trim()||(col?col.name:p.title);
    p.color=color;
    p.sort=document.getElementById('pe-sort').value;
    p.limit=Number(document.getElementById('pe-limit').value);
    const gc=document.getElementById('pe-goal-cat').value;
    const gv=Math.min(100,Math.max(0,parseFloat(String(document.getElementById('pe-goal-val').value).replace(',','.'))||0));
    p.goal=gc?{cat:gc,op:document.getElementById('pe-goal-op').value==='max'?'max':'min',val:Math.round(gv*10)/10}:null;
    const ch=document.getElementById('pe-chart').value;
    if(ch)dispCfg.charts[panelChartKey(p)]=ch;else delete dispCfg.charts[panelChartKey(p)];
    saveLook();
  };
  const move=dir=>{
    apply();
    const other=vis[pos+dir];
    const a=panelCfg.indexOf(p),b=panelCfg.indexOf(other);
    [panelCfg[a],panelCfg[b]]=[panelCfg[b],panelCfg[a]];
    render();editPanel(index);
  };
  document.getElementById('pe-left').addEventListener('click',()=>move(-1));
  document.getElementById('pe-right').addEventListener('click',()=>move(1));
  document.getElementById('pe-hide').addEventListener('click',()=>{p.hidden=true;libModalClose();buildColList();render();});
  document.getElementById('pe-save').addEventListener('click',()=>{apply();libModalClose();buildColList();render();});
}

// Salva a apresentação na biblioteca automaticamente (uma vez por planilha/aba carregada)
function autoSaveInfographic(){
  if(!activeModel||!sheetData.length||!currentUser)return;
  const data=presentationData();
  if(!data.fields.length)return;
  saveToLibrary(data).then(ok=>{if(ok)showToast('Apresentação salva na biblioteca');});
}

// ── Quadros (painéis) ─────────────────────────────────────────────
// Cada quadro mostra uma coluna da planilha. Começa com os campos do modelo e pode ser
// editado durante a análise (título, cor, ordem, quantidade, ocultar, adicionar outros).
// ── Personalização do painel e da apresentação (guardada por modelo, neste navegador) ──
const SECTION_NAMES={kpi:'Indicadores',ask:'Pergunte aos dados',panels:'Quadros',time:'Evolução no tempo',cross:'Cruzamento',obs:'Análise automática'};
const DISP_DEFAULT={sections:['kpi','ask','panels','time','cross','obs'],hidden:[],cols:'auto',density:'normal',values:'both',charts:{},mascot:true,anim:true};
const PRES_DEFAULT={title:'',subtitle:'',slides:{cover:true,fields:true,time:true,cross:true,obs:true},hiddenFields:[],
  chart:'cards',perSlide:8,values:'both',theme:'',accent:'',logo:true,mascot:true,mascotStyle:'carry',auto:0};
let dispCfg=structuredClone(DISP_DEFAULT),presCfg=structuredClone(PRES_DEFAULT),lookModelId=null;
function lookKey(id){return 'acredite.look:'+(id||'');}
function mergeLook(saved){
  const d={...structuredClone(DISP_DEFAULT),...(saved.disp||{})};
  // Seções novas (de versões futuras) entram no fim; nomes desconhecidos saem
  d.sections=[...d.sections.filter(s=>SECTION_NAMES[s]),...DISP_DEFAULT.sections.filter(s=>!d.sections.includes(s))];
  d.charts={...(d.charts||{})};
  const p={...structuredClone(PRES_DEFAULT),...(saved.pres||{})};
  p.slides={...PRES_DEFAULT.slides,...((saved.pres||{}).slides||{})};
  return{disp:d,pres:p};
}
// Carrega a personalização do modelo ativo (só troca quando o modelo muda)
function ensureLook(){
  const id=activeModel?activeModel.id:'';
  if(lookModelId===id)return;
  lookModelId=id;
  let saved={};
  try{saved=JSON.parse(localStorage.getItem(lookKey(id))||'{}');}catch(e){}
  ({disp:dispCfg,pres:presCfg}=mergeLook(saved));
}
function saveLook(){
  try{localStorage.setItem(lookKey(lookModelId),JSON.stringify({disp:dispCfg,pres:presCfg}));}catch(e){}
}
// Tipo de gráfico de um quadro: o escolhido para ele ou o padrão do painel (Barras/Cards/Tabela)
function panelChartKey(p){return p.key||('col:'+p.title);}
function panelChart(p){return dispCfg.charts[panelChartKey(p)]||viewMode;}

let panelCfg=[]; // [{index, title, color, key, sort:'count'|'az', limit, hidden}]
const MAX_PANEL_CATS=50; // colunas com mais valores diferentes que isso não viram quadro
let viewMode='bars';
try{viewMode=localStorage.getItem('acredite.view')||'bars';}catch(e){}

function canBePanel(col){
  if(col.type==='date')return false;
  const n=new Set(allRows.map(r=>String(r[col.index]??'').trim()).filter(Boolean)).size;
  return n>0&&n<=MAX_PANEL_CATS;
}
function nextColor(){
  const used=new Set(panelCfg.map(p=>p.color.toUpperCase()));
  return SWATCH_COLORS.find(c=>!used.has(c.toUpperCase()))||SWATCH_COLORS[panelCfg.length%SWATCH_COLORS.length];
}
function initPanels(){
  panelCfg=[];
  activeModel.fields.forEach(f=>{
    const col=cols.find(c=>c.pf&&c.pf.key===f.key&&!panelCfg.some(p=>p.index===c.index));
    if(col)panelCfg.push({index:col.index,title:f.label||col.name,color:f.color,key:f.key,sort:'count',limit:10,hidden:false,goal:f.goal||null});
  });
}
// Meta de um quadro: {cat, op:'min'|'max', val} → situação com o percentual atual
function goalStatus(goal,counts,total){
  if(!goal)return null;
  const c=counts.find(([k])=>k===goal.cat);
  const pct=total?(c?c[1]:0)/total*100:0;
  const met=goal.op==='max'?pct<=goal.val:pct>=goal.val;
  const state=met?'ok':Math.abs(pct-goal.val)<=5?'warn':'bad';
  const sign=goal.op==='max'?'≤':'≥';
  return{pct,state,met,label:`${goal.cat} ${sign} ${goal.val}%`,
    text:`Meta: ${goal.cat} ${sign} ${goal.val}% · atual ${pct.toFixed(1)}%`,
    word:met?'atingida':state==='warn'?'quase lá':'não atingida'};
}
function addPanel(index){
  const col=cols.find(c=>c.index===index);
  if(!col)return;
  const ex=panelCfg.find(p=>p.index===index);
  if(ex)ex.hidden=false;
  else panelCfg.push({index,title:col.name,color:col.pf?col.pf.color:nextColor(),key:col.pf?col.pf.key:'',sort:'count',limit:10,hidden:false,goal:null});
}
// Quadros visíveis com as contagens já filtradas (maior → menor)
function panelList(){
  return panelCfg.filter(p=>!p.hidden).map(p=>{
    const col=cols.find(c=>c.index===p.index);
    const counts=Object.entries(tally(col?col.values:[])).sort((a,b)=>b[1]-a[1]);
    return{...p,counts};
  });
}
// Linhas exibidas de um quadro: ordem escolhida + limite + "Outros" somando o resto
function displayRows(p){
  let rows=p.counts.slice();
  if(p.sort==='az')rows.sort((a,b)=>a[0].localeCompare(b[0],'pt-BR',{numeric:true}));
  if(!p.limit||rows.length<=p.limit)return rows.map(([k,v])=>({k,v}));
  const shown=p.sort==='az'?rows.filter(r=>p.counts.slice(0,p.limit).includes(r)):rows.slice(0,p.limit);
  const rest=p.counts.filter(r=>!shown.includes(r));
  return[...shown.map(([k,v])=>({k,v})),{k:`Outros (${rest.length})`,v:rest.reduce((s,[,v])=>s+v,0),other:true}];
}

// ── Sidebar campos ─────────────────────────────────────────────────
function buildColList(){
  const el=document.getElementById('col-list');el.innerHTML='';
  document.getElementById('col-count').textContent=cols.length;
  const pfCols=cols.filter(c=>c.pf);
  const otherCols=cols.filter(c=>!c.pf);

  function makeRow(col){
    const lbl=document.createElement('label');
    const ok=canBePanel(col);
    const p=panelCfg.find(x=>x.index===col.index);
    const on=!!p&&!p.hidden;
    lbl.className='col-row'+(col.pf?' pf':'')+(ok?'':' off');
    lbl.title=ok?(on?'Ocultar quadro':'Mostrar como quadro'):col.type==='date'?'Use o filtro de período para datas':'Muitos valores diferentes para virar quadro';
    const color=p?p.color:col.pf?col.pf.color:'';
    const dot=color?`<span style="width:6px;height:6px;border-radius:50%;background:${color};flex-shrink:0"></span>`:'';
    const tagClass=col.pf?'pf-tag':'';
    lbl.innerHTML=`<input type="checkbox" ${on?'checked':''} ${ok?'':'disabled'}>${dot}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0">${esc(col.name)}</span><span class="col-tag ${tagClass}">${col.type==='numeric'?'#':col.type==='categorical'?'cat':col.type==='date'?'data':'txt'}</span>`;
    lbl.querySelector('input').addEventListener('change',e=>{
      if(e.target.checked)addPanel(col.index);
      else{const q=panelCfg.find(x=>x.index===col.index);if(q)q.hidden=true;}
      buildColList();render();
    });
    return lbl;
  }

  if(pfCols.length){
    const g=document.createElement('div');
    g.innerHTML='<div class="col-group-label">Prioritários</div>';
    pfCols.forEach(c=>g.appendChild(makeRow(c)));
    el.appendChild(g);
  }
  if(otherCols.length){
    const g=document.createElement('div');
    if(pfCols.length)g.innerHTML='<div class="col-group-label">Outros campos</div>';
    otherCols.forEach(c=>g.appendChild(makeRow(c)));
    el.appendChild(g);
  }
}

// ── Análises extras: evolução no tempo e cruzamento ───────────────
// Seções recolhidas (fechadas) não vão para a apresentação, biblioteca nem exportações.
const MES_ABR=['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
const GRAN_NAME={month:'mês',quarter:'trimestre',year:'ano'};
const SERIES_COLORS=['#7C3AED','#0891B2','#D97706','#DB2777','#16A34A'];
const TL_MAX_PERIODS=120;
let timeCfg={index:null,gran:'auto',by:null,open:true};
let crossCfg={a:null,b:null,mode:'row',open:true};
function resetAnalysisCfg(){
  const dc=dateCols(),vis=panelCfg.filter(p=>!p.hidden);
  timeCfg={index:dc.length?dc[0].index:null,gran:'auto',by:null,open:timeCfg.open};
  crossCfg={a:vis[0]?vis[0].index:null,b:vis[1]?vis[1].index:null,mode:crossCfg.mode,open:crossCfg.open};
}
// Topo do eixo para 4 divisões com valores inteiros e redondos (ex.: 0·15·30·45·60; nunca 12,5)
function niceMax(v){
  if(v<=4)return 4;
  const raw=v/4,p=10**Math.floor(Math.log10(raw));
  const cands=p>=10?[1,1.5,2,2.5,3,4,5,6,8,10]:[1,2,3,4,5,6,8,10]; // abaixo de 10 só passos inteiros
  return cands.find(c=>c*p>=raw)*p*4;
}
function periodKey(iso,gran){
  const y=iso.slice(0,4),m=+iso.slice(5,7);
  return gran==='year'?y:gran==='quarter'?`${y}-T${Math.ceil(m/3)}`:`${y}-${String(m).padStart(2,'0')}`;
}
function periodLabel(key,gran){
  if(gran==='year')return key;
  if(gran==='quarter')return `${key.slice(-1)}º tri/${key.slice(2,4)}`;
  return `${MES_ABR[+key.slice(5,7)-1]}/${key.slice(2,4)}`;
}
function nextPeriod(key,gran){
  let y=+key.slice(0,4);
  if(gran==='year')return String(y+1);
  if(gran==='quarter'){let q=+key.slice(-1)+1;if(q>4){q=1;y++;}return `${y}-T${q}`;}
  let m=+key.slice(5,7)+1;if(m>12){m=1;y++;}
  return `${y}-${String(m).padStart(2,'0')}`;
}
// Registros por período (com os filtros atuais) e, opcionalmente, % de cada categoria de um quadro
function timelineData(){
  const col=timeCfg.index===null?null:cols.find(c=>c.index===timeCfg.index);
  if(!col)return null;
  const rows=sheetData.map(r=>({r,iso:toIsoDate(r[col.index]??'')})).filter(x=>x.iso);
  if(!rows.length)return{title:col.name,gran:'month',by:'',periods:[],series:[]};
  const isos=rows.map(x=>x.iso).sort(),a=isos[0],b=isos[isos.length-1];
  let gran=timeCfg.gran;
  if(gran==='auto'){
    const months=(+b.slice(0,4)-+a.slice(0,4))*12+(+b.slice(5,7)-+a.slice(5,7));
    gran=months<=30?'month':months<=96?'quarter':'year';
  }
  const last=periodKey(b,gran),keys=[periodKey(a,gran)];
  while(keys[keys.length-1]!==last&&keys.length<TL_MAX_PERIODS)keys.push(nextPeriod(keys[keys.length-1],gran));
  const pos=new Map(keys.map((k,i)=>[k,i]));
  const totals=keys.map(()=>0);
  rows.forEach(x=>{x.p=pos.get(periodKey(x.iso,gran));if(x.p!==undefined)totals[x.p]++;});
  const by=timeCfg.by===null?null:panelCfg.find(p=>p.index===timeCfg.by&&!p.hidden);
  let series=[];
  if(by){
    const val=r=>String(r[by.index]??'').trim();
    const top=Object.entries(tally(rows.map(x=>val(x.r)).filter(Boolean))).sort((x,y)=>y[1]-x[1]).slice(0,5).map(([k])=>k);
    series=top.map((cat,si)=>{
      const cnt=keys.map(()=>0);
      rows.forEach(x=>{if(x.p!==undefined&&val(x.r)===cat)cnt[x.p]++;});
      return{name:cat,color:SERIES_COLORS[si],values:cnt.map((c,i)=>totals[i]?Math.round(c/totals[i]*1000)/10:null),counts:cnt};
    });
  }
  return{title:col.name,gran,by:by?by.title:'',periods:keys.map((k,i)=>({label:periodLabel(k,gran),total:totals[i]})),series};
}
// Gráfico SVG da evolução. c = cores (padrão: tokens do tema; para imagem, cores fixas).
function timeSvg(td,c){
  c=c||{ink:'var(--ink)',mid:'var(--mid)',grid:'var(--border)',bar:'var(--violet)',bg:'var(--white)'};
  const lines=td.series.length>0,n=td.periods.length;
  const W=800,padL=46,padR=14,padT=16,plotH=190,padB=28,legendH=lines?30:0,H=padT+plotH+padB+legendH;
  const plotW=W-padL-padR,step=plotW/Math.max(n,1);
  const max=lines?Math.min(100,niceMax(Math.max(1,...td.series.flatMap(s=>s.values.filter(v=>v!==null)))))
                 :niceMax(Math.max(1,...td.periods.map(p=>p.total)));
  const y=v=>padT+plotH-(v/max)*plotH,xc=i=>padL+step*i+step/2;
  const label=lines?`Percentual de ${td.by} por ${GRAN_NAME[td.gran]}`:`Registros por ${GRAN_NAME[td.gran]}`;
  let s=`<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}" xmlns="http://www.w3.org/2000/svg" style="font-family:Inter,system-ui,sans-serif;display:block">`;
  for(let i=0;i<=4;i++){
    const v=max*i/4,yy=y(v).toFixed(1);
    s+=`<line x1="${padL}" x2="${W-padR}" y1="${yy}" y2="${yy}" style="stroke:${c.grid};stroke-width:1"/>`;
    s+=`<text x="${padL-7}" y="${+yy+3.5}" text-anchor="end" style="fill:${c.mid};font-size:10px">${lines?Math.round(v)+'%':Math.round(v).toLocaleString('pt-BR')}</text>`;
  }
  const every=Math.ceil(n/12);
  td.periods.forEach((p,i)=>{if(i%every===0)s+=`<text x="${xc(i).toFixed(1)}" y="${padT+plotH+17}" text-anchor="middle" style="fill:${c.mid};font-size:10px">${esc(p.label)}</text>`;});
  if(!lines){
    const bw=Math.max(2,Math.min(36,step*.6));
    const tots=td.periods.map(p=>p.total);
    const peak=tots.indexOf(Math.max(...tots)),low=tots.indexOf(Math.min(...tots));
    const avg=tots.reduce((a,b)=>a+b,0)/Math.max(n,1);
    td.periods.forEach((p,i)=>{
      const yy=y(p.total),x=xc(i)-bw/2;
      // Pico em cor cheia; os outros períodos mais claros, para o destaque aparecer
      const op=p.total===tots[peak]||i===n-1?1:.42;
      s+=`<rect x="${x.toFixed(1)}" y="${yy.toFixed(1)}" width="${bw.toFixed(1)}" height="${(padT+plotH-yy).toFixed(1)}" rx="${Math.min(3,bw/3).toFixed(1)}" style="fill:${c.bar};fill-opacity:${op}"><title>${esc(p.label)}: ${p.total.toLocaleString('pt-BR')} registros</title></rect>`;
      // Números só no pico, no menor e no último período (todos, se forem poucos)
      if(p.total&&(n<=12||i===peak||i===low||i===n-1))s+=`<text x="${xc(i).toFixed(1)}" y="${(yy-5).toFixed(1)}" text-anchor="middle" style="fill:${c.ink};font-size:10px;font-weight:${i===peak?700:500}">${p.total.toLocaleString('pt-BR')}</text>`;
    });
    if(n>1){
      const ya=y(avg).toFixed(1);
      s+=`<line x1="${padL}" x2="${W-padR}" y1="${ya}" y2="${ya}" style="stroke:${c.ink};stroke-width:1;stroke-dasharray:4 4;opacity:.55"/>`;
      s+=`<text x="${W-padR}" y="${(+ya-5).toFixed(1)}" text-anchor="end" style="fill:${c.mid};font-size:10px;font-weight:600">média ${avg.toLocaleString('pt-BR',{maximumFractionDigits:1})}</text>`;
    }
  }else{
    td.series.forEach(se=>{
      let d='',prevNull=true;
      se.values.forEach((v,i)=>{if(v===null){prevNull=true;return;}d+=(prevNull?'M':'L')+xc(i).toFixed(1)+' '+y(v).toFixed(1);prevNull=false;});
      s+=`<path d="${d}" style="fill:none;stroke:${se.color};stroke-width:2.2;stroke-linejoin:round;stroke-linecap:round"/>`;
      se.values.forEach((v,i)=>{
        if(v===null)return;
        s+=`<circle cx="${xc(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${n>36?2:3}" style="fill:${se.color};stroke:${c.bg};stroke-width:1.5"><title>${esc(td.periods[i].label)} · ${esc(se.name)}: ${v.toFixed(1)}% (${se.counts?se.counts[i]+' de ':''}${td.periods[i].total})</title></circle>`;
      });
    });
    let lx=padL;const ly=H-10;
    td.series.forEach(se=>{
      const name=se.name.length>22?se.name.slice(0,21)+'…':se.name;
      s+=`<rect x="${lx}" y="${ly-8}" width="10" height="10" rx="2" style="fill:${se.color}"/><text x="${lx+15}" y="${ly+1}" style="fill:${c.ink};font-size:11px">${esc(name)}</text>`;
      lx+=26+name.length*6.3;
    });
  }
  return s+'</svg>';
}
// Resumo numérico da evolução: pico, menor período, média e variação do último período
function timeStats(td){
  if(td.series.length||td.periods.length<2)return'';
  const p=td.periods,t=p.map(x=>x.total),n=t.length;
  const iMax=t.indexOf(Math.max(...t)),iMin=t.indexOf(Math.min(...t));
  const avg=t.reduce((a,b)=>a+b,0)/n;
  const last=t[n-1],prev=t[n-2];
  // Período de hoje ainda não acabou: a comparação com o anterior enganaria
  const d=new Date(),todayIso=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  const partial=p[n-1].label===periodLabel(periodKey(todayIso,td.gran),td.gran);
  const delta=prev&&!partial?((last-prev)/prev*100):null;
  const fmt=v=>v.toLocaleString('pt-BR',{maximumFractionDigits:1});
  const cell=(lbl,val,sub,cls='')=>`<div class="tl-stat${cls}"><span>${lbl}</span><b>${val}</b><small>${sub}</small></div>`;
  return `<div class="tl-stats">
    ${cell('Pico',fmt(t[iMax]),esc(p[iMax].label))}
    ${cell('Menor',fmt(t[iMin]),esc(p[iMin].label))}
    ${cell('Média',fmt(avg),`por ${GRAN_NAME[td.gran]}`)}
    ${cell(partial?'Período atual':'Último',fmt(last),partial?`${esc(p[n-1].label)} · em andamento`:delta===null?esc(p[n-1].label):`${delta>=0?'+':''}${fmt(delta)}% vs. anterior`,delta===null?'':delta>=0?' up':' down')}
  </div>`;
}
function timeSection(){
  const dcs=dateCols();
  if(!dcs.length||timeCfg.index===null)return'';
  const td=timelineData();
  const vis=panelCfg.filter(p=>!p.hidden);
  const sub=td.periods.length?(td.series.length?`% de ${esc(td.by)} por ${GRAN_NAME[td.gran]}`:`Registros por ${GRAN_NAME[td.gran]}`)+` · coluna ${esc(td.title)}`:'';
  const colSel=dcs.length>1?`<label class="ana-ctl">Data <select class="tb-select" id="tm-col">${dcs.map(c=>`<option value="${c.index}"${c.index===timeCfg.index?' selected':''}>${esc(c.name)}</option>`).join('')}</select></label>`:'';
  return `<details class="ana-sec" data-sec="time"${timeCfg.open?' open':''}>
    <summary class="ana-sum"><span class="ana-title">Evolução no tempo</span><span class="ana-sub">${sub}</span></summary>
    <div class="ana-ctrls">${colSel}
      <label class="ana-ctl">Agrupar por <select class="tb-select" id="tm-gran">${[['auto','Automático'],['month','Mês'],['quarter','Trimestre'],['year','Ano']].map(([v,l])=>`<option value="${v}"${timeCfg.gran===v?' selected':''}>${l}</option>`).join('')}</select></label>
      <label class="ana-ctl">Mostrar <select class="tb-select" id="tm-by"><option value="">Total de registros</option>${vis.map(p=>`<option value="${p.index}"${timeCfg.by===p.index?' selected':''}>% de ${esc(p.title)}</option>`).join('')}</select></label>
    </div>
    <div class="ana-body">${td.periods.length?`${timeStats(td)}<div class="tl-wrap">${timeSvg(td)}</div>`:'<div class="p-empty">Nenhum registro com data nos filtros atuais.</div>'}</div>
  </details>`;
}

// Cruzamento de dois quadros (linhas × colunas)
function crossData(){
  const A=panelCfg.find(p=>p.index===crossCfg.a&&!p.hidden),B=panelCfg.find(p=>p.index===crossCfg.b&&!p.hidden);
  if(!A||!B||A.index===B.index)return null;
  const val=(r,i)=>String(r[i]??'').trim();
  const rc=Object.entries(tally(sheetData.map(r=>val(r,A.index)).filter(Boolean))).sort((x,y)=>y[1]-x[1]);
  const cc=Object.entries(tally(sheetData.map(r=>val(r,B.index)).filter(Boolean))).sort((x,y)=>y[1]-x[1]);
  const R=rc.slice(0,12).map(x=>x[0]),C=cc.slice(0,8).map(x=>x[0]);
  const m=R.map(()=>C.map(()=>0)),rt=R.map(()=>0);
  sheetData.forEach(r=>{const i=R.indexOf(val(r,A.index));if(i<0)return;rt[i]++;const j=C.indexOf(val(r,B.index));if(j>=0)m[i][j]++;});
  return{a:A.title,b:B.title,aIndex:A.index,bIndex:B.index,mode:crossCfg.mode,rows:R,cols:C,m,rowTotals:rt,
    moreRows:Math.max(rc.length-12,0),moreCols:Math.max(cc.length-8,0)};
}
function crossTableHtml(cd,interactive){
  const maxCount=Math.max(1,...cd.m.flat());
  const maxPct=Math.max(0,...cd.m.flatMap((row,i)=>row.map(n=>cd.rowTotals[i]?n/cd.rowTotals[i]*100:0)));
  const head=`<tr><th class="xt-corner">${esc(cd.a)} <span aria-hidden="true">╲</span> ${esc(cd.b)}</th>${cd.cols.map(c=>`<th>${esc(c)}</th>`).join('')}<th class="xt-tot">Total</th></tr>`;
  const body=cd.rows.map((r,i)=>`<tr><th>${esc(r)}</th>${cd.cols.map((c,j)=>{
    const n=cd.m[i][j],pct=cd.rowTotals[i]?n/cd.rowTotals[i]*100:0;
    // Intensidade relativa ao maior valor da tabela: as diferenças ficam visíveis
    const heat=Math.round((cd.mode==='row'?pct/Math.max(maxPct,1):n/maxCount)*62);
    const txt=cd.mode==='row'?`${pct.toFixed(0)}%`:n.toLocaleString('pt-BR');
    const tip=`${cd.a}: ${r} · ${cd.b}: ${c} — ${n.toLocaleString('pt-BR')} registros (${pct.toFixed(1)}% da linha)`;
    return `<td style="--h:${heat}%"${interactive&&n?` data-cross="${i},${j}" tabindex="0"`:''} title="${esc(tip)}">${n?txt:'–'}</td>`;
  }).join('')}<td class="xt-tot">${cd.rowTotals[i].toLocaleString('pt-BR')}</td></tr>`).join('');
  const more=[cd.moreRows?`+${cd.moreRows} ${cd.moreRows===1?'linha':'linhas'}`:'',cd.moreCols?`+${cd.moreCols} ${cd.moreCols===1?'coluna':'colunas'}`:''].filter(Boolean).join(' · ');
  return `<div class="xt-wrap"><table class="xt">${head}${body}</table></div>${more?`<div class="pe-hint">Mostrando as categorias mais frequentes (${more} não exibidas).</div>`:''}`;
}
function crossSection(){
  const vis=panelCfg.filter(p=>!p.hidden);
  if(vis.length<2)return'';
  if(!vis.some(p=>p.index===crossCfg.a))crossCfg.a=vis[0].index;
  if(!vis.some(p=>p.index===crossCfg.b)||crossCfg.b===crossCfg.a)crossCfg.b=vis.find(p=>p.index!==crossCfg.a).index;
  const cd=crossData();
  const opt=sel=>vis.map(p=>`<option value="${p.index}"${p.index===sel?' selected':''}>${esc(p.title)}</option>`).join('');
  return `<details class="ana-sec" data-sec="cross"${crossCfg.open?' open':''}>
    <summary class="ana-sum"><span class="ana-title">Cruzamento</span><span class="ana-sub">${cd?`${esc(cd.a)} × ${esc(cd.b)}`:''}</span></summary>
    <div class="ana-ctrls">
      <label class="ana-ctl">Linhas <select class="tb-select" id="xt-a">${opt(crossCfg.a)}</select></label>
      <label class="ana-ctl">Colunas <select class="tb-select" id="xt-b">${opt(crossCfg.b)}</select></label>
      <label class="ana-ctl">Mostrar <select class="tb-select" id="xt-mode"><option value="row"${crossCfg.mode==='row'?' selected':''}>% da linha</option><option value="count"${crossCfg.mode==='count'?' selected':''}>Quantidade</option></select></label>
    </div>
    <div class="ana-body">${cd&&cd.rows.length?crossTableHtml(cd,true)+'<div class="pe-hint">Clique numa célula para filtrar o painel pelas duas categorias.</div>':'<div class="p-empty">Sem dados para cruzar com os filtros atuais.</div>'}</div>
  </details>`;
}
// Controles das seções
document.getElementById('dash-main').addEventListener('change',e=>{
  const id=e.target.id,v=e.target.value;
  if(id==='tm-col'){timeCfg.index=Number(v);render();}
  else if(id==='tm-gran'){timeCfg.gran=v;render();}
  else if(id==='tm-by'){timeCfg.by=v===''?null:Number(v);render();}
  else if(id==='xt-a'){crossCfg.a=Number(v);if(crossCfg.b===crossCfg.a)crossCfg.b=null;render();}
  else if(id==='xt-b'){crossCfg.b=Number(v);if(crossCfg.a===crossCfg.b)crossCfg.a=null;render();}
  else if(id==='xt-mode'){crossCfg.mode=v;render();}
});
document.getElementById('dash-main').addEventListener('toggle',e=>{
  const sec=e.target.dataset&&e.target.dataset.sec;
  if(sec==='time')timeCfg.open=e.target.open;
  if(sec==='cross')crossCfg.open=e.target.open;
},true);
function crossCellFilter(cell){
  const cd=crossData();if(!cd)return;
  const [i,j]=cell.dataset.cross.split(',').map(Number);
  filters=filters.filter(f=>f.index!==cd.aIndex&&f.index!==cd.bIndex);
  filters.push({index:cd.aIndex,value:cd.rows[i]},{index:cd.bIndex,value:cd.cols[j]});
  applyFilters();
}
document.getElementById('dash-main').addEventListener('keydown',e=>{
  const cell=e.target.closest&&e.target.closest('[data-cross]');
  if(cell&&(e.key==='Enter'||e.key===' ')){e.preventDefault();crossCellFilter(cell);}
});

// ── Comparar períodos ─────────────────────────────────────────────
function isoShift(iso,days,years){
  const d=new Date(iso+'T00:00:00Z');
  if(years)d.setUTCFullYear(d.getUTCFullYear()+years);
  if(days)d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}
// Período de comparação: o anterior com a mesma duração, ou o mesmo período um ano antes
function cmpRange(){
  if(!cmpMode||!dateFilter||!dateFilter.from||!dateFilter.to)return null;
  const {from,to}=dateFilter;
  if(cmpMode==='year')return{from:isoShift(from,0,-1),to:isoShift(to,0,-1)};
  const days=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;
  const end=isoShift(from,-1);
  return{from:isoShift(end,-(days-1)),to:end};
}
// Linhas do período de comparação (com os mesmos filtros de categoria) e as contagens de cada quadro
function compareData(){
  const rg=cmpRange();if(!rg)return null;
  const di=dateFilter.index;
  const rows=allRows.filter(r=>{
    if(!filters.every(f=>String(r[f.index]??'').trim()===f.value))return false;
    const iso=toIsoDate(r[di]??'');
    return !!iso&&iso>=rg.from&&iso<=rg.to;
  });
  const counts=new Map();
  panelCfg.forEach(p=>counts.set(p.index,tally(rows.map(r=>r[p.index]).filter(v=>v!==''&&v!==null&&v!==undefined))));
  return{...rg,total:rows.length,counts,label:`${isoToBr(rg.from)} a ${isoToBr(rg.to)}`};
}
const pctFmt=v=>v.toLocaleString('pt-BR',{minimumFractionDigits:1,maximumFractionDigits:1});
const numFmt=v=>v.toLocaleString('pt-BR',{maximumFractionDigits:2});
function cmpDelta(d,unit){
  const u=unit==='%'?'%':' '+unit;
  if(Math.abs(d)<0.05)return `<span class="cmp-eq">= 0,0${u}</span>`;
  return `<span class="${d>0?'cmp-up':'cmp-down'}">${d>0?'▲':'▼'} ${pctFmt(Math.abs(d))}${u}</span>`;
}
// Participação (%) de uma categoria no período de comparação; null sem comparação
function cmpPct(cmp,index,key){
  if(!cmp||!cmp.total)return null;
  const c=cmp.counts.get(index)||{};
  return (c[key]||0)/cmp.total*100;
}
function cmpKpiHtml(cmp,total){
  if(!cmp)return'';
  const name=CMP_LABELS[cmpMode].toLowerCase();
  if(!cmp.total)return `<div class="kpi-cmp">Sem registros no ${name} (${cmp.label}).</div>`;
  return `<div class="kpi-cmp">${cmpDelta((total-cmp.total)/cmp.total*100,'%')} vs ${name} · ${cmp.total.toLocaleString('pt-BR')} registros de ${cmp.label}</div>`;
}

// ── Filtrar por qualquer coluna (vale para os quadros, a evolução e o cruzamento) ──
const FLT_MAX_VALUES=200;
function colDistinct(c){
  if(c._n===undefined)c._n=new Set(allRows.map(r=>String(r[c.index]??'').trim()).filter(Boolean)).size;
  return c._n;
}
function filterBarHtml(){
  const fc=cols.filter(c=>c.type!=='date'&&colDistinct(c)>1&&colDistinct(c)<=FLT_MAX_VALUES);
  if(!fc.length)return'';
  const col=fltCol===null?null:cols.find(c=>c.index===fltCol);
  let valSel='';
  if(col){
    // Valores possíveis com os outros filtros e o período atuais
    const rows=allRows.filter(r=>filters.every(f=>f.index===col.index||String(r[f.index]??'').trim()===f.value)&&inDateRange(r));
    const vals=Object.entries(tally(rows.map(r=>r[col.index]??'').filter(v=>String(v).trim()))).sort((a,b)=>b[1]-a[1]).slice(0,FLT_MAX_VALUES);
    valSel=`<select class="tb-select" id="flt-val" aria-label="Valor de ${esc(col.name)}"><option value="">Escolha o valor…</option>${vals.map(([k,n])=>`<option value="${esc(k)}">${esc(k)} (${n.toLocaleString('pt-BR')})</option>`).join('')}</select>`;
  }
  return `<div class="flt-bar"><span class="filter-lbl">Filtrar</span>
    <select class="tb-select" id="flt-col" aria-label="Coluna para filtrar"><option value="">Escolha a coluna…</option>${fc.map(c=>`<option value="${c.index}"${c.index===fltCol?' selected':''}>${esc(c.name)}</option>`).join('')}</select>${valSel}
    <span class="date-hint">Vale para todos os quadros, a evolução e o cruzamento.</span></div>`;
}
document.getElementById('dash-main').addEventListener('change',e=>{
  const id=e.target.id,v=e.target.value;
  if(id==='date-cmp'){cmpMode=v;render();}
  else if(id==='flt-col'){fltCol=v===''?null:Number(v);render();document.getElementById('flt-val')?.focus();}
  else if(id==='flt-val'&&v!==''&&fltCol!==null){
    filters=filters.filter(f=>f.index!==fltCol);
    filters.push({index:fltCol,value:v});
    fltCol=null;applyFilters();
  }
});

// ── Pergunte aos dados: a IA entende a pergunta e as contas são feitas aqui, com os dados reais ──
let askOpen=true;
// Número escrito como na planilha: 1234 · 1.234,56 · 12,5 · R$ 10
function askNum(v){
  if(typeof v==='number')return isFinite(v)?v:null;
  let s=String(v??'').trim().replace(/^R\$\s*/,'').replace(/%$/,'');
  if(!s)return null;
  if(/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s))s=s.replace(/\./g,'').replace(',','.');
  else if(/^-?\d+,\d+$/.test(s))s=s.replace(',','.');
  const n=Number(s);
  return isFinite(n)?n:null;
}
function askColumns(){
  return cols.map(c=>{
    const type=c.type==='date'?'date':c.type==='numeric'?'number':'text';
    const values=type!=='text'?[]:Object.entries(tally(allRows.map(r=>r[c.index]??'').filter(v=>String(v).trim()))).sort((a,b)=>b[1]-a[1]).slice(0,40).map(([k])=>k);
    return{name:c.name,type,values};
  });
}
// Executa a consulta escolhida pela IA sobre as linhas do painel (com os filtros atuais)
function askRun(q){
  const byName=n=>cols.find(c=>c.name===n);
  let rows=sheetData;
  const used=[];
  q.filters.forEach(f=>{
    const c=byName(f.column);if(!c)return;
    rows=rows.filter(r=>String(r[c.index]??'').trim()===f.value);
    used.push(`${c.name} = ${f.value}`);
  });
  if(q.date){
    const c=byName(q.date.column);
    if(c){
      rows=rows.filter(r=>{const iso=toIsoDate(r[c.index]??'');return !!iso&&(!q.date.from||iso>=q.date.from)&&(!q.date.to||iso<=q.date.to);});
      used.push(`${c.name} de ${q.date.from?isoToBr(q.date.from):'início'} a ${q.date.to?isoToBr(q.date.to):'hoje'}`);
    }
  }
  const vc=q.value?byName(q.value):null;
  const metric=vc?q.metric:'count';
  const agg=list=>{
    if(metric==='count')return list.length;
    const nums=list.map(r=>askNum(r[vc.index])).filter(n=>n!==null);
    if(!nums.length)return null;
    const s=nums.reduce((a,b)=>a+b,0);
    return metric==='sum'?s:s/nums.length;
  };
  const what=metric==='count'?'registros':metric==='sum'?`de ${vc.name} (soma)`:`de ${vc.name} (média)`;
  const gc=q.group?byName(q.group):null;
  if(!gc)return{what,used,metric,rows:rows.length,total:agg(rows),groups:null};
  const map=new Map();
  rows.forEach(r=>{const k=String(r[gc.index]??'').trim();if(!k)return;if(!map.has(k))map.set(k,[]);map.get(k).push(r);});
  const groups=[...map].map(([k,list])=>({k,v:agg(list),n:list.length})).filter(g=>g.v!==null);
  groups.sort((a,b)=>q.order==='asc'?a.v-b.v:b.v-a.v);
  return{what,used,metric,group:gc.name,rows:rows.length,groups:groups.slice(0,q.limit),more:Math.max(0,groups.length-q.limit),
    sumAll:groups.reduce((s,g)=>s+g.v,0)};
}
function askResultHtml(q,r){
  let h=q.intro?`<div class="ask-intro">${esc(q.intro)}</div>`:'';
  if(!r.groups){
    h+=`<div class="ask-answer"><b>${r.total===null?'—':numFmt(r.total)}</b> ${esc(r.what)}</div>`;
  }else if(!r.groups.length){
    h+='<div class="p-empty">Nenhum registro encontrado para essa pergunta.</div>';
  }else{
    const top=r.groups[0],max=Math.max(...r.groups.map(g=>Math.abs(g.v)),1);
    const share=g=>r.metric==='avg'||!r.sumAll?'':` — ${pctFmt(g.v/r.sumAll*100)}% do total`;
    h+=`<div class="ask-answer">${q.order==='asc'?'Menor':'Maior'}: <b>${esc(top.k)}</b> com ${numFmt(top.v)} ${esc(r.what)}${share(top)}</div>`;
    h+=r.groups.map(g=>`<div class="bar-row"><div class="bar-meta"><span class="bar-key">${esc(g.k)}</span><div class="bar-r"><span class="bar-pct">${numFmt(g.v)}</span>${r.metric!=='count'?`<span class="bar-n">${g.n.toLocaleString('pt-BR')} reg.</span>`:''}</div></div><div class="bar-track"><div class="bar-fill" data-pct="${(Math.abs(g.v)/max*100).toFixed(1)}" style="background:var(--violet)"></div></div></div>`).join('');
    if(r.more)h+=`<div class="pe-hint">+${r.more} não mostrados.</div>`;
  }
  const ctx=[...r.used,(filters.length||dateFilter)?'com os filtros do painel':''].filter(Boolean);
  h+=`<div class="pe-hint">Calculado com ${r.rows.toLocaleString('pt-BR')} registros${r.group?`, agrupados por ${esc(r.group)}`:''}${ctx.length?' · '+esc(ctx.join(' · ')):''}.</div>`;
  return h;
}
function askSection(){
  if(!cols.length)return'';
  return `<details class="ana-sec" data-sec="ask"${askOpen?' open':''}>
    <summary class="ana-sum"><span class="ana-title">Pergunte aos dados</span><span class="ana-sub">A IA entende a pergunta; as contas são feitas com a planilha</span></summary>
    <form class="ask-form" id="ask-form">
      <input class="lib-field" id="ask-q" maxlength="300" placeholder="Ex.: qual vendedor vendeu mais em março de 2024?" value="${esc(askState.q)}" aria-label="Pergunta sobre os dados">
      <button class="lib-primary" type="submit"${askState.busy?' disabled':''}>${askState.busy?'Pensando…':'Perguntar'}</button>
    </form>
    <div class="ana-body" id="ask-out" aria-live="polite">${askState.error?`<div class="p-empty">${esc(askState.error)}</div>`:askState.html}</div>
  </details>`;
}
document.getElementById('dash-main').addEventListener('submit',async e=>{
  if(e.target.id!=='ask-form')return;
  e.preventDefault();
  const q=document.getElementById('ask-q').value.trim();
  if(q.length<4)return showToast('Escreva a sua pergunta sobre os dados.');
  const sheet=allRows;
  askState={q,busy:true,html:'',error:''};render();
  let next;
  try{
    const {query}=await api('ai.php?action=ask',{question:q,columns:askColumns()});
    next={q,busy:false,error:'',html:askResultHtml(query,askRun(query))};
  }catch(err){next={q,busy:false,html:'',error:err.message};}
  if(allRows!==sheet)return; // trocou de planilha enquanto a IA pensava
  askState=next;render();
});

// ── Resumo do painel: sempre há um resumo simples; a IA pode reescrever com os mesmos números ──
function summaryKey(){
  return JSON.stringify([sheetData.length,filters,dateFilter,cmpMode,panelCfg.filter(p=>!p.hidden).map(p=>[p.index,p.title,p.goal])]);
}
// Fatos com os números já calculados (é só isso que a IA recebe)
function summaryFacts(panels,total,cmp){
  const L=[`Total de registros: ${total.toLocaleString('pt-BR')}${dateFilter?` (período ${dateFilterText()})`:''}.`];
  if(filters.length)L.push('Filtros: '+filters.map(f=>`${(cols.find(c=>c.index===f.index)||{}).name} = ${f.value}`).join('; ')+'.');
  if(cmp&&cmp.total)L.push(`Comparação com ${CMP_LABELS[cmpMode].toLowerCase()} (${cmp.label}): ${cmp.total.toLocaleString('pt-BR')} registros, variação de ${pctFmt((total-cmp.total)/cmp.total*100)}%.`);
  panels.forEach(p=>{
    if(!p.counts.length||!total)return;
    const top=p.counts.slice(0,3).map(([k,v])=>{
      const pa=cmpPct(cmp,p.index,k);
      return `${k} ${pctFmt(v/total*100)}% (${v.toLocaleString('pt-BR')})${pa===null?'':`, antes ${pctFmt(pa)}%`}`;
    });
    L.push(`${p.title}: ${top.join('; ')}.`);
    const g=goalStatus(p.goal,p.counts,total);
    if(g)L.push(`Meta de ${p.title}: ${g.label}, atual ${pctFmt(g.pct)}%, ${g.word}.`);
  });
  return L.join('\n');
}
function summaryPlain(panels,total,cmp){
  const s=[`Foram analisados ${total.toLocaleString('pt-BR')} registros${dateFilter?` no período ${dateFilterText()}`:''}.`];
  if(cmp&&cmp.total){
    const d=(total-cmp.total)/cmp.total*100;
    s.push(`Em relação ao ${CMP_LABELS[cmpMode].toLowerCase()}, o volume ${Math.abs(d)<0.05?'ficou igual':d>0?`subiu ${pctFmt(d)}%`:`caiu ${pctFmt(-d)}%`}.`);
  }
  const tops=panels.filter(p=>p.counts.length).slice(0,2).map(p=>`em ${p.title}, ${p.counts[0][0]} lidera com ${pctFmt(p.counts[0][1]/total*100)}%`);
  if(tops.length)s.push(tops.join('; ').replace(/^./,c=>c.toUpperCase())+'.');
  const bad=panels.map(p=>[p,goalStatus(p.goal,p.counts,total)]).filter(([,g])=>g&&!g.met);
  if(bad.length)s.push(`${bad.length===1?'Uma meta está':bad.length+' metas estão'} fora do verde: ${bad.map(([p,g])=>`${p.title} (${g.label}, atual ${pctFmt(g.pct)}%)`).join('; ')}.`);
  return s.join(' ');
}
function currentSummary(panels,total,cmp){
  if(!total||!panels.length)return'';
  const s=aiSummary&&aiSummary.key===summaryKey()?aiSummary:null;
  return s&&s.text?s.text:summaryPlain(panels,total,cmp);
}
function summaryHtml(panels,total,cmp){
  const text=currentSummary(panels,total,cmp);
  if(!text)return'';
  const s=aiSummary&&aiSummary.key===summaryKey()?aiSummary:null;
  return `<div class="obs-sum"><div class="obs-sug-lbl">Resumo${s&&s.ai?' escrito pela IA':''}</div><p>${esc(text)}</p>${s&&s.error?`<div class="pe-hint">${esc(s.error)} Mostrando o resumo simples.</div>`:''}</div>`;
}
async function aiSummaryRun(){
  const panels=panelList(),total=sheetData.length,cmp=compareData(),key=summaryKey();
  aiSummary={key,busy:true};render();
  try{
    const r=await api('ai.php?action=summary',{facts:summaryFacts(panels,total,cmp)});
    aiSummary={key,text:r.summary,ai:true};
  }catch(err){aiSummary={key,error:err.message};}
  if(summaryKey()===key)render();
}
document.getElementById('dash-main').addEventListener('click',e=>{
  if(e.target.closest('[data-ai-summary]'))aiSummaryRun();
});
document.getElementById('dash-main').addEventListener('toggle',e=>{
  if(e.target.dataset&&e.target.dataset.sec==='ask')askOpen=e.target.open;
},true);

// ── Render ────────────────────────────────────────────────────────
const VIEW_LABELS={bars:'Barras',cards:'Cards',table:'Tabela'};
const CHART_LABELS={bars:'Barras',columns:'Colunas',donut:'Rosca',cards:'Cards',table:'Tabela'};
function panelToolbar(){
  const addable=cols.filter(c=>canBePanel(c)&&!panelList().some(p=>p.index===c.index));
  return `<div class="panel-toolbar">
    <div class="seg" role="group" aria-label="Exibição">${Object.entries(VIEW_LABELS).map(([k,l])=>`<button class="seg-btn${viewMode===k?' on':''}" data-view="${k}" aria-pressed="${viewMode===k}">${l}</button>`).join('')}</div>
    ${addable.length?`<select class="tb-select" id="panel-add" aria-label="Adicionar quadro"><option value="">+ Adicionar quadro</option>${addable.map(c=>`<option value="${c.index}">${esc(c.name)}</option>`).join('')}</select>`:''}
    <div class="tb-spacer"></div>
    <button class="tb-btn tb-look" data-look-open="disp" title="Seções, colunas, densidade, valores e gráfico de cada quadro"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>Personalizar</button>
    <button class="tb-btn" data-panels="reset" title="Voltar aos quadros do modelo">Restaurar</button>
    <button class="tb-btn" data-panels="model" title="Guardar títulos, cores e ordem dos quadros no modelo">Salvar no modelo</button>
  </div>`;
}
function panelHtml(p,total,cmp){
  const fv=(filters.find(f=>f.index===p.index)||{}).value;
  const rows=displayRows(p);
  const pctOf=v=>total?((v/total)*100).toFixed(1):'0';
  const attrs=r=>r.other?'':` data-col="${p.index}" data-key="${esc(r.k)}" title="Clique para filtrar por ${esc(r.k)}"`;
  const cls=r=>(r.other?' other':'')+(fv===r.k?' on':'');
  // Variação em pontos percentuais contra o período de comparação
  const dl=r=>{
    if(!cmp||r.other)return'';
    const pa=cmpPct(cmp,p.index,r.k);
    return pa===null?'':`<span class="bar-delta" title="Antes: ${pctFmt(pa)}%">${cmpDelta((total?r.v/total*100:0)-pa,'p.p.')}</span>`;
  };
  const showDl=!!(cmp&&cmp.total);
  let body='';
  const type=panelChart(p);
  // Tons da cor do quadro para rosca e colunas (a maior categoria em cor cheia)
  const shade=(r,i)=>r.other?'var(--muted)':`color-mix(in srgb,${p.color} ${Math.max(28,100-i*12)}%,var(--white))`;
  if(!rows.length)body='<div class="p-empty">Sem valores com os filtros atuais.</div>';
  else if(type==='donut'){
    const sum=rows.reduce((s,r)=>s+r.v,0)||1;
    const R=52,C=2*Math.PI*R;let off=0;
    const arcs=rows.map((r,i)=>{
      const len=r.v/sum*C;
      const a=`<circle r="${R}" cx="70" cy="70" fill="none" stroke="${shade(r,i)}" stroke-width="22" stroke-dasharray="${len.toFixed(2)} ${(C-len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 70 70)"><title>${esc(r.k)}: ${pctOf(r.v)}%</title></circle>`;
      off+=len;return a;
    }).join('');
    const top=rows[0];
    body=`<div class="donut-wrap">
      <svg class="donut" viewBox="0 0 140 140" role="img" aria-label="Distribuição de ${esc(p.title)}">${arcs}
        <text x="70" y="68" text-anchor="middle" class="donut-pct">${pctOf(top.v)}%</text>
        <text x="70" y="85" text-anchor="middle" class="donut-lbl">${esc(top.k.length>14?top.k.slice(0,13)+'…':top.k)}</text></svg>
      <div class="donut-legend">${rows.map((r,i)=>`<div class="lg-row${cls(r)}"${attrs(r)}><span class="cat-dot" style="background:${shade(r,i)}"></span><span class="lg-k">${esc(r.k)}</span><span class="bar-pct">${pctOf(r.v)}%</span><span class="bar-n">${r.v.toLocaleString('pt-BR')}</span>${dl(r)}</div>`).join('')}</div>
    </div>`;
  }else if(type==='columns'){
    const max=Math.max(...rows.map(r=>r.v),1);
    body=`<div class="colchart">${rows.map((r,i)=>`<div class="cc-col${cls(r)}"${attrs(r)}>
      <span class="cc-val"><span class="bar-pct">${pctOf(r.v)}%</span><span class="bar-n">${r.v.toLocaleString('pt-BR')}</span></span>
      <span class="cc-bar" style="height:${Math.max(3,r.v/max*100).toFixed(1)}%;background:${shade(r,i)}"></span>
      <span class="cc-k" title="${esc(r.k)}">${esc(r.k)}</span>
    </div>`).join('')}</div>`;
  }else if(type==='cards'){
    body=`<div class="cat-cards">${rows.map(r=>`<div class="cat-card${cls(r)}"${attrs(r)}><div class="cat-pct">${pctOf(r.v)}%</div><div class="cat-key">${esc(r.k)}</div><div class="cat-n">${r.v.toLocaleString('pt-BR')} registros ${dl(r)}</div><div class="bar-track"><div class="bar-fill" data-pct="${pctOf(r.v)}" style="background:${p.color}"></div></div></div>`).join('')}</div>`;
  }else if(type==='table'){
    body=`<table class="cat-table"><thead><tr><th>Categoria</th><th>Qtd.</th><th>%</th>${showDl?'<th>Variação</th>':''}</tr></thead><tbody>${rows.map(r=>`<tr class="${cls(r).trim()}"${attrs(r)}><td><span class="cat-dot" style="background:${r.other?'var(--muted)':p.color}"></span>${esc(r.k)}</td><td>${r.v.toLocaleString('pt-BR')}</td><td>${pctOf(r.v)}%</td>${showDl?`<td>${dl(r)}</td>`:''}</tr>`).join('')}</tbody></table>`;
  }else{
    body=rows.map(r=>`<div class="bar-row${cls(r)}"${attrs(r)}><div class="bar-meta"><span class="bar-key">${esc(r.k)}</span><div class="bar-r">${dl(r)}<span class="bar-pct">${pctOf(r.v)}%</span><span class="bar-n">${r.v.toLocaleString('pt-BR')}</span></div></div><div class="bar-track"><div class="bar-fill" data-pct="${pctOf(r.v)}" style="background:${p.color}"></div></div></div>`).join('');
  }
  const g=goalStatus(p.goal,p.counts,total);
  const goal=g?`<div class="goal goal-${g.state}" title="Meta ${g.word}"><span class="goal-dot" aria-hidden="true"></span>${esc(g.text)}<span class="sr-only"> — meta ${g.word}</span></div>`:'';
  return `<div class="panel view-${type}" style="--pc:${p.color}">
    <div class="p-head"><div><div class="p-name">${esc(p.title)}</div><div class="p-cats">${p.counts.length} ${p.counts.length===1?'categoria':'categorias'}</div></div>
    <button class="p-edit" data-edit-panel="${p.index}" title="Editar quadro" aria-label="Editar quadro ${esc(p.title)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></button></div>
    ${goal}${body}</div>`;
}
function render(){
  ensureLook();
  const main=document.getElementById('dash-main');
  const total=sheetData.length;
  const panels=panelList();
  const cmp=compareData();
  let kpiCards='';
  panels.forEach(p=>{
    if(!p.counts.length)return;
    const [topKey,topVal]=p.counts[0];
    const pct=total?((topVal/total)*100).toFixed(1):'0';
    // Barra de distribuição: as 5 maiores categorias em tons da cor do quadro, o resto em cinza
    const sum=p.counts.reduce((s,[,v])=>s+v,0)||1;
    const top=p.counts.slice(0,5),rest=p.counts.slice(5).reduce((s,[,v])=>s+v,0);
    const segs=top.map(([k,v],i)=>`<span style="flex:${v};opacity:${(1-i*.17).toFixed(2)}" title="${esc(k)}: ${(v/sum*100).toFixed(1)}%"></span>`).join('')
      +(rest?`<span class="rest" style="flex:${rest}" title="Outras ${p.counts.length-5}: ${(rest/sum*100).toFixed(1)}%"></span>`:'');
    kpiCards+=`<div class="kpi-card" style="--pc:${p.color}">
      <div class="kpi-card-label">${esc(p.title)}<span>${p.counts.length} ${p.counts.length===1?'categoria':'categorias'}</span></div>
      <div class="kpi-card-top" title="${esc(topKey)}">${esc(topKey)}</div>
      <div class="kpi-card-pct">${pct}%<small>${topVal.toLocaleString('pt-BR')} registros</small></div>
      <div class="kpi-dist" aria-hidden="true">${segs}</div>
    </div>`;
  });
  let html=renderDateBar()+filterBarHtml();
  if(!total&&dateFilter)html+=`<div class="empty-filter">Nenhum registro no período escolhido.</div>`;
  if(filters.length||dateFilter){
    const chips=filters.map(f=>{
      const c=cols.find(x=>x.index===f.index);
      return `<button class="filter-chip" data-unfilter="${f.index}" title="Remover filtro">${esc(c?c.name:'')}: <strong>${esc(f.value)}</strong> <span aria-hidden="true">×</span></button>`;
    }).join('');
    html+=`<div class="filter-bar">${chips?`<span class="filter-lbl">Filtrando por</span>${chips}<button class="filter-clear" data-unfilter="-1">Limpar filtros</button>`:''}
      <button class="filter-dl" data-dl="xlsx" title="Baixar só as linhas filtradas (Excel)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>Baixar planilha filtrada <span>${total.toLocaleString('pt-BR')} linhas</span></button></div>`;
  }
  const allN=allRows.length;
  const scope=total===allN?'Todas as linhas da aba':`${(total/Math.max(allN,1)*100).toFixed(0)}% de ${allN.toLocaleString('pt-BR')} linhas (filtros ativos)`;
  // Cada seção vira um bloco; a ordem e o que aparece vêm da personalização do painel
  const gridStyle=dispCfg.cols==='auto'?'':` style="grid-template-columns:repeat(${+dispCfg.cols},minmax(0,1fr))"`;
  const parts={
    kpi:()=>`<div class="kpi-block"><div class="kpi-main"><div class="kpi-lbl">Registros analisados</div><div class="kpi-num">${total.toLocaleString('pt-BR')}</div><div class="kpi-scope">${scope}</div>${cmpKpiHtml(cmp,total)}</div>${kpiCards?`<div class="kpi-summary">${kpiCards}</div>`:''}</div>`,
    ask:()=>askSection(),
    panels:()=>panelToolbar()+(panels.length
      ?`<div class="panels-grid view-${viewMode}${dispCfg.cols==='auto'?'':' fixed-cols'}"${gridStyle}>${panels.map(p=>panelHtml(p,total,cmp)).join('')}</div>`
      :`<div class="p-none">Nenhum quadro visível. Marque campos na barra lateral ou use “+ Adicionar quadro”.</div>`),
    time:()=>timeSection(),
    cross:()=>crossSection(),
    obs:()=>buildObs(panels,total,cmp),
  };
  html+=dispCfg.sections.filter(s=>!dispCfg.hidden.includes(s)).map(s=>parts[s]()).join('');
  // Sem a seção de quadros, o botão Personalizar continua acessível
  if(dispCfg.hidden.includes('panels'))html+=`<div class="panel-toolbar"><div class="tb-spacer"></div><button class="tb-btn" data-look-open="disp">Personalizar painel</button></div>`;
  main.innerHTML=html;
  main.classList.toggle('dens-compact',dispCfg.density==='compact');
  main.classList.toggle('vals-pct',dispCfg.values==='pct');
  main.classList.toggle('vals-n',dispCfg.values==='n');
  main.classList.toggle('no-anim',dispCfg.anim===false);
  updateCmpPrevBtn();
  requestAnimationFrame(()=>{
    document.querySelectorAll('.bar-fill').forEach(el=>{
      el.style.transform=`scaleX(${(parseFloat(el.dataset.pct)||0)/100})`;
    });
  });
}

// ── Obs ───────────────────────────────────────────────────────────
// Quadros no formato usado pela apresentação, biblioteca e análise
function fieldsData(panels){
  return panels.map(p=>({key:p.key,name:p.title,color:p.color,cats:p.counts.length,counts:p.counts,...(p.goal?{goal:p.goal}:{})}));
}

function buildObs(panels,total,cmp){
  const {ins,sug}=analyzeFields(fieldsData(panels),total);
  const sum=summaryHtml(panels,total,cmp);
  if(!ins.length&&!sug.length&&!sum)return'';
  const busy=aiSummary&&aiSummary.busy&&aiSummary.key===summaryKey();
  let h=`<div class="obs"><div class="obs-head"><div class="obs-icon"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#7C3AED" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4m0-4h.01"/></svg></div><span class="obs-title">Análise automática</span>${sum?`<button class="tb-btn obs-ai-btn" type="button" data-ai-summary${busy?' disabled':''} title="A IA reescreve o resumo usando só os números do painel">${busy?'Escrevendo…':'Resumo com IA'}</button>`:''}<span class="obs-badge">${total.toLocaleString('pt-BR')} registros</span></div>${sum}`;
  if(ins.length){h+=`<div class="obs-body">`;ins.forEach(i=>{h+=`<div class="obs-line">● ${i}</div>`;});h+=`</div>`;}
  if(sug.length){h+=`<div class="obs-sug"><div class="obs-sug-lbl">Sugestões de melhoria</div>`;sug.forEach(s=>{h+=`<div class="obs-sug-line">${s}</div>`;});h+=`</div>`;}
  return h+`</div>`;
}

// Observações e sugestões (HTML com <strong>) a partir dos campos
function analyzeFields(fields,total){
  const ins=[],sug=[];
  if(!fields.length||!total)return{ins,sug};
  // Metas primeiro: são o que a equipe definiu como importante
  fields.forEach(f=>{
    const g=goalStatus(f.goal,f.counts,total);
    if(!g)return;
    const what=`<strong>${esc(f.name)}</strong> — ${esc(g.label)}`;
    if(g.met)ins.push(`Meta atingida em ${what}: atual ${g.pct.toFixed(1)}%.`);
    else{
      ins.push(`Meta ${g.state==='warn'?'quase atingida':'não atingida'} em ${what}: atual ${g.pct.toFixed(1)}%.`);
      const gap=Math.abs(g.pct-f.goal.val).toFixed(1);
      sug.push(`${f.goal.op==='max'?'Reduzir':'Aumentar'} <strong>${esc(f.goal.cat)}</strong> em ${gap} p.p. para atingir a meta de ${esc(f.name)}.`);
    }
  });
  fields.forEach(f=>{
    const pf=f;
    const sorted=f.counts;
    if(!sorted.length)return;
    const top=sorted[0],bot=sorted[sorted.length-1];
    const tP=((top[1]/total)*100).toFixed(1),bP=((bot[1]/total)*100).toFixed(1),n=sorted.length;
    if(pf.key==='modulo'){ins.push(`O módulo <strong>${esc(top[0])}</strong> concentra ${tP}% dos registros (${top[1].toLocaleString('pt-BR')} entradas).`);if(+tP>50)sug.push(`Módulo <strong>${esc(top[0])}</strong> ultrapassa 50% — avaliar capacidade e redistribuição de carga.`);if(+bP<5&&n>2)sug.push(`Módulo <strong>${esc(bot[0])}</strong> com apenas ${bP}% — verificar barreiras de acesso.`);}
    if(pf.key==='origem'){ins.push(`Origem predominante: <strong>${esc(top[0])}</strong> com ${tP}% (${n} ${n>1?'origens':'origem'}).`);if(n===1)sug.push(`Canal único (<strong>${esc(top[0])}</strong>) — diversificar origens reduz dependência.`);else if(+tP>70)sug.push(`<strong>${esc(top[0])}</strong> acima de 70% — fortalecer canais alternativos.`);}
    if(pf.key==='esfera'){ins.push(`Esfera dominante: <strong>${esc(top[0])}</strong> com ${tP}% dos registros.`);if(n<3)sug.push(`Poucas esferas representadas — ampliar parcerias institucionais.`);}
    if(pf.key==='status'){
      ins.push(`Status mais frequente: <strong>${esc(top[0])}</strong> (${tP}%).`);
      const probK=['pendente','reprovado','aguardando','em analise','em análise','bloqueado','cancelado'];
      const prob=sorted.filter(([k])=>probK.some(p=>norm(k).includes(p)));
      const probN=prob.reduce((s,[,v])=>s+v,0);
      const probP=((probN/total)*100).toFixed(1);
      if(probN>0){ins.push(`${probP}% em status crítico: ${prob.map(([k])=>`<strong>${esc(k)}</strong>`).join(', ')}.`);if(+probP>20)sug.push(`${probP}% em pendência — revisar SLA e fluxo de resolução.`);}
      const okK=['aprovado','concluido','concluído','finalizado','resolvido','ativo'];
      const okN=sorted.filter(([k])=>okK.some(p=>norm(k).includes(p))).reduce((s,[,v])=>s+v,0);
      if((okN/total)*100>60)sug.push(`Alta conclusão (${((okN/total)*100).toFixed(1)}%) — documentar práticas de sucesso.`);
    }
  });
  if(total>500)sug.push(`Volume elevado (${total.toLocaleString('pt-BR')}) — considerar automação de triagem.`);
  else if(total<30)sug.push(`Amostra pequena (${total}) — ampliar coleta antes de decisões estruturais.`);
  return{ins,sug};
}

// ── APRESENTAÇÃO ─────────────────────────────────────────────────
let presSlides=[], presIdx=0;

// Dados da apresentação atual (é o que vai para a biblioteca)
function presentationData(){
  ensureLook();
  return{
    look:structuredClone(presCfg), // o visual escolhido vai junto para a biblioteca e os links
    model:activeModel.name,
    total:sheetData.length,
    fields:fieldsData(panelList()).map(f=>({...f,counts:f.counts.slice(0,100)})),
    filters:[
      ...(dateFilter?[{field:(cols.find(c=>c.index===dateFilter.index)||{}).name||'Data',value:dateFilterText()}]:[]),
      ...filters.map(f=>({field:(cols.find(c=>c.index===f.index)||{}).name||'',value:f.value})),
    ],
    ...extraAnalyses(),
    source:sourceKey(),
    summary:currentSummary(panelList(),sheetData.length,compareData()),
  };
}
// Identifica a planilha de origem (para agrupar versões na biblioteca)
function sourceKey(){
  if(sheetSource)return`gs:${sheetSource.sid}:${sheetSource.gid||''}`;
  const sheet=wb&&wb.SheetNames[activeSheetIdx]||'';
  return`file:${document.getElementById('file-lbl').textContent}|${sheet}`.slice(0,255);
}
// Versão anterior da planilha aberta (a mais recente na biblioteca, sem contar a salva agora)
let lastSavedItemId=null;
function previousVersion(){
  const key=sourceKey();
  return loadLibraryEntries().filter(e=>e.presentation&&e.presentation.source===key&&e.id!==lastSavedItemId)
    .sort((a,b)=>new Date(b.date)-new Date(a.date))[0]||null;
}
function updateCmpPrevBtn(){
  const b=document.getElementById('cmp-prev-btn');
  if(b)b.hidden=!(wb&&activeModel&&previousVersion());
}
function compareWithPrevious(){
  const prev=previousVersion();
  if(!prev)return showToast('Ainda não há uma versão anterior desta planilha na biblioteca.');
  const now={id:'agora',title:'Agora',file:document.getElementById('file-lbl').textContent,date:new Date().toISOString(),presentation:presentationData()};
  startComparison(prev,now);
}
document.getElementById('cmp-prev-btn').addEventListener('click',compareWithPrevious);
// Salva uma versão nova só se os números mudaram desde a última versão desta planilha
async function saveVersionIfChanged(){
  const data=presentationData();
  if(!data.fields.length)return false;
  const sig=p=>JSON.stringify([p.total,(p.fields||[]).map(f=>[f.name,f.counts])]);
  const last=loadLibraryEntries().filter(e=>e.presentation&&e.presentation.source===data.source).sort((a,b)=>new Date(b.date)-new Date(a.date))[0];
  if(last&&sig(last.presentation)===sig(data))return false;
  return saveToLibrary(data);
}
// Evolução e cruzamento abertos na tela (sem as contagens internas que só a tela usa)
function extraAnalyses(){
  const out={};
  if(timeCfg.open){
    const td=timelineData();
    if(td&&td.periods.length)out.timeline={...td,series:td.series.map(({counts,...s})=>s)};
  }
  if(crossCfg.open&&panelCfg.filter(p=>!p.hidden).length>=2){
    const cd=crossData();
    if(cd&&cd.rows.length){const{aIndex,bIndex,...rest}=cd;out.cross=rest;}
  }
  return out;
}

function presBrand(){
  return `<div class="pres-brand">
    <svg width="28" height="28" viewBox="0 0 32 32" fill="none"><defs><linearGradient id="plg" x1="26" y1="4" x2="6" y2="26" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#1D8CD8"/><stop offset="50%" stop-color="#4F4BDF"/><stop offset="100%" stop-color="#6A2FD8"/></linearGradient></defs><path d="M19.5 25H14A10 10 0 0 1 14 5H20A5 5 0 0 1 25 10V19.5" stroke="url(#plg)" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><circle cx="25" cy="25.2" r="2.6" fill="#4DB6EA"/></svg>
    <span class="pres-brand-name">acredite<span>.</span>se</span>
  </div>`;
}

function filtersText(list){
  return (list||[]).map(f=>`${esc(f.field)} = ${esc(f.value)}`).join(' · ');
}

// Personalização da apresentação em uso (null nas comparações, que usam o visual padrão)
let presLook=null;
function lookFrom(data){
  const l=data&&data.look||{};
  const L={...structuredClone(PRES_DEFAULT),...l,slides:{...PRES_DEFAULT.slides,...(l.slides||{})},hiddenFields:Array.isArray(l.hiddenFields)?l.hiddenFields:[]};
  // Itens da biblioteca e links compartilhados: só valores conhecidos (a cor vai para um style)
  if(!/^#[0-9a-fA-F]{6}$/.test(L.accent||''))L.accent='';
  if(!['cards','bars','donut'].includes(L.chart))L.chart='cards';
  if(![5,8,12].includes(+L.perSlide))L.perSlide=8;
  if(!['both','pct','n'].includes(L.values))L.values='both';
  if(![0,5,10,20].includes(+L.auto))L.auto=0;
  if(!['carry','point','draw','drop','spotlight','mix'].includes(L.mascotStyle))L.mascotStyle='carry';
  return L;
}
// Valor de uma categoria conforme a escolha: percentual, quantidade ou os dois
function presVal(L,v,total){
  const pct=total?((v/total)*100).toFixed(1):'0';
  const n=v.toLocaleString('pt-BR');
  if(L.values==='n')return{main:n,sub:'registros'};
  if(L.values==='pct')return{main:`${pct}%`,sub:''};
  return{main:`${pct}%`,sub:`${n} registros`};
}
// Rosca em SVG para os slides (cores fixas em tons da cor do campo)
function presDonut(rows,color,total){
  const sum=rows.reduce((s,[,v])=>s+v,0)||1,R=70,C=2*Math.PI*R;let off=0;
  const arcs=rows.map(([k,v],i)=>{
    const len=v/sum*C;
    const a=`<circle r="${R}" cx="90" cy="90" fill="none" stroke="color-mix(in srgb,${color} ${Math.max(28,100-i*12)}%,#fff)" stroke-width="30" stroke-dasharray="${len.toFixed(2)} ${(C-len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 90 90)"><title>${esc(k)}</title></circle>`;
    off+=len;return a;
  }).join('');
  const top=rows[0];
  return `<svg viewBox="0 0 180 180" class="pres-donut" role="img" aria-label="Distribuição">${arcs}<text x="90" y="88" text-anchor="middle" class="donut-pct">${total?(top[1]/total*100).toFixed(1):0}%</text><text x="90" y="108" text-anchor="middle" class="donut-lbl">${esc(top[0].length>16?top[0].slice(0,15)+'…':top[0])}</text></svg>`;
}

function startPresentation(data=presentationData(),date=new Date(),title=''){
  const total=data.total;
  const L=lookFrom(data);
  presLook=L;
  const fields=data.fields.filter(f=>f.counts.length&&!L.hiddenFields.includes(f.key||f.name));
  if(!data.fields.some(f=>f.counts.length)&&!total){showToast('Carregue uma planilha primeiro');return;}

  const coverTitle=L.title||title;
  const meta=[coverTitle&&!L.title?`<strong>${esc(coverTitle)}</strong>`:'',`Modelo ${esc(data.model)}`,date.toLocaleDateString('pt-BR'),
    data.filters&&data.filters.length?`Filtro: ${filtersText(data.filters)}`:''].filter(Boolean).join('<br>');
  presSlides=[];

  // Slide de abertura: visão geral
  if(L.slides.cover)presSlides.push(()=>`
      <div class="pres-header">
        ${L.logo?presBrand():'<span></span>'}
        <div class="pres-meta">${meta}</div>
      </div>
      ${L.title?`<div class="pres-cover-title">${esc(L.title)}</div>`:''}
      ${L.subtitle?`<div class="pres-cover-sub">${esc(L.subtitle)}</div>`:''}
      <div class="pres-kpi">${total.toLocaleString('pt-BR')}</div>
      <div class="pres-kpi-lbl">Registros analisados</div>
      <div class="pres-panels">
        ${fields.map(f=>{
          const top=f.counts[0],val=presVal(L,top[1],total);
          return `<div class="pres-panel" style="--pc:${f.color}">
            <div class="pres-p-name">${esc(f.name)}</div>
            <div style="font-size:22px;font-weight:800;color:${f.color};letter-spacing:-.03em">${val.main}</div>
            <div style="font-size:11px;color:var(--mid);margin-top:2px">${esc(top[0])}</div>
          </div>`;
        }).join('')}
      </div>`);

  // Um slide por campo, no gráfico escolhido
  if(L.slides.fields)fields.forEach(f=>{
    presSlides.push(()=>{
      const rows=f.counts.slice(0,L.perSlide);
      const pctOf=v=>total?((v/total)*100).toFixed(1):'0';
      let body;
      if(L.chart==='bars'){
        body=`<div class="pres-hbars">${rows.map(([k,v])=>{const val=presVal(L,v,total);return `<div class="pres-hbar">
          <div class="pres-hbar-k" title="${esc(k)}">${esc(k)}</div>
          <div class="pres-bar-track"><div class="pres-bar-fill" data-pct="${pctOf(v)}" style="background:${f.color}"></div></div>
          <div class="pres-hbar-v" style="color:${f.color}">${val.main}${val.sub?`<small>${val.sub}</small>`:''}</div></div>`;}).join('')}</div>`;
      }else if(L.chart==='donut'){
        body=`<div class="pres-donut-wrap">${presDonut(rows,f.color,total)}<div class="pres-donut-legend">${rows.map(([k,v],i)=>{const val=presVal(L,v,total);return `<div class="pres-lg-row"><span class="cat-dot" style="background:color-mix(in srgb,${f.color} ${Math.max(28,100-i*12)}%,#fff)"></span><span class="pres-lg-k">${esc(k)}</span><b>${val.main}</b>${val.sub?`<small>${val.sub}</small>`:''}</div>`;}).join('')}</div></div>`;
      }else{
        body=`<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));gap:12px">
          ${rows.map(([k,v])=>{
            const val=presVal(L,v,total);
            return `<div class="pres-panel" style="--pc:${f.color}">
              <div style="font-size:20px;font-weight:800;color:${f.color};letter-spacing:-.02em">${val.main}</div>
              <div style="font-size:13px;font-weight:600;color:var(--ink);margin:3px 0">${esc(k)}</div>
              ${val.sub?`<div style="font-size:10px;color:var(--muted)">${val.sub}</div>`:''}
              <div class="pres-bar-track" style="margin-top:10px"><div class="pres-bar-fill" data-pct="${pctOf(v)}" style="background:${f.color}"></div></div>
            </div>`;
          }).join('')}
        </div>`;
      }
      const more=f.counts.length-rows.length;
      return `
        <div class="pres-header">
          <div style="font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:${f.color}">${esc(f.name)}</div>
          <div class="pres-meta">${f.cats} ${f.cats===1?'categoria':'categorias'} · ${total.toLocaleString('pt-BR')} registros</div>
        </div>
        ${(g=>g?`<div class="goal goal-${g.state}" style="margin:-24px 0 20px;display:inline-flex"><span class="goal-dot"></span>${esc(g.text)} — ${g.word}</div>`:'')(goalStatus(f.goal,f.counts,total))}
        ${body}
        ${more>0?`<div class="pres-more">+${more} ${more===1?'categoria':'categorias'} não mostradas</div>`:''}`;
    });
  });

  // Evolução no tempo e cruzamento (quando estavam abertos ao salvar/apresentar)
  const tl=L.slides.time?data.timeline:null;
  if(tl&&tl.periods&&tl.periods.length){
    presSlides.push(()=>`
      <div class="pres-header">
        <div class="pres-sec-title" style="color:var(--accent)">Evolução no tempo</div>
        <div class="pres-meta">${tl.series.length?`% de ${esc(tl.by)}`:'Registros'} por ${GRAN_NAME[tl.gran]||'período'} · ${esc(tl.title)}</div>
      </div>
      <div class="pres-chart">${timeSvg(tl)}</div>`);
  }
  const cr=L.slides.cross?data.cross:null;
  if(cr&&cr.rows&&cr.rows.length){
    presSlides.push(()=>`
      <div class="pres-header">
        <div class="pres-sec-title" style="color:var(--accent)">Cruzamento</div>
        <div class="pres-meta">${esc(cr.a)} × ${esc(cr.b)} · ${cr.mode==='row'?'% da linha':'quantidade'}</div>
      </div>
      ${crossTableHtml(cr,false)}`);
  }

  // Slide final: análise automática
  const {ins,sug}=L.slides.obs?analyzeFields(fields,total):{ins:[],sug:[]};
  if(ins.length||sug.length){
    presSlides.push(()=>`
      <div class="pres-header">
        <div class="pres-sec-title" style="color:var(--accent)">Análise automática</div>
        <div class="pres-meta">${total.toLocaleString('pt-BR')} registros</div>
      </div>
      ${ins.length?`<div class="pres-obs-lbl">Observações</div><div class="pres-obs">${ins.map(i=>`<div class="obs-line">● ${i}</div>`).join('')}</div>`:''}
      ${sug.length?`<div class="pres-obs-lbl" style="color:var(--cyan)">Sugestões de melhoria</div><div class="pres-obs">${sug.map(s=>`<div class="obs-sug-line">${s}</div>`).join('')}</div>`:''}`);
  }

  if(!presSlides.length){showToast('Nenhum slide escolhido. Abra Personalizar → Apresentação.');return;}
  openSlides();
}

let presAutoTimer=null;
function presAutoStop(){clearTimeout(presAutoTimer);presAutoTimer=null;}
function openSlides(){
  const L=presLook||{};
  presIdx=0;
  // Tema escolhido na personalização vale para esta apresentação; "" mantém o botão de tema
  if(L.theme==='dark')presDark=true;else if(L.theme==='light')presDark=false;
  presApplyTheme();
  const slide=document.getElementById('pres-slide');
  // Cor de destaque: títulos de seção (--accent) e o número grande da abertura (--grad)
  ['--accent','--grad'].forEach(v=>{if(L.accent)slide.style.setProperty(v,L.accent);else slide.style.removeProperty(v);});
  renderPresSlide();
  document.getElementById('presentation-overlay').classList.add('show');
  speedBarOn(L.mascot!==false); // o mascote entra em cada slide (renderPresSlide)
  presAutoStop(); // o avanço automático é agendado a cada slide (renderPresSlide)
}
// Avanço automático: espera a Cápsula terminar de montar o slide e então conta o tempo escolhido
let presAutoSeq=0;
function presAutoSchedule(mascotDone){
  presAutoStop();
  const L=presLook||{};
  if(!(+L.auto>0)||presIdx>=presSlides.length-1)return;
  const run=++presAutoSeq,idx=presIdx;
  Promise.resolve(mascotDone).then(()=>{
    if(run!==presAutoSeq||idx!==presIdx)return;
    presAutoTimer=setTimeout(()=>{
      if(run!==presAutoSeq||idx!==presIdx||!document.getElementById('presentation-overlay').classList.contains('show'))return;
      presIdx++;renderPresSlide();
    },+L.auto*1000);
  });
}
// Modo escuro: fica ligado enquanto a pessoa não desligar (vale para todas as apresentações)
let presDark=false;
function presApplyTheme(){
  document.getElementById('pres-slide').classList.toggle('pres-dark',presDark);
  document.getElementById('pres-theme-btn').setAttribute('aria-pressed',String(presDark));
}
document.getElementById('pres-theme-btn').addEventListener('click',()=>{presDark=!presDark;presApplyTheme();});

// ── Comparação entre duas apresentações da biblioteca ─────────────
function sameField(a,b){return a.key&&b.key?a.key===b.key:norm(a.name)===norm(b.name);}
function pctIn(f,total,k){const c=f.counts.find(([x])=>x===k);return total&&c?c[1]/total*100:0;}
function deltaHtml(d){
  if(Math.abs(d)<0.05)return `<span class="cmp-eq">= 0.0 p.p.</span>`;
  return d>0?`<span class="cmp-up">▲ ${d.toFixed(1)} p.p.</span>`:`<span class="cmp-down">▼ ${Math.abs(d).toFixed(1)} p.p.</span>`;
}

// a = mais antiga, b = mais recente (itens da biblioteca)
function startComparison(a,b){
  presLook=null; // comparação usa o visual padrão
  const pa=a.presentation,pb=b.presentation,ta=pa.total,tb=pb.total;
  const pairs=pb.fields.map(fb=>[pa.fields.find(fa=>sameField(fa,fb)),fb]).filter(([fa,fb])=>fa&&fb.counts.length);
  if(!pairs.length){showToast('As duas apresentações não têm campos em comum.');return;}

  const label=e=>e.title||e.file;
  const day=e=>new Date(e.date).toLocaleDateString('pt-BR');
  const keysOf=(fa,fb)=>[...new Set([...fa.counts.map(c=>c[0]),...fb.counts.map(c=>c[0])])];
  const changes=[];
  pairs.forEach(([fa,fb])=>keysOf(fa,fb).forEach(k=>{
    const pA=pctIn(fa,ta,k),pB=pctIn(fb,tb,k);
    changes.push({f:fb,k,pA,pB,d:pB-pA});
  }));
  const top=changes.filter(c=>Math.abs(c.d)>=0.05).sort((x,y)=>Math.abs(y.d)-Math.abs(x.d)).slice(0,6);
  const totalDelta=ta?((tb-ta)/ta*100):0;
  const side=(tag,e,t)=>`<div class="cmp-side"><div class="cmp-side-lbl">${tag}</div><div class="cmp-side-title" title="${esc(label(e))}">${esc(label(e))}</div><div class="cmp-side-date">${day(e)}${e.presentation.filters&&e.presentation.filters.length?' · Filtro: '+filtersText(e.presentation.filters):''}</div><div class="cmp-side-num">${t.toLocaleString('pt-BR')}</div><div class="cmp-side-date">registros</div></div>`;

  presSlides=[];
  presSlides.push(()=>`
    <div class="pres-header">${presBrand()}<div class="pres-meta"><strong>Comparação</strong><br>${day(a)} → ${day(b)}</div></div>
    <div class="cmp-head">
      ${side('Antes',a,ta)}
      <div class="cmp-arrow">${ta?(totalDelta>=0?`<span class="cmp-up">▲ ${totalDelta.toFixed(1)}%</span>`:`<span class="cmp-down">▼ ${Math.abs(totalDelta).toFixed(1)}%</span>`):'→'}</div>
      ${side('Depois',b,tb)}
    </div>
    <div class="pres-obs-lbl">Principais mudanças</div>
    <div class="cmp-list">${top.length?top.map(c=>`
      <div class="cmp-row">
        <div class="cmp-k"><small style="color:${c.f.color}">${esc(c.f.name)}</small>${esc(c.k)}</div>
        <div class="cmp-txt">${c.pA.toFixed(1)}% → ${c.pB.toFixed(1)}%</div>
        <div class="cmp-d">${deltaHtml(c.d)}</div>
      </div>`).join(''):'<div class="cmp-row"><div class="cmp-k">Nenhuma mudança na distribuição.</div></div>'}
    </div>`);

  pairs.forEach(([fa,fb])=>{
    const rows=keysOf(fa,fb).map(k=>({k,pA:pctIn(fa,ta,k),pB:pctIn(fb,tb,k)}))
      .sort((x,y)=>Math.max(y.pA,y.pB)-Math.max(x.pA,x.pB)).slice(0,8);
    presSlides.push(()=>`
      <div class="pres-header">
        <div class="pres-sec-title" style="color:${fb.color}">${esc(fb.name)}</div>
        <div class="pres-meta"><span class="cmp-key cmp-key-a"></span>${day(a)} &nbsp; <span class="cmp-key" style="background:${fb.color}"></span>${day(b)}</div>
      </div>
      <div class="cmp-list">${rows.map(r=>`
        <div class="cmp-row">
          <div class="cmp-k" title="${esc(r.k)}">${esc(r.k)}</div>
          <div class="cmp-bars">
            <div class="cmp-bar"><div class="pres-bar-track"><div class="pres-bar-fill" data-pct="${r.pA.toFixed(1)}" style="background:#9BA5C9"></div></div><span>${r.pA.toFixed(1)}%</span></div>
            <div class="cmp-bar"><div class="pres-bar-track"><div class="pres-bar-fill" data-pct="${r.pB.toFixed(1)}" style="background:${fb.color}"></div></div><span>${r.pB.toFixed(1)}%</span></div>
          </div>
          <div class="cmp-d">${deltaHtml(r.pB-r.pA)}</div>
        </div>`).join('')}
      </div>`);
  });

  openSlides();
}

function renderPresSlide(){
  presMascotStop();
  const content=document.getElementById('pres-content');
  content.innerHTML=presSlides[presIdx]();
  document.getElementById('pres-indicator').textContent=`${presIdx+1} / ${presSlides.length}`;
  document.getElementById('pres-prev').disabled=presIdx===0;
  document.getElementById('pres-next').disabled=presIdx===presSlides.length-1;
  requestAnimationFrame(()=>{
    document.querySelectorAll('.pres-bar-fill').forEach(el=>{
      el.style.transform=`scaleX(${(parseFloat(el.dataset.pct)||0)/100})`;
    });
  });
  // A Cápsula monta cada slide (não só a abertura), a menos que tenha sido desligada em Personalizar
  let mascotDone=null;
  if(!presLook||presLook.mascot!==false){
    const idx=presIdx;
    mascotDone=new Promise(res=>setTimeout(()=>{
      if(presIdx===idx&&document.getElementById('presentation-overlay').classList.contains('show'))presMascotRun().then(res,res);
      else res();
    },380));
  }
  presAutoSchedule(mascotDone);
}

let presReadOnly=false; // true quando aberto por link compartilhado (não fecha)
document.getElementById('pres-close-btn').addEventListener('click',()=>{
  if(presReadOnly)return;
  presMascotStop();
  presAutoStop();
  speedBarOn(false);
  document.getElementById('presentation-overlay').classList.remove('show');
  if(document.fullscreenElement===document.getElementById('presentation-overlay'))document.exitFullscreen().catch(()=>{});
});
// Tela cheia do navegador: só quando a pessoa pede (botão ou tecla F)
function presFsToggle(){
  const ov=document.getElementById('presentation-overlay');
  if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
  else if(ov.requestFullscreen)ov.requestFullscreen().catch(()=>{});
}
document.getElementById('pres-fs-btn').addEventListener('click',presFsToggle);
document.addEventListener('fullscreenchange',()=>{
  const on=document.fullscreenElement===document.getElementById('presentation-overlay'),b=document.getElementById('pres-fs-btn');
  b.setAttribute('aria-pressed',String(on));
  b.title=b.ariaLabel=on?'Sair da tela cheia (F)':'Tela cheia (F)';
});
document.getElementById('pres-prev').addEventListener('click',()=>{if(presIdx>0){presIdx--;renderPresSlide();}});
document.getElementById('pres-next').addEventListener('click',()=>{if(presIdx<presSlides.length-1){presIdx++;renderPresSlide();}});
document.addEventListener('keydown',e=>{
  if(!document.getElementById('presentation-overlay').classList.contains('show'))return;
  if(e.key==='ArrowRight'||e.key==='ArrowDown')document.getElementById('pres-next').click();
  if(e.key==='ArrowLeft'||e.key==='ArrowUp')document.getElementById('pres-prev').click();
  if(e.key==='f'||e.key==='F')presFsToggle();
  if(e.key==='Escape'&&!presReadOnly)document.getElementById('pres-close-btn').click();
});

// ── CRIAR MODELO ──────────────────────────────────────────────────
const SWATCH_COLORS=['#7C3AED','#2563EB','#059669','#06B6D4','#DB2777','#D97706','#DC2626','#0891B2','#4F46E5','#16A34A','#EA580C','#BE185D'];
let crDetectedCols=[], crSelected=[];

function showCreateScreen(modelToEdit=null){
  editingModelId = modelToEdit ? modelToEdit.id : null;
  document.getElementById('upload-screen').style.display='none';
  document.getElementById('dashboard-screen').style.display='none';
  document.getElementById('create-screen').style.display='flex';
  crDetectedCols=[];crSelected=[];crFilter='all';
  document.getElementById('cr-file-ok').classList.remove('show');
  document.getElementById('cr-step2').style.display='none';
  document.getElementById('cr-fields-list').innerHTML='';
  document.getElementById('cr-priority-list').innerHTML='<div class="cr-empty-prio">Selecione campos à esquerda</div>';
  document.getElementById('cr-prio-count').textContent='0 selecionados';
  document.getElementById('cr-preview-card').style.display='none';
  document.getElementById('cr-model-name').value='';
  document.getElementById('cr-save-btn').disabled=true;
  document.getElementById('cr-file-input').value='';
  document.querySelectorAll('.cr-filter-btn').forEach(b=>b.classList.toggle('on',b.dataset.filter==='all'));

  // Se estamos editando, pré-preenche nome e campos
  if(modelToEdit){
    document.getElementById('cr-screen-title').textContent='Editar modelo';
    document.getElementById('cr-save-btn').textContent='Salvar alterações';
    document.getElementById('cr-edit-hint').style.display='block';
    document.getElementById('cr-model-name').value=modelToEdit.name;
    // Carrega campos existentes sem precisar de nova planilha
    crSelected = modelToEdit.fields.map((f,i)=>({
      name: f.label||f.key,
      label: f.label||f.key,
      color: f.color||SWATCH_COLORS[i%SWATCH_COLORS.length],
      index: i,
    }));
    // Cria crDetectedCols sintéticos a partir dos campos do modelo
    crDetectedCols = modelToEdit.fields.map((f,i)=>({
      name: f.label||f.key,
      index: i,
      type: 'categorical',
      cats: [],
      values: [],
      suggested: true,
    }));
    document.getElementById('cr-step2').style.display='block';
    document.getElementById('cr-file-count').textContent=`${modelToEdit.fields.length} campos carregados`;
    document.getElementById('cr-file-ok').classList.add('show');
    document.getElementById('cr-file-name').textContent='Campos do modelo original';
    renderCrFields();renderCrPrioList();
    document.getElementById('cr-save-btn').disabled=!modelToEdit.name.trim();
  } else {
    document.getElementById('cr-screen-title').textContent='Criar novo modelo';
    document.getElementById('cr-save-btn').textContent='Salvar modelo';
    document.getElementById('cr-edit-hint').style.display='none';
  }
}

document.getElementById('open-create-btn2').addEventListener('click',e=>{e.preventDefault();showCreateScreen();});
document.getElementById('cr-back-btn').addEventListener('click',()=>{
  editingModelId=null;
  document.getElementById('create-screen').style.display='none';
  document.getElementById('upload-screen').style.display='flex';
});

// Filter buttons
document.getElementById('cr-fields-filter').addEventListener('click',e=>{
  const btn=e.target.closest('.cr-filter-btn');
  if(!btn)return;
  crFilter=btn.dataset.filter;
  document.querySelectorAll('.cr-filter-btn').forEach(b=>b.classList.toggle('on',b===btn));
  renderCrFields();
});

// Drop zone create
const crDrop=document.getElementById('cr-drop'),crFi=document.getElementById('cr-file-input');
crDrop.addEventListener('dragover',e=>{e.preventDefault();crDrop.classList.add('over');});
crDrop.addEventListener('dragleave',()=>crDrop.classList.remove('over'));
crDrop.addEventListener('drop',e=>{e.preventDefault();crDrop.classList.remove('over');if(e.dataTransfer.files[0])handleCrFile(e.dataTransfer.files[0]);});
crFi.addEventListener('change',e=>{if(e.target.files[0])handleCrFile(e.target.files[0]);});

function handleCrFile(file){
  document.getElementById('cr-file-name').textContent=file.name;
  document.getElementById('cr-file-count').textContent='Lendo…';
  document.getElementById('cr-file-ok').classList.add('show');
  const r=new FileReader();
  r.onload=e=>{
    try{
      const twb=XLSX.read(e.target.result,{type:file.name.toLowerCase().endsWith('.csv')?'string':'array'});
      analyzeCrSheet(XLSX.utils.sheet_to_json(twb.Sheets[twb.SheetNames[0]],{header:1,defval:''}));
    }catch(err){document.getElementById('cr-file-count').textContent='Erro ao ler';}
  };
  file.name.toLowerCase().endsWith('.csv')?r.readAsText(file):r.readAsArrayBuffer(file);
}

function analyzeCrSheet(raw){
  if(!raw||raw.length<2){document.getElementById('cr-file-count').textContent='Arquivo sem dados';return;}
  function tR(row){const f=row.filter(c=>String(c).trim());if(!f.length)return 0;return f.filter(c=>isNaN(parseFloat(c))||!isFinite(c)).length/f.length;}
  function fR(row){return row.filter(c=>String(c).trim()).length/Math.max(row.length,1);}
  let hIdx=0;
  for(let r=0;r<Math.min(raw.length,10);r++){if(fR(raw[r])>=0.4&&tR(raw[r])>=0.6){hIdx=r;break;}}
  let legIdx=-1;
  const ni=hIdx+1;
  if(ni<raw.length){
    const nr=raw[ni];
    const aT=tR(nr)>=0.8;
    const aL=nr.filter(c=>String(c).trim()).reduce((s,c)=>s+String(c).trim().length,0)/Math.max(nr.filter(c=>String(c).trim()).length,1);
    const aN=(ni+1)<raw.length&&raw[ni+1].some(c=>!isNaN(parseFloat(c))&&isFinite(c));
    if(aT&&(aN||aL>8))legIdx=ni;
  }
  const hRow=raw[hIdx];
  const used={};
  const headers=hRow.map((h,i)=>{
    let name=String(h||'').trim();
    const gen=!name||(name.length<=2&&/^[A-Za-z0-9]+$/.test(name));
    if(legIdx>=0){const leg=String(raw[legIdx][i]||'').trim();if(leg&&(gen||!name))name=leg;}
    if(!name)name=`Campo ${col26(i)}`;
    if(used[name]!==undefined){used[name]++;return `${name} (${used[name]})`;}
    used[name]=1;return name;
  });
  const ds=legIdx>=0?legIdx+1:hIdx+1;
  const data=raw.slice(ds).filter(r=>r.some(c=>c!==''));
  crDetectedCols=headers.map((name,i)=>{
    const vals=data.map(r=>r[i]).filter(v=>v!==''&&v!==null&&v!==undefined);
    const type=inferType(vals);
    const cats=type==='categorical'?Object.entries(tally(vals)).sort((a,b)=>b[1]-a[1]):[];
    const suggested=type==='categorical'&&cats.length>=2&&cats.length<=25;
    return{name,index:i,type,cats,values:vals,suggested};
  }).filter(c=>c.type!=='empty');
  const total=data.length;
  document.getElementById('cr-file-count').textContent=`${total.toLocaleString('pt-BR')} registros · ${crDetectedCols.length} campos`;
  crSelected=[];
  crDetectedCols.filter(c=>c.suggested).slice(0,4).forEach((c,i)=>{
    crSelected.push({name:c.name,label:c.name,color:SWATCH_COLORS[i%SWATCH_COLORS.length],index:c.index});
  });
  renderCrFields();renderCrPrioList();updateCrSaveBtn();
  document.getElementById('cr-step2').style.display='block';
}

function renderCrFields(){
  const el=document.getElementById('cr-fields-list');el.innerHTML='';
  let list=[...crDetectedCols].sort((a,b)=>(a.suggested?0:1)-(b.suggested?0:1)||a.index-b.index);
  if(crFilter==='suggested')list=list.filter(c=>c.suggested);
  if(crFilter==='selected')list=list.filter(c=>crSelected.find(s=>s.index===c.index));
  if(!list.length){el.innerHTML='<div style="font-size:12px;color:var(--muted);padding:16px 8px;text-align:center">Nenhum campo nesta categoria</div>';return;}
  list.forEach(col=>{
    const sel=crSelected.find(s=>s.index===col.index);
    const card=document.createElement('div');
    card.className='cr-field-card'+(col.suggested?' prio-field':'')+(sel?' selected':'');
    const typeLabel=col.type==='categorical'?'cat':col.type==='numeric'?'num':'txt';
    const sample=col.type==='categorical'?col.cats.slice(0,3).map(([k])=>k).join(', '):(col.values.slice(0,2).join(', ')||'—');
    const catChips=col.type==='categorical'?`<div class="cf-cats">${col.cats.slice(0,5).map(([k,v])=>`<span class="cf-cat-chip">${esc(k)} · ${v}</span>`).join('')}${col.cats.length>5?`<span class="cf-cat-chip">+${col.cats.length-5}</span>`:''}</div>`:'';
    card.innerHTML=`
      <div class="cf-check"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg></div>
      <div class="cf-info">
        <div class="cf-name" title="${esc(col.name)}">${esc(col.name)}</div>
        <div class="cf-meta">${col.values.length.toLocaleString('pt-BR')} valores${col.type==='categorical'?' · '+col.cats.length+' categorias':''}</div>
        ${catChips}
      </div>
      <span class="cf-badge ${col.type==='categorical'?col.suggested?'prio':'cat':''}">${col.suggested?'✦':typeLabel}${col.type==='categorical'?' '+col.cats.length:''}</span>
    `;
    card.addEventListener('click',()=>toggleCrField(col));
    el.appendChild(card);
  });
}

function toggleCrField(col){
  const idx=crSelected.findIndex(s=>s.index===col.index);
  if(idx>=0){crSelected.splice(idx,1);}
  else{
    if(crSelected.length>=6)crSelected.pop();
    crSelected.push({name:col.name,label:col.name,color:SWATCH_COLORS[crSelected.length%SWATCH_COLORS.length],index:col.index});
  }
  renderCrFields();renderCrPrioList();updateCrSaveBtn();
}

function renderCrPrioList(){
  const el=document.getElementById('cr-priority-list');
  document.getElementById('cr-prio-count').textContent=`${crSelected.length} selecionado${crSelected.length!==1?'s':''}`;
  if(!crSelected.length){
    el.innerHTML='<div class="cr-empty-prio">Selecione campos à esquerda</div>';
    document.getElementById('cr-preview-card').style.display='none';
    return;
  }
  el.innerHTML='';
  crSelected.forEach((s,i)=>{
    const item=document.createElement('div');
    item.className='cr-prio-item';
    const swatches=SWATCH_COLORS.map(c=>`<span class="csw${c===s.color?' chosen':''}" data-color="${c}" style="background:${c}" title="${c}"></span>`).join('');
    item.innerHTML=`
      <div class="cr-prio-top">
        <div class="cr-prio-dot" style="background:${s.color}"></div>
        <div class="cr-prio-orig">${esc(s.name)}</div>
        <button class="cr-prio-del" title="Remover">×</button>
      </div>
      <div class="cr-prio-label-row">
        <span class="cr-prio-label-lbl">Rótulo</span>
        <input class="cr-prio-label-input" type="text" value="${esc(s.label)}" maxlength="24" placeholder="${esc(s.name)}">
      </div>
      <div class="color-swatch-bar">${swatches}</div>
    `;
    item.querySelectorAll('.csw').forEach(sw=>{
      sw.addEventListener('click',e=>{e.stopPropagation();crSelected[i].color=sw.dataset.color;renderCrPrioList();renderCrFields();renderCrPreview();});
    });
    item.querySelector('.cr-prio-label-input').addEventListener('input',e=>{
      crSelected[i].label=e.target.value||crSelected[i].name;renderCrPreview();
    });
    item.querySelector('.cr-prio-del').addEventListener('click',e=>{
      e.stopPropagation();crSelected.splice(i,1);renderCrFields();renderCrPrioList();renderCrPreview();updateCrSaveBtn();
    });
    el.appendChild(item);
  });
  renderCrPreview();
}

function renderCrPreview(){
  const card=document.getElementById('cr-preview-card'),el=document.getElementById('cr-preview-content');
  if(!crSelected.length){card.style.display='none';return;}
  card.style.display='block';
  const name=document.getElementById('cr-model-name').value.trim()||'Novo modelo';
  el.innerHTML=`<div style="font-size:11px;font-weight:700;color:var(--ink);margin-bottom:10px">${esc(name)}</div>${crSelected.map(s=>`<div class="cr-preview-row"><div class="cr-preview-strip" style="height:32px;background:${s.color}"></div><div><div class="cr-preview-txt">${esc(s.label||s.name)}</div><div style="font-size:9px;color:var(--muted);margin-top:1px">${esc(s.name)}</div></div></div>`).join('')}`;
}

function updateCrSaveBtn(){
  document.getElementById('cr-save-btn').disabled=!document.getElementById('cr-model-name').value.trim().length||!crSelected.length;
}
document.getElementById('cr-model-name').addEventListener('input',()=>{updateCrSaveBtn();renderCrPreview();});

document.getElementById('cr-save-btn').addEventListener('click',()=>{
  const name=document.getElementById('cr-model-name').value.trim();
  if(!name||!crSelected.length)return;
  const fields=crSelected.map(s=>({key:norm(s.name),label:s.label||s.name,color:s.color}));
  const desc=crSelected.map(s=>s.label||s.name).join(', ');

  if(editingModelId){
    // Modo edição — atualiza modelo existente
    const idx=MODELS.findIndex(m=>m.id===editingModelId);
    if(idx>=0){
      // Mantém as metas dos campos que continuam no modelo
      const kept=fields.map(f=>{const old=(MODELS[idx].fields||[]).find(o=>o.key===f.key);return old&&old.goal?{...f,goal:old.goal}:f;});
      MODELS[idx]={...MODELS[idx], name, desc, fields:kept, edited:true};
      if(activeModel&&activeModel.id===editingModelId)activeModel=MODELS[idx];
    }
    if(idx>=0&&MODELS[idx].team)teamSaveModel(MODELS[idx]).then(()=>buildModelGrid());
    else saveCustomModels();
    editingModelId=null;
    document.getElementById('create-screen').style.display='none';
    document.getElementById('upload-screen').style.display='flex';
    buildModelGrid();
    showToast(`Modelo "${name}" atualizado!`);
  } else {
    // Modo criação — novo modelo
    const newModel={
      id:'custom_'+Date.now(), name, available:true,
      desc, fields, sample:null
    };
    // Remove placeholder models (m2, m3) before adding the new one
    const placeholderIds=['m2','m3'];
    placeholderIds.forEach(pid=>{const idx=MODELS.findIndex(m=>m.id===pid);if(idx>=0)MODELS.splice(idx,1);});
    MODELS.push(newModel);activeModel=newModel;
    saveCustomModels();
    document.getElementById('create-screen').style.display='none';
    document.getElementById('upload-screen').style.display='flex';
    buildModelGrid();
    showToast(`Modelo "${name}" criado!`);
  }
});

// ── Toast ─────────────────────────────────────────────────────────
// Avisos empilham de baixo para cima (antes ficavam um por cima do outro, ilegíveis)
function showToast(msg){
  let stack=document.getElementById('toast-stack');
  if(!stack){
    stack=document.createElement('div');
    stack.id='toast-stack';stack.className='toast-stack';
    stack.setAttribute('role','status');stack.setAttribute('aria-live','polite');
    document.body.appendChild(stack);
  }
  // O mesmo aviso repetido não aparece duas vezes ao mesmo tempo
  if([...stack.children].some(c=>c.textContent===msg&&!c.classList.contains('out')))return;
  const t=document.createElement('div');
  t.className='toast';t.textContent=msg;
  stack.appendChild(t);
  while(stack.children.length>3)stack.firstElementChild.remove();
  setTimeout(()=>{t.classList.add('out');setTimeout(()=>t.remove(),250);},2800);
}

// ── Google Sheets: busca, atualização e recentes ──────────────────
let sheetSource=null; // {sid,gid,name} quando a planilha aberta veio do Google Sheets
// Exportação CSV: devolve a aba exatamente como aparece (com cabeçalho e sem colunas vazias).
// O endpoint gviz perdia os títulos das colunas, criava colunas fantasmas e apagava valores
// de colunas com números e textos misturados.
async function fetchGoogleSheet(sid,gid){
  const resp=await fetch(`https://docs.google.com/spreadsheets/d/${sid}/export?format=csv${gid?'&gid='+gid:''}`);
  if(!resp.ok)throw new Error(`HTTP ${resp.status}`);
  // Planilha privada: o Google responde com a página de login em vez do CSV
  if((resp.headers.get('content-type')||'').includes('text/html'))throw new Error('HTTP 403');
  const text=await resp.text();
  if(!text.trim())throw new Error('sem dados');
  // raw: lê como texto (datas dd/mm/aaaa no padrão brasileiro, igual ao upload de CSV)
  const csvBook=XLSX.read(text,{type:'string',raw:true});
  const sheet=csvBook.Sheets[csvBook.SheetNames[0]];
  if(!sheet['!ref'])throw new Error('sem dados');
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,sheet,'Google Sheets');
  // Nome do arquivo, se o Google o expuser (ex.: "Planilha - Aba1.csv")
  let name='';
  const cd=resp.headers.get('content-disposition')||'';
  const m=cd.match(/filename\*=UTF-8''([^;]+)/i)||cd.match(/filename="([^"]+)"/i);
  if(m){try{name=decodeURIComponent(m[1]);}catch(e){name=m[1];}name=name.replace(/\.csv$/i,'');}
  return{book,name};
}
function gsErrorMessage(err){
  if(err.message.includes('HTTP 403')||err.message.includes('HTTP 401'))
    return'Acesso negado. Certifique-se que a planilha está pública: Compartilhar → "Qualquer pessoa com o link".';
  if(err.message.includes('HTTP 404')||err.message.includes('HTTP 400'))return'Planilha ou aba não encontrada. Verifique o link.';
  if(err.message.includes('sem dados'))return'A aba está vazia ou sem dados legíveis.';
  // Planilha privada também cai aqui: o Google redireciona para o login, que o navegador bloqueia
  if(err.name==='TypeError')return'Não foi possível acessar a planilha. Confirme que ela está compartilhada como "Qualquer pessoa com o link" e que você está conectado à internet.';
  return'Não foi possível importar a planilha.';
}
// Últimas planilhas importadas (guardadas só neste navegador, por usuário)
function gsRecentKey(){return'acredite.gs.'+(currentUser?currentUser.id:'0');}
function gsRecents(){try{return JSON.parse(localStorage.getItem(gsRecentKey())||'[]');}catch(e){return[];}}
function gsRemember(src){
  try{
    const list=gsRecents().filter(x=>!(x.sid===src.sid&&x.gid===src.gid));
    list.unshift({sid:src.sid,gid:src.gid,name:src.name,date:Date.now()});
    localStorage.setItem(gsRecentKey(),JSON.stringify(list.slice(0,5)));
  }catch(e){}
}
function gsUrl(src){return`https://docs.google.com/spreadsheets/d/${src.sid}/edit${src.gid?'#gid='+src.gid:''}`;}
function updateSourceUi(){
  const b=document.getElementById('gs-refresh-btn');
  if(b)b.hidden=!sheetSource;
  const a=document.getElementById('gs-auto');
  if(a)a.hidden=!sheetSource;
  gsAutoSchedule();
}
// Atualização automática: busca a planilha de novo a cada X minutos enquanto o painel está aberto.
// Cada mudança vira uma versão nova na biblioteca (e dispara os alertas de meta da equipe).
let gsAutoTimer=null;
function gsAutoMinutes(){try{return Number(localStorage.getItem('acredite.gsAuto'))||0;}catch(e){return 0;}}
function gsAutoSchedule(){
  clearInterval(gsAutoTimer);gsAutoTimer=null;
  const min=sheetSource?gsAutoMinutes():0;
  const sel=document.getElementById('gs-auto');
  if(sel)sel.value=String(min);
  if(!min)return;
  gsAutoTimer=setInterval(()=>{
    // Só com o painel aberto, a aba do navegador visível e sem outra atualização em andamento
    if(!sheetSource||!currentUser||document.hidden)return;
    if(document.getElementById('dashboard-screen').style.display==='none')return;
    if(document.getElementById('gs-refresh-btn').disabled)return;
    refreshGoogleSheet({auto:true});
  },min*60000);
}
document.getElementById('gs-auto').addEventListener('change',e=>{
  try{localStorage.setItem('acredite.gsAuto',e.target.value);}catch(er){}
  gsAutoSchedule();
  const min=Number(e.target.value);
  showToast(min?`Os dados serão atualizados sozinhos a cada ${min>=60?min/60+(min===60?' hora':' horas'):min+' minutos'}.`:'Atualização automática desligada.');
});

// Estado da análise guardado pelo NOME das colunas (para sobreviver a colunas novas/reordenadas)
function captureState(){
  const name=i=>{const c=cols.find(x=>x.index===i);return c?c.name:null;};
  return{
    panels:panelCfg.map(p=>({...p,name:name(p.index)})),
    filters:filters.map(f=>({name:name(f.index),value:f.value})),
    date:dateFilter?{...dateFilter,name:name(dateFilter.index)}:null,
    time:{...timeCfg,name:name(timeCfg.index),byName:name(timeCfg.by)},
    cross:{...crossCfg,aName:name(crossCfg.a),bName:name(crossCfg.b)},
    cmp:cmpMode,
  };
}
function restoreState(s){
  const idx=n=>{const c=n==null?null:cols.find(x=>x.name===n);return c?c.index:null;};
  panelCfg=s.panels.map(p=>({...p,index:idx(p.name)})).filter(p=>p.index!==null).map(({name,...p})=>p);
  filters=s.filters.map(f=>({index:idx(f.name),value:f.value})).filter(f=>f.index!==null);
  dateFilter=s.date&&idx(s.date.name)!==null?{index:idx(s.date.name),from:s.date.from,to:s.date.to}:null;
  timeCfg={...timeCfg,gran:s.time.gran,open:s.time.open,by:idx(s.time.byName),index:idx(s.time.name)??timeCfg.index};
  crossCfg={...crossCfg,mode:s.cross.mode,open:s.cross.open,a:idx(s.cross.aName)??crossCfg.a,b:idx(s.cross.bName)??crossCfg.b};
  cmpMode=s.cmp||'';
  buildColList();applyFilters();
}
async function refreshGoogleSheet(opts){
  if(!sheetSource)return;
  const auto=!!(opts&&opts.auto===true);
  const btn=document.getElementById('gs-refresh-btn');
  btn.disabled=true;btn.classList.add('busy');
  try{
    const before=allRows.length,state=captureState();
    const {book,name}=await fetchGoogleSheet(sheetSource.sid,sheetSource.gid);
    wb=book;
    if(name){sheetSource.name=name;document.getElementById('file-lbl').textContent=name;}
    activeSheetIdx=0;buildSheetList();loadSheet(0,{silent:true});
    restoreState(state);
    const diff=allRows.length-before;
    const saved=await saveVersionIfChanged();
    // Na atualização automática, só avisa quando algo mudou
    if(!auto||saved)showToast(`Dados atualizados${auto?' sozinhos':''}: ${allRows.length.toLocaleString('pt-BR')} registros (${diff>0?'+':''}${diff.toLocaleString('pt-BR')})${saved?' · nova versão salva na biblioteca':' · sem mudanças'}`);
  }catch(err){if(!auto)showToast(gsErrorMessage(err));}
  finally{btn.disabled=false;btn.classList.remove('busy');}
}
document.getElementById('gs-refresh-btn').addEventListener('click',refreshGoogleSheet);

// ── Google Sheets integration ─────────────────────────────────────
(function(){
  const modal=document.getElementById('gs-modal');
  const urlInput=document.getElementById('gs-url-input');
  const connectBtn=document.getElementById('gs-connect-btn');
  const statusEl=document.getElementById('gs-status');

  document.getElementById('gs-open-btn').addEventListener('click',()=>{
    if(!activeModel){showToast('Selecione um modelo de análise primeiro');return;}
    urlInput.value='';
    statusEl.textContent='';statusEl.className='gs-status';
    connectBtn.disabled=true;
    connectBtn.textContent='Importar';
    // Planilhas recentes: um clique reimporta
    const rec=gsRecents(),box=document.getElementById('gs-recent');
    box.innerHTML=rec.length?`<div class="gs-recent-lbl">Recentes</div>${rec.map((r,i)=>`<button type="button" class="gs-recent-item" data-gs-recent="${i}"><span>${esc(r.name||'Google Sheets')}</span><small>${new Date(r.date).toLocaleDateString('pt-BR')}${r.gid?' · aba '+esc(r.gid):''}</small></button>`).join('')}`:'';
    modal.classList.add('show');
    setTimeout(()=>urlInput.focus(),80);
  });
  document.getElementById('gs-recent').addEventListener('click',e=>{
    const b=e.target.closest('[data-gs-recent]');if(!b)return;
    const r=gsRecents()[Number(b.dataset.gsRecent)];if(!r)return;
    urlInput.value=gsUrl(r);urlInput.dispatchEvent(new Event('input'));connectBtn.click();
  });
  document.getElementById('gs-cancel-btn').addEventListener('click',()=>modal.classList.remove('show'));
  modal.addEventListener('click',e=>{if(e.target===modal)modal.classList.remove('show');});

  function parseSheetId(url){
    // Accepts full URL or bare spreadsheet ID
    const m=url.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
    return m?m[1]:(/^[a-zA-Z0-9_-]{20,}$/.test(url.trim())?url.trim():null);
  }
  function parseGid(url){
    const m=url.match(/[#&?]gid=(\d+)/);
    return m?m[1]:null; // sem gid: o Google exporta a primeira aba
  }

  urlInput.addEventListener('input',()=>{
    const v=urlInput.value.trim();
    const valid=!!parseSheetId(v);
    connectBtn.disabled=!valid;
    if(!valid&&v.length>10){
      statusEl.textContent='Link inválido — verifique o URL da planilha.';
      statusEl.className='gs-status err';
    }else{
      statusEl.textContent='';statusEl.className='gs-status';
    }
  });

  connectBtn.addEventListener('click',async()=>{
    const url=urlInput.value.trim();
    const sid=parseSheetId(url);
    const gid=parseGid(url);
    if(!sid)return;
    connectBtn.disabled=true;
    connectBtn.textContent='Carregando…';
    statusEl.textContent='Buscando planilha…';
    statusEl.className='gs-status';
    try{
      const {book,name}=await fetchGoogleSheet(sid,gid);
      wb=book;
      sheetSource={sid,gid,name:name||'Google Sheets'};
      gsRemember(sheetSource);updateSourceUi();
      document.getElementById('file-lbl').textContent=sheetSource.name;
      document.getElementById('upload-screen').style.display='none';
      document.getElementById('dashboard-screen').style.display='flex';
      document.getElementById('dash-model-tag').textContent=activeModel.name;
      document.getElementById('dash-main').innerHTML='<div class="empty"><div class="spin"></div><span>Processando…</span></div>';
      modal.classList.remove('show');
      setTimeout(()=>{activeSheetIdx=0;buildSheetList();loadSheet(0);},60);
    }catch(err){
      statusEl.textContent=gsErrorMessage(err);
      statusEl.className='gs-status err';
      connectBtn.disabled=false;
      connectBtn.textContent='Importar';
    }
  });
})();

// ── Export modal ──────────────────────────────────────────────────
function openExportModal(){
  if(!sheetData.length){showToast('Carregue uma planilha primeiro');return;}
  const modal=document.getElementById('exp-modal');
  document.getElementById('exp-progress').style.display='none';
  document.getElementById('exp-cancel-btn').hidden=false;
  const n=sheetData.length,all=allRows.length;
  document.getElementById('exp-xlsx-desc').textContent=n===all
    ?`Todas as ${n.toLocaleString('pt-BR')} linhas, mais um resumo por quadro`
    :`${n.toLocaleString('pt-BR')} de ${all.toLocaleString('pt-BR')} linhas (com os filtros atuais), mais um resumo por quadro`;
  modal.classList.add('show');
}
(function(){
  const modal=document.getElementById('exp-modal');
  document.getElementById('exp-cancel-btn').addEventListener('click',()=>modal.classList.remove('show'));
  modal.addEventListener('click',e=>{if(e.target===modal)modal.classList.remove('show');});
  document.getElementById('exp-pdf-btn').addEventListener('click',()=>runExport('pdf'));
  document.getElementById('exp-pptx-btn').addEventListener('click',()=>runExport('pptx'));
  document.getElementById('exp-png-btn').addEventListener('click',()=>runExport('png'));
  document.getElementById('exp-xlsx-btn').addEventListener('click',()=>runExport('xlsx'));
})();

// ── Excel com os dados filtrados ──────────────────────────────────
function buildXlsx(){
  const book=XLSX.utils.book_new();
  // Aba "Dados": as linhas que passaram pelos filtros, com o cabeçalho reconhecido
  const num=v=>typeof v==='string'&&/^-?\d+(\.\d+)?$/.test(v.trim())?Number(v):v;
  const data=[cols.map(c=>c.name),...sheetData.map(r=>cols.map(c=>c.type==='numeric'?num(r[c.index]??''):(r[c.index]??'')))];
  const ws=XLSX.utils.aoa_to_sheet(data);
  ws['!cols']=cols.map(c=>({wch:Math.min(40,Math.max(c.name.length,...sheetData.slice(0,200).map(r=>String(r[c.index]??'').length))+2)}));
  ws['!autofilter']={ref:XLSX.utils.encode_range({s:{r:0,c:0},e:{r:Math.max(sheetData.length,1),c:Math.max(cols.length-1,0)}})};
  XLSX.utils.book_append_sheet(book,ws,'Dados');
  // Aba "Resumo": filtros aplicados e contagem por quadro
  const total=sheetData.length;
  const filt=presentationData().filters;
  const sum=[
    ['Arquivo',document.getElementById('file-lbl').textContent],
    ['Modelo',activeModel.name],
    ['Gerado em',new Date().toLocaleString('pt-BR')],
    ['Registros',total],
    ['Filtros',filt.length?filt.map(f=>`${f.field} = ${f.value}`).join(' · '):'Nenhum'],
    [],
  ];
  panelList().forEach(p=>{
    sum.push([p.title,'Quantidade','%']);
    p.counts.forEach(([k,v])=>sum.push([k,v,total?Math.round(v/total*1000)/10:0]));
    sum.push([]);
  });
  const ws2=XLSX.utils.aoa_to_sheet(sum);
  ws2['!cols']=[{wch:32},{wch:14},{wch:10}];
  XLSX.utils.book_append_sheet(book,ws2,'Resumo');
  return book;
}
// CSV no padrão do Excel brasileiro: separador ";" e BOM para os acentos abrirem certo
async function doExportCSV(){
  const ws=XLSX.utils.aoa_to_sheet([cols.map(c=>c.name),...sheetData.map(r=>cols.map(c=>r[c.index]??''))]);
  const csv='﻿'+XLSX.utils.sheet_to_csv(ws,{FS:';'});
  const blob=new Blob([csv],{type:'text/csv;charset=utf-8'});
  const name=makeFilename('csv').replace('infografico-','dados-');
  if(_downloads){
    try{await _downloads.save({filename:name,data:blob});showToast('CSV exportado com sucesso!');}
    catch(e){showToast('Exportação cancelada ou indisponível.');}
  }else{
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
    showToast('CSV exportado com sucesso!');
  }
}
async function doExportXLSX(){
  const book=buildXlsx();
  const name=makeFilename('xlsx').replace('infografico-','dados-');
  if(_downloads){
    const buf=XLSX.write(book,{type:'array',bookType:'xlsx'});
    try{await _downloads.save({filename:name,data:new Blob([buf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})});showToast('Excel exportado com sucesso!');}
    catch(e){showToast('Exportação cancelada ou indisponível.');}
  }else{
    XLSX.writeFile(book,name);
    showToast('Excel exportado com sucesso!');
  }
}

function runExport(fmt){
  const prog=document.getElementById('exp-progress');
  const cancelBtn=document.getElementById('exp-cancel-btn');
  prog.style.display='block';cancelBtn.hidden=true;
  const labels={pdf:'Gerando PDF…',pptx:'Gerando PowerPoint…',png:'Gerando imagem…',xlsx:'Gerando Excel…',csv:'Gerando CSV…'};
  prog.textContent=labels[fmt]||'Gerando…';
  setTimeout(async()=>{
    try{
      if(fmt==='png')await doExportPNG();
      else if(fmt==='pdf')await doExportPDF();
      else if(fmt==='pptx')await doExportPPTX();
      else if(fmt==='xlsx')await doExportXLSX();
      else if(fmt==='csv')await doExportCSV();
      document.getElementById('exp-modal').classList.remove('show');
    }catch(e){
      console.error(e);
      prog.textContent=e.message&&e.message.startsWith('Não foi possível')?e.message:'Erro ao gerar arquivo. Tente novamente.';
      cancelBtn.hidden=false;
    }
  },50);
}

// ── Quadros para a imagem (PNG/PDF), independente da exibição na tela ──
const CANVAS_MAX_ROWS=12;
function collectPanels(){
  const total=sheetData.length;
  return panelList().map(p=>{
    let rows=displayRows(p);
    if(rows.length>CANVAS_MAX_ROWS){
      const rest=rows.slice(CANVAS_MAX_ROWS-1);
      rows=[...rows.slice(0,CANVAS_MAX_ROWS-1),{k:`Outros (${rest.length})`,v:rest.reduce((s,r)=>s+r.v,0),other:true}];
    }
    return{name:p.title,color:p.color,cats:p.counts.length,goal:goalStatus(p.goal,p.counts,total),
      rows:rows.map(r=>({key:r.k,other:!!r.other,n:r.v.toLocaleString('pt-BR'),pct:(total?(r.v/total*100).toFixed(1):'0')+'%'}))};
  });
}
function collectObs(){
  const ins=[],sug=[];
  document.querySelectorAll('.obs-line').forEach(el=>ins.push(el.textContent.replace(/^●\s*/,'').trim()));
  document.querySelectorAll('.obs-sug-line').forEach(el=>sug.push(el.textContent.trim()));
  return{ins,sug};
}

// ── Canvas helper (PNG + PDF) ─────────────────────────────────────
async function buildCanvas(){
  await document.fonts.ready;
  const W=1200,pad=52;
  const panels=collectPanels();
  const {ins,sug}=collectObs();
  const obsLines=[...ins.map(t=>`● ${t}`),...(sug.length?['',...sug.map(s=>`→ ${s}`)]:[])];
  // Grade: até 4 quadros por linha (5–6 quadros: 3 por linha)
  const nP=Math.max(panels.length,1);
  const perRow=nP<=4?nP:nP<=6?3:4;
  const panelGap=16,pW=Math.floor((W-pad*2-panelGap*(perRow-1))/perRow);
  const gridRows=[];
  for(let i=0;i<panels.length;i+=perRow)gridRows.push(panels.slice(i,i+perRow));
  const rowGoal=gridRows.map(r=>r.some(p=>p.goal)?22:0); // espaço da linha da meta
  const rowH=gridRows.map((r,i)=>48+rowGoal[i]+Math.max(...r.map(p=>p.rows.length),1)*28+16);
  const rowY=rowH.map((_,i)=>rowH.slice(0,i).reduce((s,h)=>s+h+panelGap,0));
  const gridH=rowH.reduce((s,h)=>s+h,0)+panelGap*Math.max(rowH.length-1,0);
  const lH=22;

  // Dynamic height
  // Evolução no tempo e cruzamento (se abertos na tela)
  const extra=extraAnalyses();
  const cardW=W-pad*2,innerW=cardW-40;
  const tlSvgH=extra.timeline?16+190+28+(extra.timeline.series.length?30:0):0;
  const tlH=extra.timeline?56+Math.round(tlSvgH*innerW/800)+16:0;
  const xtRowH=26,crH=extra.cross?56+(extra.cross.rows.length+1)*xtRowH+20:0;
  const extraH=(tlH?tlH+20:0)+(crH?crH+20:0);
  const headerH=80,kpiH=120,panelSectionH=gridH+32+extraH,obsH=obsLines.length?(70+obsLines.length*lH+24):0,footerH=60;
  const totalH=headerH+kpiH+panelSectionH+obsH+footerH;
  const cv=document.createElement('canvas');
  cv.width=W;cv.height=totalH;
  const ctx=cv.getContext('2d');

  // Background gradient
  const bg=ctx.createLinearGradient(0,0,W,totalH);
  bg.addColorStop(0,'#F0EFF6');bg.addColorStop(0.4,'#EEEDF4');bg.addColorStop(1,'#E8E6F0');
  ctx.fillStyle=bg;ctx.fillRect(0,0,W,totalH);

  // Decorative circles (subtle)
  ctx.save();ctx.globalAlpha=0.04;
  ctx.beginPath();ctx.arc(W-120,-60,220,0,Math.PI*2);ctx.fillStyle='#7C3AED';ctx.fill();
  ctx.beginPath();ctx.arc(-80,totalH-100,180,0,Math.PI*2);ctx.fillStyle='#2563EB';ctx.fill();
  ctx.restore();

  // ─ Header bar ─
  ctx.fillStyle='rgba(255,255,255,.85)';
  ctx.beginPath();ctx.roundRect(0,0,W,headerH,0);ctx.fill();
  ctx.fillStyle='rgba(14,25,82,.06)';ctx.fillRect(0,headerH-1,W,1);

  // Logo
  ctx.save();ctx.translate(pad,24);
  const lgg=ctx.createLinearGradient(26,4,6,26);lgg.addColorStop(0,'#1D8CD8');lgg.addColorStop(0.5,'#4F4BDF');lgg.addColorStop(1,'#6A2FD8');
  ctx.strokeStyle=lgg;ctx.lineWidth=4.5;ctx.lineCap='round';ctx.lineJoin='round';ctx.stroke(new Path2D('M19.5 25H14A10 10 0 0 1 14 5H20A5 5 0 0 1 25 10V19.5'));
  ctx.beginPath();ctx.arc(25,25.2,2.6,0,Math.PI*2);ctx.fillStyle='#4DB6EA';ctx.fill();
  ctx.restore();
  ctx.fillStyle='#0E1952';ctx.font='700 18px Inter,sans-serif';ctx.fillText('acredite.se',pad+42,43);
  ctx.fillStyle='#9BA5C9';ctx.font='400 12px Inter,sans-serif';
  const fileStr=document.getElementById('file-lbl').textContent;
  const dateStr=new Date().toLocaleDateString('pt-BR');
  ctx.fillText(fileStr+' · '+dateStr,pad+42,60);

  // Model tag pill
  const modelTag=document.getElementById('dash-model-tag').textContent;
  const tW=ctx.measureText(modelTag).width+24;
  const tX=W-pad-tW;
  const tg=ctx.createLinearGradient(tX,0,tX+tW,0);tg.addColorStop(0,'#2563EB');tg.addColorStop(1,'#7C3AED');
  ctx.fillStyle=tg;ctx.beginPath();ctx.roundRect(tX,28,tW,28,14);ctx.fill();
  ctx.fillStyle='#fff';ctx.font='700 11px Inter,sans-serif';ctx.textAlign='center';ctx.fillText(modelTag,tX+tW/2,46);ctx.textAlign='left';

  // ─ KPI section ─
  const kY=headerH+16;
  const kpiG=ctx.createLinearGradient(pad,kY,pad+260,kY);kpiG.addColorStop(0,'#2563EB');kpiG.addColorStop(0.55,'#7C3AED');kpiG.addColorStop(1,'#8B5CF6');
  ctx.fillStyle=kpiG;ctx.font='900 64px Inter,sans-serif';ctx.fillText(sheetData.length.toLocaleString('pt-BR'),pad,kY+58);
  ctx.fillStyle='#5B6899';ctx.font='600 16px Inter,sans-serif';ctx.fillText('Registros Analisados',pad,kY+84);

  // Mini KPI cards
  const miniY=kY+12,miniW=130,miniH=72,miniGap=12;
  const pfFields=panels.slice(0,6);
  pfFields.forEach((f,fi)=>{
    const mx=W-pad-(pfFields.length-fi)*(miniW+miniGap)+miniGap;
    // Card background with shadow
    ctx.save();ctx.shadowColor='rgba(14,25,82,.06)';ctx.shadowBlur=12;ctx.shadowOffsetY=4;
    ctx.fillStyle='#fff';ctx.beginPath();ctx.roundRect(mx,miniY,miniW,miniH,10);ctx.fill();
    ctx.restore();
    // Color accent top
    ctx.fillStyle=f.color;ctx.beginPath();ctx.roundRect(mx,miniY,miniW,3,{upperLeft:10,upperRight:10,lowerLeft:0,lowerRight:0});ctx.fill();
    ctx.fillStyle=f.color;ctx.font='700 8px Inter,sans-serif';
    let lbl=f.name.toUpperCase();while(lbl.length>3&&ctx.measureText(lbl).width>miniW-20)lbl=lbl.slice(0,-2)+'…';
    ctx.fillText(lbl,mx+10,miniY+18);
    ctx.fillStyle='#0E1952';ctx.font='800 22px Inter,sans-serif';ctx.fillText(String(f.cats),mx+10,miniY+46);
    ctx.fillStyle='#9BA5C9';ctx.font='400 9px Inter,sans-serif';ctx.fillText(f.cats===1?'categoria':'categorias',mx+10,miniY+60);
  });

  // ─ Panel cards ─
  const pYBase=headerH+kpiH+8;
  const wrap=(c,t,mW)=>{const ws=t.split(' ');let l='';const ls=[];ws.forEach(w=>{const tt=l+(l?' ':'')+w;if(c.measureText(tt).width>mW&&l){ls.push(l);l=w;}else l=tt;});if(l)ls.push(l);return ls;};

  panels.forEach((panel,pi)=>{
    const gr=Math.floor(pi/perRow);
    const px=pad+(pi%perRow)*(pW+panelGap),pY=pYBase+rowY[gr],pH=rowH[gr];
    // Shadow
    ctx.save();ctx.shadowColor='rgba(14,25,82,.07)';ctx.shadowBlur=16;ctx.shadowOffsetY=6;
    ctx.fillStyle='#fff';ctx.beginPath();ctx.roundRect(px,pY,pW,pH,14);ctx.fill();
    ctx.restore();
    // Color accent bar
    ctx.fillStyle=panel.color;ctx.beginPath();ctx.roundRect(px,pY,pW,4,{upperLeft:14,upperRight:14,lowerLeft:0,lowerRight:0});ctx.fill();
    // Panel title
    const fit=(t,max)=>{if(ctx.measureText(t).width<=max)return t;while(t.length>1&&ctx.measureText(t+'…').width>max)t=t.slice(0,-1);return t+'…';};
    ctx.fillStyle=panel.color;ctx.font='700 10px Inter,sans-serif';ctx.fillText(fit(panel.name.toUpperCase(),pW-110),px+16,pY+24);
    // Category count
    ctx.fillStyle='#9BA5C9';ctx.font='400 9px Inter,sans-serif';
    ctx.textAlign='right';ctx.fillText(panel.cats+(panel.cats===1?' categoria':' categorias'),px+pW-16,pY+24);ctx.textAlign='left';

    if(panel.goal){
      const gc={ok:'#15803D',warn:'#B45309',bad:'#B91C1C'}[panel.goal.state];
      ctx.fillStyle=gc;ctx.beginPath();ctx.arc(px+20,pY+41,3.5,0,Math.PI*2);ctx.fill();
      ctx.font='600 10px Inter,sans-serif';ctx.fillText(fit(panel.goal.text,pW-48),px+29,pY+44);
    }
    panel.rows.forEach((row,ri)=>{
      const ry=pY+42+rowGoal[gr]+ri*28;
      // Row label
      ctx.fillStyle=row.other?'#9BA5C9':'#0E1952';ctx.font='500 11px Inter,sans-serif';ctx.fillText(fit(row.key,pW-32-100),px+16,ry);
      // Percentage
      ctx.fillStyle=row.other?'#9BA5C9':panel.color;ctx.font='700 11px Inter,sans-serif';
      ctx.textAlign='right';ctx.fillText(row.pct,px+pW-16,ry);ctx.textAlign='left';
      // Count
      ctx.fillStyle='#9BA5C9';ctx.font='400 10px Inter,sans-serif';
      ctx.textAlign='right';ctx.fillText(row.n,px+pW-60,ry);ctx.textAlign='left';
      // Progress bar track
      const barY=ry+6,barW=pW-32,barH=5;
      ctx.fillStyle='#EEEDF4';ctx.beginPath();ctx.roundRect(px+16,barY,barW,barH,2.5);ctx.fill();
      // Progress bar fill with gradient
      const fillW=barW*(parseFloat(row.pct)/100);
      if(fillW>0){
        const barG=ctx.createLinearGradient(px+16,0,px+16+fillW,0);
        const bc=row.other?'#9BA5C9':panel.color;
        barG.addColorStop(0,bc);barG.addColorStop(1,bc+'99');
        ctx.fillStyle=barG;ctx.beginPath();ctx.roundRect(px+16,barY,fillW,barH,2.5);ctx.fill();
      }
    });
  });

  // ─ Evolução no tempo (o mesmo SVG da tela, com cores fixas do tema claro) ─
  const card=(y,h,title,sub)=>{
    ctx.save();ctx.shadowColor='rgba(14,25,82,.06)';ctx.shadowBlur=14;ctx.shadowOffsetY=4;
    ctx.fillStyle='#fff';ctx.beginPath();ctx.roundRect(pad,y,cardW,h,14);ctx.fill();ctx.restore();
    ctx.fillStyle='#6D28D9';ctx.font='700 10px Inter,sans-serif';ctx.fillText(title,pad+20,y+24);
    ctx.fillStyle='#4D5A8C';ctx.font='400 11px Inter,sans-serif';ctx.fillText(sub,pad+20,y+42);
  };
  let ey=pYBase+gridH+20;
  if(extra.timeline){
    const tl=extra.timeline;
    card(ey,tlH,'EVOLUÇÃO NO TEMPO',`${tl.series.length?'% de '+tl.by:'Registros'} por ${GRAN_NAME[tl.gran]} · ${tl.title}`);
    const svg=timeSvg(tl,{ink:'#0E1952',mid:'#4D5A8C',grid:'#E2E1ED',bar:'#7C3AED',bg:'#FFFFFF'});
    try{
      const img=new Image();
      img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
      await img.decode();
      ctx.drawImage(img,pad+20,ey+56,innerW,Math.round(tlSvgH*innerW/800));
    }catch(e){ctx.fillStyle='#9BA5C9';ctx.fillText('(gráfico indisponível)',pad+20,ey+80);}
    ey+=tlH+20;
  }
  // ─ Cruzamento (tabela com intensidade) ─
  if(extra.cross){
    const cr=extra.cross;
    card(ey,crH,'CRUZAMENTO',`${cr.a} × ${cr.b} · ${cr.mode==='row'?'% da linha':'quantidade'}`);
    const tx=pad+20,ty=ey+56,firstW=180,restW=(innerW-firstW)/(cr.cols.length+1);
    const maxCount=Math.max(1,...cr.m.flat());
    const cellText=(t,x,y,w,align,font,color)=>{
      ctx.font=font;ctx.fillStyle=color;
      let s=String(t);while(s.length>1&&ctx.measureText(s).width>w-12)s=s.slice(0,-2)+'…';
      ctx.textAlign=align;ctx.fillText(s,align==='left'?x+6:x+w/2,y+17);ctx.textAlign='left';
    };
    ctx.fillStyle='#F4F3F9';ctx.fillRect(tx,ty,innerW,xtRowH);
    cellText(`${cr.a} ╲ ${cr.b}`,tx,ty,firstW,'left','700 10px Inter,sans-serif','#4D5A8C');
    cr.cols.forEach((c,j)=>cellText(c,tx+firstW+j*restW,ty,restW,'center','700 10px Inter,sans-serif','#4D5A8C'));
    cellText('Total',tx+firstW+cr.cols.length*restW,ty,restW,'center','700 10px Inter,sans-serif','#4D5A8C');
    cr.rows.forEach((r,i)=>{
      const ry=ty+(i+1)*xtRowH;
      cellText(r,tx,ry,firstW,'left','600 11px Inter,sans-serif','#0E1952');
      cr.cols.forEach((c,j)=>{
        const n=cr.m[i][j],pct=cr.rowTotals[i]?n/cr.rowTotals[i]*100:0,t=(cr.mode==='row'?pct/100:n/maxCount)*0.55;
        ctx.fillStyle=`rgba(109,40,217,${t.toFixed(3)})`;ctx.fillRect(tx+firstW+j*restW+1,ry+1,restW-2,xtRowH-2);
        cellText(n?(cr.mode==='row'?`${pct.toFixed(0)}%`:n.toLocaleString('pt-BR')):'–',tx+firstW+j*restW,ry,restW,'center','500 11px Inter,sans-serif','#0E1952');
      });
      cellText(cr.rowTotals[i].toLocaleString('pt-BR'),tx+firstW+cr.cols.length*restW,ry,restW,'center','700 11px Inter,sans-serif','#4D5A8C');
      ctx.fillStyle='#EEEDF4';ctx.fillRect(tx,ry,innerW,1);
    });
    ey+=crH+20;
  }

  // ─ Observations section ─
  if(obsLines.length){
    const oy=ey;
    const oH=56+obsLines.length*lH+24;
    ctx.save();ctx.shadowColor='rgba(14,25,82,.06)';ctx.shadowBlur=14;ctx.shadowOffsetY=4;
    ctx.fillStyle='#fff';ctx.beginPath();ctx.roundRect(pad,oy,W-pad*2,oH,14);ctx.fill();
    ctx.restore();
    // Title with icon
    ctx.fillStyle='#7C3AED';ctx.font='700 10px Inter,sans-serif';ctx.fillText('ANÁLISE AUTOMÁTICA',pad+20,oy+22);
    ctx.fillStyle='rgba(14,25,82,.06)';ctx.fillRect(pad+1,oy+32,W-pad*2-2,1);
    let ly=oy+52;
    obsLines.forEach(line=>{
      if(line===''){ly+=10;return;}
      const isSug=line.startsWith('→');
      if(isSug){
        ctx.fillStyle='#06B6D4';ctx.beginPath();ctx.roundRect(pad+18,ly-12,3,16,1.5);ctx.fill();
        ctx.fillStyle='#5B6899';
      } else {
        ctx.fillStyle='#0E1952';
      }
      ctx.font=(isSug?'500':'400')+' 12px Inter,sans-serif';
      wrap(ctx,line,W-pad*2-60).forEach(wl=>{ctx.fillText(wl,pad+(isSug?28:20),ly);ly+=lH;});
    });
  }

  // ─ Footer ─
  const fY=totalH-36;
  ctx.fillStyle='rgba(14,25,82,.06)';ctx.fillRect(pad,fY-12,W-pad*2,1);
  ctx.fillStyle='#9BA5C9';ctx.font='400 10px Inter,sans-serif';
  ctx.fillText('acredite.se · Gerado automaticamente · '+dateStr,pad,fY);
  ctx.textAlign='right';ctx.fillText('Modelo: '+modelTag+' · '+sheetData.length.toLocaleString('pt-BR')+' registros',W-pad,fY);ctx.textAlign='left';

  return cv;
}

// ── Downloads ─────────────────────────────────────────────────────
let _downloads=null;

function makeFilename(ext){
  return `infografico-${activeModel.name.toLowerCase().replace(/\s+/g,'-')}-${new Date().toISOString().slice(0,10)}.${ext}`;
}

async function dataUrlToBlob(dataUrl){
  const res=await fetch(dataUrl);
  return res.blob();
}

// ── PNG export ────────────────────────────────────────────────────
async function doExportPNG(){
  const cv=await buildCanvas();
  const dataUrl=cv.toDataURL('image/png');
  const blob=await dataUrlToBlob(dataUrl);
  if(_downloads){
    try{await _downloads.save({filename:makeFilename('png'),data:blob});showToast('PNG exportado com sucesso!');}
    catch(e){showToast('Exportação cancelada ou indisponível.');}
  }else{
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');a.href=url;a.download=makeFilename('png');document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
    showToast('PNG exportado com sucesso!');
  }
}

// ── PDF export ────────────────────────────────────────────────────
async function doExportPDF(){
  const cv=await buildCanvas();
  await loadLib('jspdf');
  const {jsPDF}=window.jspdf;
  const imgW=cv.width,imgH=cv.height;
  const pageW=297,pageH=Math.round(imgH/imgW*pageW);
  const doc=new jsPDF({orientation:pageH>pageW?'portrait':'landscape',unit:'mm',format:[pageW,pageH]});
  doc.addImage(cv.toDataURL('image/png'),'PNG',0,0,pageW,pageH);
  if(_downloads){
    try{const blob=doc.output('blob');await _downloads.save({filename:makeFilename('pdf'),data:blob});showToast('PDF exportado com sucesso!');}
    catch(e){showToast('Exportação cancelada ou indisponível.');}
  }else{
    try{doc.save(makeFilename('pdf'));}catch(e){showToast('Exportação não disponível neste ambiente.');}
  }
}

// ── PowerPoint export ─────────────────────────────────────────────
function buildPptx(){
  if(typeof PptxGenJS==='undefined')throw new Error('Não foi possível carregar o gerador de PowerPoint. Verifique a conexão com a internet e recarregue a página.');
  const pres=new PptxGenJS();
  pres.layout='LAYOUT_16x9'; // 10 x 5.625 pol.
  const total=sheetData.length;
  // Quadros visíveis com valores (um quadro vazio geraria um gráfico sem dados)
  const pfCols=panelList().filter(p=>p.counts.length).map(p=>({name:p.title,color:p.color,sorted:p.counts,goal:goalStatus(p.goal,p.counts,total)}));
  const ST_COLOR={ok:'15803D',warn:'B45309',bad:'B91C1C'};
  const modelName=activeModel.name;
  const dateStr=new Date().toLocaleDateString('pt-BR');
  const fileStr=document.getElementById('file-lbl').textContent;
  const filt=presentationData().filters.map(f=>`${f.field} = ${f.value}`).join(' · ');
  const font='Arial';

  // ─ Slide 1: Capa / KPI geral ─
  {
    const sl=pres.addSlide();
    sl.background={color:'EEEDF4'};
    sl.addText('acredite.se',{x:0.4,y:0.25,w:4,h:0.4,fontSize:18,bold:true,color:'0E1952',fontFace:font});
    sl.addText(`Modelo: ${modelName}  ·  ${fileStr}  ·  ${dateStr}`,{x:0.4,y:0.62,w:9.2,h:0.3,fontSize:10,color:'5B6899',fontFace:font});
    if(filt)sl.addText(`Filtro: ${filt}`,{x:0.4,y:0.88,w:9.2,h:0.28,fontSize:9,color:'7C3AED',fontFace:font});
    sl.addText(total.toLocaleString('pt-BR'),{x:0.4,y:1.15,w:9.2,h:1.3,fontSize:66,bold:true,color:'2563EB',fontFace:font});
    sl.addText('Registros Analisados',{x:0.4,y:2.45,w:6,h:0.4,fontSize:16,color:'5B6899',fontFace:font});
    // Mini-cards com a categoria principal de cada campo (até 4 por linha, 2 linhas)
    const shown=pfCols.slice(0,8);
    const perRow=Math.min(shown.length,4)||1,gap=0.15;
    const cardW=(9.2-gap*(perRow-1))/perRow,cardH=shown.length>4?0.95:1.1;
    shown.forEach((col,ci)=>{
      const top=col.sorted[0];
      const pct=total?((top[1]/total)*100).toFixed(1):'0';
      const cx=0.4+(ci%perRow)*(cardW+gap),cy=3.05+Math.floor(ci/perRow)*(cardH+0.12);
      const color=col.color.replace('#','');
      sl.addShape(pres.ShapeType.roundRect,{x:cx,y:cy,w:cardW,h:cardH,fill:{color:'FFFFFF'},line:{color:'FFFFFF'},rectRadius:0.08});
      sl.addShape(pres.ShapeType.rect,{x:cx+0.08,y:cy,w:cardW-0.16,h:0.04,fill:{color},line:{color}});
      sl.addText(col.name.toUpperCase(),{x:cx+0.12,y:cy+0.08,w:cardW-0.24,h:0.22,fontSize:7,bold:true,color,fontFace:font});
      sl.addText(`${pct}%`,{x:cx+0.12,y:cy+0.28,w:cardW-0.24,h:0.4,fontSize:shown.length>4?22:26,bold:true,color,fontFace:font});
      sl.addText(top[0],{x:cx+0.12,y:cy+cardH-0.36,w:cardW-0.24,h:0.26,fontSize:9,color:'5B6899',fontFace:font,fit:'shrink'});
    });
  }

  // ─ Um slide por campo prioritário ─
  pfCols.forEach(col=>{
    const color=col.color.replace('#','');
    const sorted=col.sorted;
    const top8=sorted.slice(0,8);
    const sl=pres.addSlide();
    sl.background={color:'EEEDF4'};
    // Cabeçalho
    sl.addText(col.name.toUpperCase(),{x:0.4,y:0.18,w:6,h:0.36,fontSize:11,bold:true,color,fontFace:font});
    sl.addText(`${sorted.length} ${sorted.length===1?'categoria':'categorias'} · ${total.toLocaleString('pt-BR')} registros${sorted.length>8?' · 8 principais':''}`,{x:0.4,y:0.5,w:5.4,h:0.28,fontSize:9,color:'5B6899',fontFace:font});
    if(col.goal)sl.addText(`● ${col.goal.text} — ${col.goal.word}`,{x:5.6,y:0.2,w:4,h:0.3,fontSize:9,bold:true,align:'right',color:ST_COLOR[col.goal.state],fontFace:font});
    // Gráfico de barras horizontal nativo (maior no topo)
    const chartData=[{
      name:col.name,
      labels:top8.map(([k])=>k.length>40?k.slice(0,39)+'…':k),
      values:top8.map(([,v])=>v)
    }];
    sl.addChart(pres.ChartType.bar,chartData,{
      x:0.4,y:0.85,w:9.2,h:4.3,
      barDir:'bar',
      barGapWidthPct:60,
      chartColors:[color],
      catAxisOrientation:'maxMin',
      catAxisLabelColor:'0E1952',
      catAxisLabelFontSize:10,
      catAxisLabelFontFace:font,
      valAxisHidden:true,
      valGridLine:{style:'none'},
      catGridLine:{style:'none'},
      showValue:true,
      dataLabelPosition:'outEnd',
      dataLabelFontSize:9,
      dataLabelColor:'0E1952',
      showLegend:false,
      showTitle:false,
      plotArea:{fill:{color:'FFFFFF'}},
    });
    sl.addText(`acredite.se · ${modelName} · ${dateStr}`,{x:0.4,y:5.3,w:9.2,h:0.22,fontSize:8,color:'9BA5C9',fontFace:font});
  });

  // ─ Evolução no tempo e cruzamento (só se estiverem abertos na tela) ─
  const extra=extraAnalyses();
  if(extra.timeline){
    const tl=extra.timeline,labels=tl.periods.map(p=>p.label);
    const sl=pres.addSlide();
    sl.background={color:'EEEDF4'};
    sl.addText('EVOLUÇÃO NO TEMPO',{x:0.4,y:0.18,w:6,h:0.36,fontSize:11,bold:true,color:'6D28D9',fontFace:font});
    sl.addText(`${tl.series.length?'% de '+tl.by:'Registros'} por ${GRAN_NAME[tl.gran]} · ${tl.title}`,{x:0.4,y:0.5,w:9.2,h:0.28,fontSize:9,color:'5B6899',fontFace:font});
    const common={x:0.4,y:0.85,w:9.2,h:4.3,catAxisLabelColor:'4D5A8C',catAxisLabelFontSize:9,catAxisLabelFontFace:font,
      valAxisLabelColor:'4D5A8C',valAxisLabelFontSize:9,valGridLine:{color:'E2E1ED',size:1},plotArea:{fill:{color:'FFFFFF'}},showTitle:false};
    if(tl.series.length){
      sl.addChart(pres.ChartType.line,tl.series.map(s=>({name:s.name,labels,values:s.values.map(v=>v===null?0:v)})),{...common,
        chartColors:tl.series.map(s=>s.color.replace('#','')),lineSize:2,lineDataSymbol:'circle',lineDataSymbolSize:5,
        valAxisMinVal:0,valAxisLabelFormatCode:'0"%"',showLegend:true,legendPos:'b',legendFontSize:9,legendFontFace:font});
    }else{
      sl.addChart(pres.ChartType.bar,[{name:'Registros',labels,values:tl.periods.map(p=>p.total)}],{...common,
        barDir:'col',barGapWidthPct:50,chartColors:['7C3AED'],showLegend:false,
        showValue:labels.length<=24,dataLabelPosition:'outEnd',dataLabelFontSize:8,dataLabelColor:'0E1952'});
    }
    sl.addText(`acredite.se · ${modelName} · ${dateStr}`,{x:0.4,y:5.3,w:9.2,h:0.22,fontSize:8,color:'9BA5C9',fontFace:font});
  }
  if(extra.cross){
    const cr=extra.cross;
    const sl=pres.addSlide();
    sl.background={color:'EEEDF4'};
    sl.addText('CRUZAMENTO',{x:0.4,y:0.18,w:6,h:0.36,fontSize:11,bold:true,color:'6D28D9',fontFace:font});
    sl.addText(`${cr.a} × ${cr.b} · ${cr.mode==='row'?'% da linha':'quantidade'}`,{x:0.4,y:0.5,w:9.2,h:0.28,fontSize:9,color:'5B6899',fontFace:font});
    // Mistura o roxo com branco conforme a intensidade (mesma lógica da tela)
    const mix=t=>{const a=[0x6D,0x28,0xD9];return a.map(v=>Math.round(255+(v-255)*t).toString(16).padStart(2,'0')).join('').toUpperCase();};
    const maxCount=Math.max(1,...cr.m.flat());
    const fs=cr.rows.length>8||cr.cols.length>6?8:9;
    const hdr={bold:true,color:'4D5A8C',fill:{color:'F4F3F9'},fontSize:fs,fontFace:font,valign:'middle'};
    const rows=[[{text:`${cr.a} ╲ ${cr.b}`,options:{...hdr,align:'left'}},...cr.cols.map(c=>({text:c,options:{...hdr,align:'center'}})),{text:'Total',options:{...hdr,align:'center'}}]];
    cr.rows.forEach((r,i)=>{
      rows.push([{text:r,options:{bold:true,color:'0E1952',fill:{color:'FFFFFF'},fontSize:fs,fontFace:font}},
        ...cr.cols.map((c,j)=>{
          const n=cr.m[i][j],pct=cr.rowTotals[i]?n/cr.rowTotals[i]*100:0,t=(cr.mode==='row'?pct/100:n/maxCount)*0.55;
          return{text:n?(cr.mode==='row'?`${pct.toFixed(0)}%`:n.toLocaleString('pt-BR')):'–',options:{align:'center',color:'0E1952',fill:{color:mix(t)},fontSize:fs,fontFace:font}};
        }),
        {text:cr.rowTotals[i].toLocaleString('pt-BR'),options:{align:'center',bold:true,color:'4D5A8C',fill:{color:'FFFFFF'},fontSize:fs,fontFace:font}}]);
    });
    const firstW=2.2,restW=(9.2-firstW)/(cr.cols.length+1);
    sl.addTable(rows,{x:0.4,y:0.9,w:9.2,colW:[firstW,...cr.cols.map(()=>restW),restW],border:{type:'solid',pt:0.5,color:'E2E1ED'},rowH:Math.min(0.32,4.2/(cr.rows.length+1))});
    sl.addText(`acredite.se · ${modelName} · ${dateStr}`,{x:0.4,y:5.3,w:9.2,h:0.22,fontSize:8,color:'9BA5C9',fontFace:font});
  }

  // ─ Slide de análise automática (uma caixa de texto com parágrafos, quebra de linha automática) ─
  const {ins,sug}=collectObs();
  if(ins.length||sug.length){
    const sl=pres.addSlide();
    sl.background={color:'EEEDF4'};
    sl.addText('Análise automática',{x:0.4,y:0.18,w:9.2,h:0.5,fontSize:22,bold:true,color:'0E1952',fontFace:font});
    sl.addShape(pres.ShapeType.rect,{x:0.4,y:0.74,w:9.2,h:0.01,fill:{color:'D9D8E6'},line:{color:'D9D8E6'}});
    const I=ins.slice(0,6),S=sug.slice(0,5);
    // Fonte menor se o texto for longo (≈ 120 caracteres por linha a 11pt nesta largura)
    const lines=[...I,...S].reduce((n,t)=>n+Math.ceil(t.length/120),0)+(I.length?1:0)+(S.length?1:0);
    const fs=lines>14?9:lines>11?10:11;
    const runs=[];
    if(I.length){
      runs.push({text:'OBSERVAÇÕES',options:{fontSize:9,bold:true,color:'7C3AED',breakLine:true,paraSpaceAfter:4}});
      I.forEach(t=>runs.push({text:t,options:{fontSize:fs,color:'0E1952',bullet:true,breakLine:true,paraSpaceAfter:3}}));
    }
    if(S.length){
      runs.push({text:'SUGESTÕES DE MELHORIA',options:{fontSize:9,bold:true,color:'0891B2',breakLine:true,paraSpaceBefore:I.length?10:0,paraSpaceAfter:4}});
      S.forEach(t=>runs.push({text:t,options:{fontSize:fs,color:'5B6899',bullet:{code:'25B8'},breakLine:true,paraSpaceAfter:3}}));
    }
    sl.addText(runs,{x:0.4,y:0.85,w:9.2,h:4.35,valign:'top',fontFace:font,margin:0});
    sl.addText(`acredite.se · ${modelName} · ${dateStr}`,{x:0.4,y:5.3,w:9.2,h:0.22,fontSize:8,color:'9BA5C9',fontFace:font});
  }
  return pres;
}

async function doExportPPTX(){
  try{await loadLib('pptx');}catch(e){}
  const pres=buildPptx();
  if(_downloads){
    try{const blob=await pres.write({outputType:'blob'});await _downloads.save({filename:makeFilename('pptx'),data:new Blob([blob],{type:'application/vnd.openxmlformats-officedocument.presentationml.presentation'})});showToast('PowerPoint exportado com sucesso!');}
    catch(e){showToast('Exportação cancelada ou indisponível.');}
  }else{
    await pres.writeFile({fileName:makeFilename('pptx')});
    showToast('PowerPoint exportado com sucesso!');
  }
}

// ── Biblioteca ────────────────────────────────────────────────────
async function saveToLibrary(presentation){
  try{
    const {item}=await api('library.php?action=save',{
      presentation,
      file: document.getElementById('file-lbl').textContent||'Sem título',
    });
    libraryCache.unshift(item);
    lastSavedItemId=item.id;updateCmpPrevBtn();
    if(activeModel&&activeModel.team)maybeGoalAlert(item,activeModel.team);
    return item;
  }catch(e){showToast('Não foi possível salvar na biblioteca: '+e.message);return false;}
}

async function fetchLibrary(){
  try{const {items}=await api('library.php?action=list');libraryCache=items;}
  catch(e){showToast(e.message);}
  updateCmpPrevBtn();
  // O Início pode ter sido desenhado antes da lista chegar (logo após entrar): atualiza os números e os recentes
  if(!document.getElementById('home-page').hidden)homeRender();
  return libraryCache;
}
function loadLibraryEntries(){return libraryCache;}

async function deleteFromLibrary(id){
  await api('library.php?action=delete',{id:Number(id)});
  libraryCache=libraryCache.filter(e=>String(e.id)!==String(id));
}

let libScope='all'; // all | mine | t<id da equipe>
function renderLibraryGrid(){
  const all=loadLibraryEntries();
  const tabs=document.getElementById('lib-tabs');
  // Abas: Todas, Minhas e uma por equipe
  if(myTeams.length){
    const scopes=[['all','Todas',all.length],['mine','Minhas',all.filter(e=>e.mine).length],
      ...myTeams.map(t=>['t'+t.id,t.name,all.filter(e=>e.team===t.id).length])];
    if(!scopes.some(s=>s[0]===libScope))libScope='all';
    tabs.innerHTML=scopes.map(([k,l,n])=>`<button class="seg-btn${libScope===k?' on':''}" data-lib-scope="${k}" aria-pressed="${libScope===k}">${esc(l)} <span class="seg-n">${n}</span></button>`).join('');
    tabs.hidden=false;
  }else{libScope='all';tabs.hidden=true;}
  const scopeTeam=libScope[0]==='t'?Number(libScope.slice(1)):null;
  const entries=libScope==='mine'?all.filter(e=>e.mine):scopeTeam?all.filter(e=>e.team===scopeTeam):all;
  const grid=document.getElementById('lib-grid');
  const count=document.getElementById('lib-count');
  // Biblioteca vazia: o quadro "Biblioteca vazia" já explica; a contagem fica em branco
  count.textContent=entries.length===0?(scopeTeam?'Nada compartilhado com esta equipe ainda.':'')
    :entries.length===1?'1 infográfico':entries.length+' infográficos';

  if(!entries.length&&scopeTeam){
    grid.innerHTML=`<div class="lib-empty" style="grid-column:1/-1"><div class="lib-empty-title">Nada de “${esc(teamById(scopeTeam)?.name||'')}” por aqui</div>
      <div class="lib-empty-sub">${teamCanEdit(scopeTeam)?'Use o botão de equipe (ícone de pessoas) em um item seu para compartilhá-lo com a equipe.':'Quando alguém da equipe compartilhar um item, ele aparece aqui.'}</div></div>`;
    return;
  }
  if(!entries.length){
    grid.innerHTML=`<div class="lib-empty" style="grid-column:1/-1">
      <div class="lib-empty-icon"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--mid)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg></div>
      <div class="lib-empty-title">Biblioteca vazia</div>
      <div class="lib-empty-sub">Cada planilha que você carregar vira uma apresentação salva aqui automaticamente.</div>
    </div>`;
    return;
  }

  // Versões da mesma planilha (mais antiga = versão 1)
  const bySource={};
  all.filter(e=>e.presentation&&e.presentation.source).sort((a,b)=>new Date(a.date)-new Date(b.date))
    .forEach(e=>{(bySource[e.presentation.source]=bySource[e.presentation.source]||[]).push(e.id);});
  grid.innerHTML=entries.map(e=>{
    const vs=e.presentation&&e.presentation.source&&bySource[e.presentation.source];
    const ver=vs&&vs.length>1?`<span class="lib-ver">versão ${vs.indexOf(e.id)+1} de ${vs.length}</span>`:'';
    const d=new Date(e.date);
    const dateStr=d.toLocaleDateString('pt-BR')+' '+d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
    const p=e.presentation;
    const thumb=p?libMiniPreview(p)
      :e.thumb?`<img src="${e.thumb}" alt="Miniatura do infográfico" loading="lazy">`
      :'<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:var(--mid);font-size:11px">Sem preview</div>';
    const mainBtn=p?`<button class="lib-card-btn" onclick="libPresent('${e.id}')">Apresentar</button>`
      :e.thumb?`<button class="lib-card-btn" onclick="libDownload('${e.id}')">Baixar PNG</button>`:'';
    const selected=libCompare.includes(String(e.id));
    const filt=p&&p.filters&&p.filters.length?`<div class="lib-card-date">Filtro: ${filtersText(p.filters)}</div>`:'';
    const canEdit=e.canEdit!==false,canDelete=e.canDelete!==false;
    // Dono com alguma equipe onde edita, ou administrador da equipe do item
    const canTeam=p&&((e.mine&&editableTeams().length>0)||(e.team&&teamById(e.team)?.role==='admin'));
    return `<div class="lib-card${selected?' selected':''}" data-id="${e.id}">
      <div class="lib-card-thumb">${thumb}${e.team?`<span class="lib-badge lib-badge-team" title="Compartilhado com a equipe">${esc(e.teamName||'Equipe')}</span>`:''}${e.share?'<span class="lib-badge">Link ativo</span>':''}</div>
      <div class="lib-card-body">
        <div class="lib-card-model">${esc(e.model||'Modelo')}${ver}</div>
        <div class="lib-card-file" title="${esc(e.title||e.file)}">${esc(e.title||e.file)}</div>
        ${e.title?`<div class="lib-card-date" title="${esc(e.file)}">${esc(e.file)}</div>`:''}
        <div class="lib-card-date">${dateStr} · ${(e.records||0).toLocaleString('pt-BR')} registros${!e.mine&&e.owner?` · por ${esc(e.owner)}`:''}</div>
        ${filt}
        ${e.note?`<div class="lib-card-note">${esc(e.note)}</div>`:''}
      </div>
      <div class="lib-card-footer">
        ${mainBtn}
        ${p?`<button class="lib-icon-btn${selected?' on':''}" onclick="libToggleCompare('${e.id}')" title="Comparar" aria-label="Comparar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 20V10M12 20V4M6 20v-6"/></svg></button>`:''}
        ${p?`<button class="lib-icon-btn lib-cm-btn${e.comments?' has':''}" onclick="libComments('${e.id}')" title="Comentários" aria-label="Comentários (${e.comments||0})"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>${e.comments?`<span>${e.comments}</span>`:''}</button>`:''}
        ${canEdit?`<button class="lib-icon-btn" onclick="libEdit('${e.id}')" title="Renomear e anotar" aria-label="Renomear e anotar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></button>`:''}
        ${p&&canEdit?`<button class="lib-icon-btn${e.share?' on':''}" onclick="libShare('${e.id}')" title="Compartilhar link" aria-label="Compartilhar link"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button>`:''}
        ${canTeam?`<button class="lib-icon-btn${e.team?' on':''}" onclick="libTeam('${e.id}')" title="${e.team?`Na equipe ${esc(e.teamName||'')} — mudar ou tirar`:'Compartilhar com uma equipe'}" aria-label="${e.team?'Mudar ou tirar da equipe':'Compartilhar com uma equipe'}" aria-pressed="${!!e.team}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg></button>`:''}
        ${canDelete?`<button class="lib-icon-btn danger" onclick="libDelete('${e.id}')" title="Excluir" aria-label="Excluir"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button>`:''}
      </div>
    </div>`;
  }).join('');
}

function libEntry(id){return loadLibraryEntries().find(x=>String(x.id)===String(id));}
// Compartilhar o item com uma equipe (ou mudar de equipe / tirar da equipe)
async function libTeam(id){
  const e=libEntry(id);if(!e)return;
  const opts=e.mine?editableTeams():[]; // só o dono escolhe a equipe; admin da equipe pode apenas tirar
  let target;
  if(!e.team&&opts.length===1)target=opts[0].id;
  else if(e.team&&!opts.length)target=null;
  else target=await pickTeam(e.team?'Mudar a equipe deste item':'Compartilhar com qual equipe?',opts,
    {current:e.team,none:e.team?'Tirar da equipe (só eu vejo)':''});
  if(target===undefined||target===e.team)return;
  if(target===null&&!confirm(`Tirar este item da equipe "${e.teamName||''}"? Os outros membros deixam de vê-lo.`))return;
  try{
    const {item}=await api('library.php?action=team',{id:Number(id),team_id:target});libReplace(item);
    showToast(target?`Compartilhado com a equipe "${item.teamName}".`:'O item saiu da equipe.');
    if(target)maybeGoalAlert(item,target);
  }catch(er){showToast(er.message);}
}
// Avisa os administradores (por e-mail) se o item tiver meta fora do verde.
// teamId: a equipe do item ou, se o item for pessoal, a equipe do modelo usado.
async function maybeGoalAlert(item,teamId){
  if(!myTeams.length||!item||!item.presentation)return;
  if(!(item.presentation.fields||[]).some(f=>f.goal))return;
  try{
    const r=await api('team.php?action=check_goals',{item_id:item.id,team_id:teamId||item.team||null});
    if(r.sent)setTimeout(()=>showToast(`Meta fora do verde: ${r.sent===1?'o administrador foi avisado':`${r.sent} administradores foram avisados`} por e-mail.`),2600);
  }catch(e){}
}

// ── Comentários ──
async function libComments(id){
  const e=libEntry(id);if(!e)return;
  const draw=async()=>{
    let list=[];
    try{list=(await api('library.php?action=comments&id='+encodeURIComponent(id))).comments;}catch(er){showToast(er.message);return;}
    libModal(`
      <div class="exp-title">Comentários</div>
      <div class="exp-sub">${esc(e.title||e.file)}${e.team?' · visível para a equipe':''}</div>
      <div class="cm-list">${list.length?list.map(c=>`
        <div class="cm-item"><div class="cm-head"><strong>${esc(c.name)}</strong><span>${new Date(c.date).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'})}</span>
          ${c.canDelete?`<button class="cm-del" data-cm-del="${c.id}" aria-label="Apagar comentário" title="Apagar">×</button>`:''}</div>
          <div class="cm-body">${esc(c.body)}</div></div>`).join(''):'<div class="cm-empty">Nenhum comentário ainda. Seja a primeira pessoa a comentar.</div>'}</div>
      <form id="cm-form">
        <label class="lib-field-lbl" for="cm-text">Novo comentário</label>
        <textarea class="lib-field" id="cm-text" rows="3" maxlength="1000" placeholder="Ex.: os pendentes de março precisam de revisão" required></textarea>
        <div class="lib-modal-actions"><button type="button" class="exp-cancel" onclick="libModalClose()">Fechar</button><button class="lib-primary">Comentar</button></div>
      </form>`);
    const box=document.getElementById('lib-modal-box');
    const lst=box.querySelector('.cm-list');lst.scrollTop=lst.scrollHeight;
    box.querySelector('#cm-form').addEventListener('submit',async ev=>{
      ev.preventDefault();
      const t=document.getElementById('cm-text').value.trim();if(!t)return;
      ev.submitter&&(ev.submitter.disabled=true);
      try{const r=await api('library.php?action=comment',{id:Number(id),body:t});libReplace(r.item);await draw();document.getElementById('cm-text').focus();}
      catch(er){showToast(er.message);ev.submitter&&(ev.submitter.disabled=false);}
    });
    box.querySelectorAll('[data-cm-del]').forEach(b=>b.addEventListener('click',async()=>{
      if(!confirm('Apagar este comentário?'))return;
      try{const r=await api('library.php?action=uncomment',{comment_id:Number(b.dataset.cmDel)});libReplace(r.item);await draw();}
      catch(er){showToast(er.message);}
    }));
  };
  await draw();
}
document.getElementById('lib-tabs').addEventListener('click',e=>{
  const b=e.target.closest('[data-lib-scope]');if(!b)return;
  libScope=b.dataset.libScope;renderLibraryGrid();
});
function libReplace(item){
  libraryCache=libraryCache.map(x=>String(x.id)===String(item.id)?item:x);
  renderLibraryGrid();
}

// ── Comparar ──
let libCompare=[];
function libToggleCompare(id){
  id=String(id);
  if(libCompare.includes(id))libCompare=libCompare.filter(x=>x!==id);
  else{libCompare.push(id);if(libCompare.length>2)libCompare.shift();}
  renderLibraryGrid();updateCompareBar();
}
function updateCompareBar(){
  libCompare=libCompare.filter(id=>libEntry(id));
  const bar=document.getElementById('lib-compare-bar');
  bar.classList.toggle('show',libCompare.length>0);
  document.getElementById('lib-compare-txt').textContent=libCompare.length===1
    ?'1 selecionada — escolha mais uma para comparar':'2 apresentações selecionadas';
  document.getElementById('lib-compare-go').disabled=libCompare.length<2;
}
document.getElementById('lib-compare-go').addEventListener('click',()=>{
  const [a,b]=libCompare.map(libEntry).sort((x,y)=>new Date(x.date)-new Date(y.date));
  if(a&&b)startComparison(a,b);
});
document.getElementById('lib-compare-cancel').addEventListener('click',()=>{libCompare=[];renderLibraryGrid();updateCompareBar();});

// ── Modal da biblioteca (renomear / compartilhar) ──
function libModal(html){
  document.getElementById('lib-modal-box').innerHTML=html;
  document.getElementById('lib-modal').classList.add('show');
}
function libModalClose(){document.getElementById('lib-modal').classList.remove('show');}
document.getElementById('lib-modal').addEventListener('click',e=>{if(e.target.id==='lib-modal')libModalClose();});

function libEdit(id){
  const e=libEntry(id);if(!e)return;
  libModal(`
    <div class="exp-title">Renomear e anotar</div>
    <div class="exp-sub">${esc(e.file)}</div>
    <label class="lib-field-lbl" for="lib-edit-title">Título</label>
    <input class="lib-field" id="lib-edit-title" maxlength="120" placeholder="${esc(e.file)}" value="${esc(e.title||'')}">
    <label class="lib-field-lbl" for="lib-edit-note">Nota</label>
    <textarea class="lib-field" id="lib-edit-note" maxlength="1000" rows="4" placeholder="Ex: dados do 1º trimestre, enviados pela coordenação">${esc(e.note||'')}</textarea>
    <div class="lib-modal-actions">
      <button class="exp-cancel" onclick="libModalClose()">Cancelar</button>
      <button class="lib-primary" id="lib-edit-save">Salvar</button>
    </div>`);
  document.getElementById('lib-edit-title').focus();
  document.getElementById('lib-edit-save').addEventListener('click',async ev=>{
    ev.target.disabled=true;
    try{
      const {item}=await api('library.php?action=update',{id:Number(id),
        title:document.getElementById('lib-edit-title').value,note:document.getElementById('lib-edit-note').value});
      libReplace(item);libModalClose();showToast('Alterações salvas.');
    }catch(er){showToast(er.message);ev.target.disabled=false;}
  });
}

function shareUrl(token){return location.origin+location.pathname+'?apresentacao='+token;}
function libShare(id){
  const e=libEntry(id);if(!e)return;
  if(!e.share){
    libModal(`
      <div class="exp-title">Compartilhar apresentação</div>
      <div class="exp-sub">Crie um link para quem não tem conta ver esta apresentação (só leitura). Você pode desativar o link quando quiser.</div>
      <div class="lib-modal-actions">
        <button class="exp-cancel" onclick="libModalClose()">Cancelar</button>
        <button class="lib-primary" id="lib-share-create">Criar link</button>
      </div>`);
    document.getElementById('lib-share-create').addEventListener('click',async ev=>{
      ev.target.disabled=true;
      try{const {item}=await api('library.php?action=share',{id:Number(id)});libReplace(item);libShare(id);}
      catch(er){showToast(er.message);ev.target.disabled=false;}
    });
    return;
  }
  libModal(`
    <div class="exp-title">Link de compartilhamento</div>
    <div class="exp-sub">Qualquer pessoa com este link pode ver a apresentação, sem precisar entrar.</div>
    <div class="lib-share-row">
      <input class="lib-field" id="lib-share-url" readonly value="${esc(shareUrl(e.share))}">
      <button class="lib-primary" id="lib-share-copy">Copiar</button>
    </div>
    <div class="lib-modal-actions">
      <button class="exp-cancel lib-danger-btn" id="lib-share-off">Desativar link</button>
      <button class="exp-cancel" onclick="libModalClose()">Fechar</button>
    </div>`);
  document.getElementById('lib-share-copy').addEventListener('click',async()=>{
    const inp=document.getElementById('lib-share-url');
    try{await navigator.clipboard.writeText(inp.value);}catch(er){inp.select();document.execCommand('copy');}
    showToast('Link copiado!');
  });
  document.getElementById('lib-share-off').addEventListener('click',async ev=>{
    if(!confirm('Desativar o link? Quem tiver o link não vai mais conseguir abrir.'))return;
    ev.target.disabled=true;
    try{const {item}=await api('library.php?action=unshare',{id:Number(id)});libReplace(item);libModalClose();showToast('Link desativado.');}
    catch(er){showToast(er.message);ev.target.disabled=false;}
  });
}

// Miniatura do card: total + item principal de cada campo
function libMiniPreview(p){
  const total=p.total||0;
  const rows=p.fields.filter(f=>f.counts.length).slice(0,4).map(f=>{
    const [k,v]=f.counts[0];
    const pct=total?(v/total)*100:0;
    return `<div class="lib-mini-row"><span class="lib-mini-key" style="--pc:${f.color}">${esc(f.name)}</span><span class="lib-mini-val">${esc(k)} · ${pct.toFixed(1)}%</span><div class="lib-mini-track"><div style="width:${pct.toFixed(1)}%;background:${f.color}"></div></div></div>`;
  }).join('');
  return `<div class="lib-mini"><div class="lib-mini-kpi">${total.toLocaleString('pt-BR')}<span>registros</span></div>${rows}</div>`;
}

function libPresent(id){
  const e=loadLibraryEntries().find(x=>String(x.id)===String(id));
  if(!e||!e.presentation)return showToast('Apresentação não disponível.');
  startPresentation(e.presentation,new Date(e.date),e.title||'');
}

async function libDownload(id){
  const entries=loadLibraryEntries();
  const e=entries.find(x=>String(x.id)===String(id));
  if(!e||!e.thumb)return showToast('Imagem não disponível.');
  const fname=`infografico-${(e.file||'export').replace(/\.[^.]+$/,'')}-${new Date(e.date).toISOString().slice(0,10)}.png`;
  try{
    const res=await fetch(e.thumb,{credentials:'same-origin'});
    if(!res.ok)throw new Error();
    const blob=await res.blob();
    if(_downloads){await _downloads.save({filename:fname,data:blob});}
    else{
      const url=URL.createObjectURL(blob);
      const a=document.createElement('a');a.href=url;a.download=fname;document.body.appendChild(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),2000);
    }
    showToast('Imagem baixada!');
  }catch(er){showToast('Não foi possível baixar a imagem.');}
}

async function libDelete(id){
  if(!confirm('Excluir este item da biblioteca?'))return;
  try{await deleteFromLibrary(id);renderLibraryGrid();updateCompareBar();showToast('Infográfico excluído.');}
  catch(e){showToast(e.message);}
}

async function showLibraryScreen(){
  document.getElementById('upload-screen').style.display='none';
  document.getElementById('dashboard-screen').style.display='none';
  document.getElementById('create-screen').style.display='none';
  document.getElementById('settings-screen').style.display='none';
  document.getElementById('library-screen').style.display='flex';
  document.getElementById('lib-count').textContent='Carregando…';
  await fetchLibrary();
  renderLibraryGrid();
  updateCompareBar();
}

// ── Auth: login / logout ──────────────────────────────────────────
function showUploadScreen(){
  document.getElementById('login-screen').classList.remove('show');
  document.getElementById('upload-screen').style.display='flex';
  buildModelGrid();
  // Preenche o usuário no painel lateral
  if(currentUser){
    const name=currentUser.name||'Usuário';
    const initials=name.split(/\s+/).filter(Boolean).map(w=>w[0]).join('').toUpperCase().slice(0,2);
    document.getElementById('sidebar-user-name').textContent=name;
    document.getElementById('sidebar-user-email').textContent=currentUser.email;
    document.getElementById('sidebar-avatar').textContent=initials||'U';
  }
  // Primeira visita sem modelos: oferece criar um (espera as outras telas fecharem)
  setTimeout(()=>{if(typeof firstModelCheck==='function')firstModelCheck();},250);
}

// Depois do login (ou sessão existente): carrega dados do usuário e abre o app
// ── Equipes ───────────────────────────────────────────────────────
// Uma pessoa pode estar em várias equipes, com um papel em cada uma.
let myTeams=[];   // [{id,name,description,role,members,items,models}]
let myInvites=[]; // convites pendentes para mim: [{id,team,role,by,date}]
const ROLE_LABEL={admin:'Administrador',editor:'Editor',leitor:'Leitor'};
const ICON_TRASH='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>';
function teamById(id){return myTeams.find(t=>t.id===Number(id))||null;}
function editableTeams(){return myTeams.filter(t=>t.role!=='leitor');}
// Sem id: "posso compartilhar com alguma equipe?"; com id: "posso editar nesta equipe?"
function teamCanEdit(id){if(id==null)return editableTeams().length>0;const t=teamById(id);return!!t&&t.role!=='leitor';}
function initials(n){return String(n).split(/\s+/).filter(Boolean).map(w=>w[0]).join('').toUpperCase().slice(0,2)||'?';}
async function loadTeams(){
  try{const r=await api('team.php?action=list');myTeams=r.teams;myInvites=r.invites;}
  catch(e){myTeams=[];myInvites=[];}
  updateTeamBadges();
  return myTeams;
}
function updateTeamBadges(){
  const b=document.getElementById('nav-invites-badge');
  if(b){b.hidden=!myInvites.length;b.textContent=myInvites.length;}
  renderInviteBanner();
  const s=document.getElementById('set-teams-summary');
  const inv=myInvites.length?` · ${myInvites.length} ${myInvites.length===1?'convite pendente':'convites pendentes'}`:'';
  if(s)s.textContent=myTeams.length?`Você participa de ${myTeams.length} ${myTeams.length===1?'equipe':'equipes'}${inv}.`:`Você ainda não participa de nenhuma equipe${inv}.`;
}
function renderInviteBanner(){
  const el=document.getElementById('invite-banner');if(!el)return;
  if(!myInvites.length){el.hidden=true;el.innerHTML='';return;}
  el.hidden=false;
  el.innerHTML=myInvites.map(i=>`<div class="inv-row"><span><strong>${esc(i.by||'Alguém')}</strong> convidou você para a equipe <strong>${esc(i.team)}</strong> como ${ROLE_LABEL[i.role].toLowerCase()}.</span>
    <span class="inv-btns"><button class="exp-cancel" data-inv-decline="${i.id}">Recusar</button><button class="lib-primary" data-inv-accept="${i.id}">Aceitar</button></span></div>`).join('');
}
async function answerInvite(id,accept){
  try{
    const r=await api('team.php?action='+(accept?'accept':'decline'),{invite_id:Number(id)});
    showToast(accept?`Você entrou na equipe "${r.team.name}".`:'Convite recusado.');
    await afterTeamChange(accept?r.team.id:null);
  }catch(e){showToast(e.message);}
}
document.addEventListener('click',e=>{
  const a=e.target.closest('[data-inv-accept]'),d=e.target.closest('[data-inv-decline]');
  if(a)answerInvite(a.dataset.invAccept,true);
  if(d)answerInvite(d.dataset.invDecline,false);
});
// Depois de qualquer mudança de equipe: recarrega equipes, modelos e biblioteca
async function afterTeamChange(selectId){
  await loadTeams();
  await loadCustomModels();buildModelGrid();
  await fetchLibrary();
  if(document.getElementById('library-screen').style.display==='flex'){renderLibraryGrid();updateCompareBar();}
  if(!document.getElementById('teams-page').hidden)renderTeamsPage(selectId);
}

// Escolher uma equipe numa janela. Resolve com o id, null ("nenhuma") ou undefined (cancelou).
function pickTeam(title,teams,{current=null,none=''}={}){
  return new Promise(res=>{
    libModal(`<div class="exp-title">${esc(title)}</div>
      <div class="tp-pick">${teams.map(t=>`<button class="tp-item${t.id===current?' on':''}" data-pick="${t.id}"><span class="team-avatar sm">${esc(initials(t.name))}</span>
        <span class="tp-item-txt"><strong>${esc(t.name)}</strong><small>${t.id===current?'atual · ':''}${t.members} ${t.members===1?'membro':'membros'}</small></span></button>`).join('')}
        ${none?`<button class="tp-item" data-pick=""><span class="tp-item-txt"><strong>${esc(none)}</strong></span></button>`:''}</div>
      <div class="lib-modal-actions"><button class="exp-cancel" id="pick-cancel">Cancelar</button></div>`);
    const box=document.getElementById('lib-modal-box'),modal=document.getElementById('lib-modal');
    let done=false;
    const finish=v=>{if(done)return;done=true;libModalClose();res(v);};
    box.querySelectorAll('[data-pick]').forEach(b=>b.addEventListener('click',()=>finish(b.dataset.pick===''?null:Number(b.dataset.pick))));
    document.getElementById('pick-cancel').addEventListener('click',()=>finish(undefined));
    const watch=()=>{if(done)return;if(!modal.classList.contains('show'))finish(undefined);else setTimeout(watch,250);};
    setTimeout(watch,250);
    box.querySelector('[data-pick]')?.focus();
  });
}

// ── Páginas sobrepostas (Equipes, Administração) ──
function openPage(id){
  document.querySelectorAll('.hmenu-list').forEach(m=>{m.hidden=true;});
  const p=document.getElementById(id);
  p.hidden=false;p.scrollTop=0;document.body.classList.add('page-open');
  // Foco no título da página: leitores de tela anunciam onde a pessoa está
  p.querySelector('.set-title').focus();
}
function closePage(p){
  p.hidden=true;
  if(!document.querySelector('.page-overlay:not([hidden])')){
    document.body.classList.remove('page-open');
    // Sem outra tela sobreposta, volta para o início (a tela principal)
    if(p.id!=='home-page'&&!homeOpening&&currentUser)openHome();
  }
}
document.querySelectorAll('.page-overlay').forEach(p=>{
  p.querySelector('[data-close-page]').addEventListener('click',()=>closePage(p));
  p.addEventListener('keydown',e=>{if(e.key==='Escape'&&!document.querySelector('.exp-modal.show'))closePage(p);});
});

// ── Página Equipes ──
let tpSelected=null; // id da equipe aberta no detalhe
let tpTeam=null;     // detalhe carregado
async function openTeamsPage(prefillCode){
  openPage('teams-page');
  if(prefillCode)document.getElementById('tp-join-code').value=prefillCode;
  await loadTeams();
  renderTeamsPage(tpSelected);
}
function renderTeamsPage(selectId){
  if(selectId!=null)tpSelected=Number(selectId);
  if(!teamById(tpSelected))tpSelected=myTeams[0]?myTeams[0].id:null;
  document.getElementById('tp-invites').innerHTML=myInvites.length?`<div class="tp-side-head"><span>Convites para você</span></div>${myInvites.map(i=>`
    <div class="tp-invite"><div><strong>${esc(i.team)}</strong><small>${esc(i.by||'')} · ${ROLE_LABEL[i.role]}</small></div>
    <div class="inv-btns"><button class="exp-cancel" data-inv-decline="${i.id}">Recusar</button><button class="lib-primary" data-inv-accept="${i.id}">Aceitar</button></div></div>`).join('')}`:'';
  document.getElementById('tp-list').innerHTML=myTeams.length?myTeams.map(t=>`
    <button class="tp-item${t.id===tpSelected?' on':''}" data-tp-open="${t.id}"${t.id===tpSelected?' aria-current="true"':''}>
      <span class="team-avatar sm">${esc(initials(t.name))}</span>
      <span class="tp-item-txt"><strong>${esc(t.name)}</strong><small>${ROLE_LABEL[t.role]} · ${t.members} ${t.members===1?'membro':'membros'}</small></span></button>`).join('')
    :'<div class="cm-empty">Você ainda não participa de nenhuma equipe. Crie uma ou entre com um código.</div>';
  const main=document.getElementById('tp-main');
  if(!tpSelected){
    tpTeam=null;
    main.innerHTML=`<div class="set-card tp-empty"><div class="lib-empty-title">Trabalhe em equipe</div>
      <p>Com uma equipe, vocês compartilham <strong>modelos</strong> e itens da <strong>biblioteca</strong>, comentam e recebem alertas de metas por e-mail.
      Você pode participar de várias equipes, com um papel diferente em cada uma.</p></div>`;
    return;
  }
  main.innerHTML='<div class="cm-empty">Carregando…</div>';
  loadTeamDetail(tpSelected);
}
async function loadTeamDetail(id){
  let d;
  try{d=await api('team.php?action=detail&id='+id);}
  catch(e){document.getElementById('tp-main').innerHTML=`<div class="cm-empty">${esc(e.message)}</div>`;return;}
  if(tpSelected!==id)return;
  const {team,members,invites,activity}=d,admin=team.role==='admin';
  tpTeam=team;
  const roleSel=m=>`<select class="tb-select" data-role-user="${m.id}" aria-label="Papel de ${esc(m.name)}">${Object.entries(ROLE_LABEL).map(([k,l])=>`<option value="${k}"${m.role===k?' selected':''}>${l}</option>`).join('')}</select>`;
  document.getElementById('tp-main').innerHTML=`
    <section class="set-card tp-head">
      <div class="tp-title"><span class="team-avatar lg">${esc(initials(team.name))}</span>
        <div class="tp-title-txt"><h2>${esc(team.name)}</h2><p>${team.description?esc(team.description):'<span class="tp-muted">Sem descrição.</span>'}</p></div>
        ${admin?'<button class="set-plain-btn" data-tp="edit">Editar</button>':''}</div>
      <div class="tp-stats"><span><b>${team.members}</b> ${team.members===1?'membro':'membros'}</span><span><b>${team.items}</b> ${team.items===1?'item':'itens'} na biblioteca</span>
        <span><b>${team.models}</b> ${team.models===1?'modelo':'modelos'}</span><span>Seu papel: <b>${ROLE_LABEL[team.role]}</b></span></div>
    </section>
    ${admin?`<section class="set-card"><div class="set-card-title">Convidar pessoas</div>
      <form class="tp-invite-form" id="tp-invite-form">
        <input class="lib-field" type="email" id="tp-inv-email" placeholder="email@exemplo.com" required aria-label="E-mail de quem convidar">
        <select class="lib-field" id="tp-inv-role" aria-label="Papel">${Object.entries(ROLE_LABEL).map(([k,l])=>`<option value="${k}"${k==='leitor'?' selected':''}>${l}</option>`).join('')}</select>
        <button class="lib-primary">Convidar</button></form>
      <p class="pe-hint">A pessoa recebe um e-mail e vê o convite ao entrar. Se ainda não tiver conta, é só se cadastrar com esse e-mail.</p>
      ${invites.length?`<div class="tp-sub">Convites pendentes</div>${invites.map(i=>`<div class="tp-row"><div class="tp-row-txt"><strong>${esc(i.email)}</strong>
        <small>${ROLE_LABEL[i.role]} · por ${esc(i.by||'—')} em ${new Date(i.date).toLocaleDateString('pt-BR')}</small></div>
        <button class="set-plain-btn" data-cancel-invite="${i.id}">Cancelar</button></div>`).join('')}`:''}
      <div class="tp-sub">Código e link de convite</div>
      <div class="tp-row"><div class="tp-row-txt"><code class="team-code">${esc(team.code)}</code><small>Quem usar o código ou o link entra como leitor.</small></div>
        <div class="team-btns"><button class="set-plain-btn" data-copy="${esc(team.link)}">Copiar link</button><button class="set-plain-btn" data-tp="code">Gerar novo</button></div></div>
    </section>`:''}
    <section class="set-card"><div class="set-card-title">Membros</div>
      ${members.map(m=>`<div class="team-member"><span class="team-avatar">${esc(initials(m.name))}</span>
        <div class="tm-info"><div class="tm-name">${esc(m.name)}${m.me?' <small>(você)</small>':''}</div><div class="tm-mail">${esc(m.email)}</div></div>
        ${admin&&!m.me?`${roleSel(m)}<button class="lib-icon-btn danger" data-remove-user="${m.id}" title="Remover da equipe" aria-label="Remover ${esc(m.name)} da equipe">${ICON_TRASH}</button>`
          :`<span class="team-role">${ROLE_LABEL[m.role]}</span>`}</div>`).join('')}
      <p class="team-legend"><strong>Administrador</strong>: gerencia membros, convites e tudo da equipe · <strong>Editor</strong>: cria e edita modelos e itens da equipe · <strong>Leitor</strong>: vê, comenta e apresenta.</p>
    </section>
    <section class="set-card"><div class="set-card-title">E-mails da equipe</div>
      <div class="set-row"><div class="set-row-info"><div class="set-row-label">Alertas de meta</div><div class="set-row-desc">Avisa os administradores quando um item da equipe é salvo com meta fora do verde.</div></div>
        <label class="set-toggle"><input type="checkbox" data-team-opt="alerts_on" ${team.alerts_on?'checked':''} ${admin?'':'disabled'} aria-label="Alertas de meta por e-mail"><span class="set-toggle-track"></span></label></div>
      <div class="set-row"><div class="set-row-info"><div class="set-row-label">Relatório mensal</div><div class="set-row-desc">Todo mês, um resumo dos itens e das metas para todos os membros.${team.report_last?` Último envio: ${new Date(team.report_last).toLocaleDateString('pt-BR')}.`:''}</div></div>
        <div class="team-btns">${admin?'<button class="set-plain-btn" data-tp="report">Enviar agora</button>':''}
          <label class="set-toggle"><input type="checkbox" data-team-opt="report_monthly" ${team.report_monthly?'checked':''} ${admin?'':'disabled'} aria-label="Relatório mensal por e-mail"><span class="set-toggle-track"></span></label></div></div>
      ${admin?'':'<p class="team-legend">Só administradores da equipe mudam essas opções.</p>'}
    </section>
    <section class="set-card"><div class="set-card-title">Atividade recente</div>
      <div class="team-activity">${activity.length?activity.map(a=>`<div class="ta-item"><span class="ta-who">${esc(a.who||'Sistema')}</span> ${activityText(a)}<span class="ta-date">${new Date(a.date).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'})}</span></div>`).join(''):'<div class="cm-empty">Nada por aqui ainda.</div>'}</div>
    </section>
    <div class="tp-danger">
      <button class="set-danger-btn" data-tp="leave">Sair da equipe</button>
      ${admin?'<button class="set-danger-btn" data-tp="delete">Excluir equipe</button>':''}
    </div>`;
}
// Texto da atividade (o servidor guarda o código da ação e um detalhe)
function activityText(a){
  const d=a.detail||'',[x,y]=d.split('|'),q=s=>`“${esc(s)}”`;
  const map={
    team_create:'criou a equipe',member_join:'entrou na equipe',member_leave:'saiu da equipe',
    member_role:`mudou o papel de ${esc(x)} para ${esc(ROLE_LABEL[y]||y)}`,member_remove:`removeu ${esc(d)} da equipe`,
    team_rename:`renomeou a equipe para ${q(d)}`,code_new:'gerou um novo código de convite',
    invite_sent:`convidou ${esc(d)}`,invite_cancel:`cancelou o convite de ${esc(d)}`,invite_decline:'recusou o convite',
    item_share:`compartilhou ${q(d)}`,item_unshare:`tirou ${q(d)} da equipe`,item_rename:`renomeou ${q(x)} para ${q(y)}`,
    item_delete:`excluiu ${q(d)}`,item_link:`criou um link público de ${q(d)}`,item_unlink:`desativou o link de ${q(d)}`,
    item_comment:`comentou em ${q(x)}: <em>${esc(y||'')}</em>`,
    model_save:`salvou o modelo ${q(d)}`,model_delete:`excluiu o modelo ${q(d)}`,
    goal_alert:`disparou um alerta de meta: ${esc(d)}`,report_sent:`enviou o relatório mensal (${esc(d)} ${d==='1'?'e-mail':'e-mails'})`,
    alerts_on:'ligou os alertas de meta',alerts_off:'desligou os alertas de meta',report_on:'ligou o relatório mensal',report_off:'desligou o relatório mensal',
  };
  return map[a.action]||esc(a.action);
}
async function tpAction(action,data,msg){
  try{
    const r=await api('team.php?action='+action,{team_id:tpSelected,...data});
    if(msg)showToast(msg);
    await afterTeamChange(tpSelected);
    return r;
  }catch(e){showToast(e.message);return null;}
}
function editTeamInfo(){
  const t=tpTeam;if(!t)return;
  libModal(`<div class="exp-title">Editar equipe</div>
    <label class="lib-field-lbl" for="te-name">Nome</label><input class="lib-field" id="te-name" maxlength="120" value="${esc(t.name)}">
    <label class="lib-field-lbl" for="te-desc">Descrição</label><textarea class="lib-field" id="te-desc" rows="3" maxlength="500" placeholder="Para que serve esta equipe?">${esc(t.description||'')}</textarea>
    <div class="lib-modal-actions"><button class="exp-cancel" onclick="libModalClose()">Cancelar</button><button class="lib-primary" id="te-save">Salvar</button></div>`);
  document.getElementById('te-name').focus();
  document.getElementById('te-save').addEventListener('click',async ev=>{
    ev.target.disabled=true;
    const r=await tpAction('update',{name:document.getElementById('te-name').value,description:document.getElementById('te-desc').value},'Equipe atualizada.');
    if(r)libModalClose();else ev.target.disabled=false;
  });
}
(function(){
  const page=document.getElementById('teams-page');
  page.addEventListener('submit',async e=>{
    e.preventDefault();
    const f=e.target,btn=f.querySelector('button');btn.disabled=true;
    try{
      if(f.id==='tp-create-form'){
        const r=await api('team.php?action=create',{name:document.getElementById('tp-new-name').value});
        f.reset();showToast(`Equipe "${r.team.name}" criada. Convide as pessoas pelo e-mail ou pelo link.`);
        await afterTeamChange(r.team.id);
      }else if(f.id==='tp-join-form'){
        const r=await api('team.php?action=join',{code:document.getElementById('tp-join-code').value});
        f.reset();showToast(`Você entrou na equipe "${r.team.name}".`);
        await afterTeamChange(r.team.id);
      }else if(f.id==='tp-invite-form'){
        const email=document.getElementById('tp-inv-email').value.trim();
        const r=await tpAction('invite',{email,role:document.getElementById('tp-inv-role').value});
        if(r)showToast(r.registered?`Convite enviado para ${email}.`:`Convite enviado. ${email} ainda não tem conta: o convite aparece quando se cadastrar.`);
      }
    }catch(er){showToast(er.message);}
    btn.disabled=false;
  });
  page.addEventListener('click',async e=>{
    const open=e.target.closest('[data-tp-open]');
    if(open){tpSelected=Number(open.dataset.tpOpen);renderTeamsPage();return;}
    const copy=e.target.closest('[data-copy]');
    if(copy){try{await navigator.clipboard.writeText(copy.dataset.copy);}catch(er){}showToast('Link de convite copiado.');return;}
    const ci=e.target.closest('[data-cancel-invite]');
    if(ci){await tpAction('invite_cancel',{invite_id:Number(ci.dataset.cancelInvite)},'Convite cancelado.');return;}
    const rm=e.target.closest('[data-remove-user]');
    if(rm){
      const name=rm.closest('.team-member').querySelector('.tm-name').textContent;
      if(confirm(`Remover ${name} da equipe? Os itens que essa pessoa compartilhou deixam de ser da equipe.`))await tpAction('remove',{user_id:Number(rm.dataset.removeUser)},'Pessoa removida da equipe.');
      return;
    }
    const t=e.target.closest('[data-tp]');if(!t)return;
    const a=t.dataset.tp,team=tpTeam;
    if(a==='edit')editTeamInfo();
    else if(a==='code'){if(confirm('Gerar um novo código? O código e o link atuais deixam de funcionar.'))await tpAction('code',{},'Novo código gerado.');}
    else if(a==='report'){
      if(!confirm('Enviar o relatório mensal agora para todos os membros?'))return;
      const r=await tpAction('report_now',{});
      if(r)showToast(`Relatório enviado para ${r.sent} ${r.sent===1?'pessoa':'pessoas'}.`);
    }else if(a==='leave'){
      if(confirm(`Sair da equipe "${team.name}"? Os itens que você compartilhou deixam de ser da equipe. Se você for a última pessoa, a equipe é apagada.`))
        await tpAction('leave',{},'Você saiu da equipe.');
    }else if(a==='delete'){
      const typed=prompt(`Excluir a equipe "${team.name}" para todos? Os itens voltam a ser só de quem os criou; modelos, convites e atividade da equipe são apagados.\n\nPara confirmar, digite o nome da equipe:`);
      if(typed===null)return;
      if(typed.trim()!==team.name){showToast('O nome não confere. Nada foi excluído.');return;}
      await tpAction('delete',{},'Equipe excluída.');
    }
  });
  page.addEventListener('change',async e=>{
    const opt=e.target.closest('[data-team-opt]');
    if(opt){await tpAction('settings',{[opt.dataset.teamOpt]:opt.checked},opt.checked?'Opção ligada.':'Opção desligada.');return;}
    const s=e.target.closest('[data-role-user]');
    if(s)await tpAction('role',{user_id:Number(s.dataset.roleUser),role:s.value},'Papel atualizado.');
  });
})();

// Modelos da equipe: salvar/excluir no servidor (m.team = id da equipe)
async function teamSaveModel(m){
  try{
    const {model}=await api('models.php?action=team_save',{team_id:m.team,model:{id:m.id,name:m.name,desc:m.desc,fields:m.fields}});
    const idx=MODELS.findIndex(x=>x.id===model.id&&x.team===model.team);
    const merged={...model,available:true,sample:null};
    if(idx>=0)MODELS[idx]=merged;else MODELS.push(merged);
    if(activeModel&&activeModel.id===model.id)activeModel=merged;
    return true;
  }catch(e){showToast('Não foi possível salvar o modelo da equipe: '+e.message);return false;}
}
async function shareModelWithTeam(m){
  const opts=editableTeams();
  if(!opts.length)return;
  let tid;
  if(opts.length===1)tid=confirm(`Copiar o modelo "${m.name}" para a equipe "${opts[0].name}"? Todos os membros poderão usá-lo.`)?opts[0].id:undefined;
  else tid=await pickTeam(`Copiar "${m.name}" para qual equipe?`,opts);
  if(tid==null)return;
  if(await teamSaveModel({...m,id:'team_'+Date.now(),team:tid})){buildModelGrid();showToast(`Modelo "${m.name}" agora está na equipe "${teamById(tid).name}".`);}
}

// ── Administração do sistema (só administradores gerais) ──────────
let adTab='overview',adQ='',adFilter='',adPage=1,adTeamQ='';
const ADMIN_ACTIONS={user_block:'bloqueou',user_unblock:'desbloqueou',admin_grant:'tornou administrador(a)',
  admin_revoke:'tirou o acesso de administrador de',user_password:'gerou uma senha temporária para',user_delete:'excluiu a conta de',
  team_delete:'excluiu a equipe',register_open:'abriu os novos cadastros',register_close:'fechou os novos cadastros'};
const fmtDate=d=>d?new Date(d).toLocaleDateString('pt-BR'):'—';
const fmtDateTime=d=>d?new Date(d).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}):'nunca';
async function openAdminPage(tab){
  if(!currentUser||!currentUser.isAdmin)return;
  openPage('admin-page');
  setAdTab(tab||adTab);
}
function setAdTab(t){
  adTab=t;
  document.querySelectorAll('[data-ad-tab]').forEach(b=>{const on=b.dataset.adTab===t;b.classList.toggle('on',on);b.setAttribute('aria-selected',on);});
  renderAdmin();
}
async function renderAdmin(){
  const body=document.getElementById('ad-body');
  if(!body.querySelector('.ad-keep'))body.innerHTML='<div class="cm-empty">Carregando…</div>';
  try{
    if(adTab==='overview')body.innerHTML=adOverviewHtml(await api('admin.php?action=overview'));
    else if(adTab==='users')adRenderUsers(await api(`admin.php?action=users&q=${encodeURIComponent(adQ)}&filter=${adFilter}&page=${adPage}`));
    else if(adTab==='teams')adRenderTeams(await api(`admin.php?action=teams&q=${encodeURIComponent(adTeamQ)}`));
    else if(adTab==='errors')adRenderErrors(await api('admin.php?action=errors'));
    else body.innerHTML=adLogHtml(await api('admin.php?action=log'));
  }catch(e){body.innerHTML=`<div class="cm-empty">${esc(e.message)}</div>`;}
}
function adOverviewHtml({stats:s,system:y,settings}){
  const card=(n,l,sub='')=>`<div class="ad-stat"><b>${n.toLocaleString('pt-BR')}</b><span>${l}</span>${sub?`<small>${sub}</small>`:''}</div>`;
  const row=(l,v,warn)=>`<div class="set-row"><div class="set-row-info"><div class="set-row-label">${l}</div></div><div class="set-row-value${warn?' ad-warn':''}">${v}</div></div>`;
  return `<div class="ad-stats">
      ${card(s.users,'usuários',`+${s.usersNew30} nos últimos 30 dias`)}${card(s.active7,'entraram nos últimos 7 dias')}
      ${card(s.teams,'equipes')}${card(s.items,'itens na biblioteca',`+${s.items30} nos últimos 30 dias`)}
      ${card(s.shared,'links públicos ativos')}${card(s.comments,'comentários')}${card(s.models,'modelos personalizados')}
      ${card(s.admins,'administradores')}${card(s.blocked,'contas bloqueadas')}</div>
    <div class="ad-cols">
      <section class="set-card"><div class="set-card-title">Configurações</div>
        <div class="set-row"><div class="set-row-info"><div class="set-row-label">Novos cadastros</div>
          <div class="set-row-desc">Desligado: só entra quem tiver convite de uma equipe.</div></div>
          <label class="set-toggle"><input type="checkbox" id="ad-allow-register" ${settings.allow_register?'checked':''} aria-label="Permitir novos cadastros"><span class="set-toggle-track"></span></label></div>
      </section>
      <section class="set-card"><div class="set-card-title">Sistema</div>
        ${row('Banco de dados',esc(y.db))}${row('PHP',esc(y.php))}
        ${row('Modo de teste',y.debug?'Ligado — e-mails não são enviados':'Desligado',y.debug)}
        ${row('Remetente dos e-mails',esc(y.mailFrom),/seudominio/.test(y.mailFrom))}
        ${row('Relatório mensal (agendamento)',y.cronLast?`última execução ${fmtDateTime(y.cronLast)}`:'nunca executado',!y.cronLast)}
        ${row('Chave do agendamento por endereço',y.cronKey?'configurada':'não configurada')}
        ${row('Arquivos guardados',`${y.storageMB.toLocaleString('pt-BR')} MB`)}${row('Endereço',esc(y.appUrl))}${row('Versão do banco',y.schema)}
      </section>
    </div>`;
}
function adRenderUsers({users,total,page,pages}){
  const body=document.getElementById('ad-body');
  const head=body.querySelector('#ad-user-tools')?'':`<div class="ad-tools ad-keep" id="ad-user-tools">
      <input class="lib-field" type="search" id="ad-q" placeholder="Buscar por nome ou e-mail" value="${esc(adQ)}" aria-label="Buscar usuários">
      <div class="seg" role="group" aria-label="Filtrar">${[['','Todos'],['admins','Administradores'],['blocked','Bloqueados']].map(([k,l])=>`<button class="seg-btn${adFilter===k?' on':''}" data-ad-filter="${k}">${l}</button>`).join('')}</div>
    </div><div id="ad-users"></div>`;
  if(head)body.innerHTML=head;
  document.querySelectorAll('[data-ad-filter]').forEach(b=>b.classList.toggle('on',b.dataset.adFilter===adFilter));
  document.getElementById('ad-users').innerHTML=`<div class="ad-count">${total} ${total===1?'usuário':'usuários'}</div>
    <div class="ad-table-wrap"><table class="ad-table"><thead><tr><th>Pessoa</th><th>Cadastro</th><th>Último acesso</th><th>Equipes</th><th>Itens</th><th>Situação</th><th><span class="sr-only">Ações</span></th></tr></thead><tbody>
    ${users.map(u=>`<tr class="${u.blocked?'is-blocked':''}"><td><div class="ad-user"><span class="team-avatar sm">${esc(initials(u.name))}</span><div><strong>${esc(u.name)}${u.me?' <small>(você)</small>':''}</strong><small>${esc(u.email)}</small></div></div></td>
      <td>${fmtDate(u.created)}</td><td>${fmtDateTime(u.lastLogin)}</td><td>${u.teams}</td><td>${u.items}</td>
      <td>${u.isAdmin?'<span class="ad-tag admin">Administrador</span>':''}${u.blocked?'<span class="ad-tag blocked">Bloqueado</span>':''}${!u.isAdmin&&!u.blocked?'<span class="ad-tag">Ativo</span>':''}</td>
      <td><div class="ad-actions">${u.me?'':`
        <button class="set-plain-btn" data-ad-user="${u.id}" data-act="${u.blocked?'unblock':'block'}">${u.blocked?'Desbloquear':'Bloquear'}</button>
        <button class="set-plain-btn" data-ad-user="${u.id}" data-act="${u.isAdmin?'unadmin':'admin'}">${u.isAdmin?'Tirar admin':'Tornar admin'}</button>
        <button class="set-plain-btn" data-ad-user="${u.id}" data-act="password">Senha temporária</button>
        <button class="lib-icon-btn danger" data-ad-user="${u.id}" data-act="delete" data-email="${esc(u.email)}" title="Excluir conta" aria-label="Excluir a conta de ${esc(u.name)}">${ICON_TRASH}</button>`}</div></td></tr>`).join('')}
    </tbody></table></div>
    ${pages>1?`<div class="ad-pager"><button class="set-plain-btn" data-ad-page="${page-1}" ${page<=1?'disabled':''}>← Anterior</button><span>Página ${page} de ${pages}</span><button class="set-plain-btn" data-ad-page="${page+1}" ${page>=pages?'disabled':''}>Próxima →</button></div>`:''}`;
}
// Registro de erros: erros do servidor e do navegador, do mais novo para o mais antigo
function adRenderErrors({errors}){
  const body=document.getElementById('ad-body');
  const when=d=>d?new Date(d.replace(' ','T')+'Z').toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'medium'}):'';
  body.innerHTML=`<div class="ad-err-head"><span>${errors.length} ${errors.length===1?'erro registrado':'erros registrados'} (últimos 200)</span>
      <button class="exp-cancel" id="ad-err-clear" type="button" style="width:auto"${errors.length?'':' disabled'}>Limpar registro</button></div>
    ${errors.length?`<div class="ad-table-wrap"><table class="ad-table ad-err-table"><thead><tr><th>Quando</th><th>Origem</th><th>Mensagem</th><th>Onde</th><th>Rota</th></tr></thead><tbody>
      ${errors.map(e=>`<tr><td>${esc(when(e.date))}</td><td>${esc(e.source||'')}</td>
        <td class="ad-err-msg" title="${esc(e.stack||'')}">${esc(e.message||'')}</td>
        <td>${esc([e.file,e.line].filter(Boolean).join(':'))}</td><td>${esc(e.route||e.url||'')}</td></tr>`).join('')}
      </tbody></table></div>`:'<div class="cm-empty">Nenhum erro registrado. Tudo certo por aqui.</div>'}`;
  document.getElementById('ad-err-clear')?.addEventListener('click',async()=>{
    if(!confirm('Apagar todo o registro de erros?'))return;
    try{await api('admin.php?action=errors_clear',{});renderAdmin();}catch(e){showToast(e.message);}
  });
}
function adRenderTeams({teams}){
  const body=document.getElementById('ad-body');
  if(!body.querySelector('#ad-team-tools'))body.innerHTML=`<div class="ad-tools ad-keep" id="ad-team-tools"><input class="lib-field" type="search" id="ad-tq" placeholder="Buscar equipe pelo nome" value="${esc(adTeamQ)}" aria-label="Buscar equipes"></div><div id="ad-teams"></div>`;
  document.getElementById('ad-teams').innerHTML=`<div class="ad-count">${teams.length} ${teams.length===1?'equipe':'equipes'}</div>
    ${teams.length?`<div class="ad-table-wrap"><table class="ad-table"><thead><tr><th>Equipe</th><th>Membros</th><th>Itens</th><th>Modelos</th><th>Criada</th><th>Última atividade</th><th><span class="sr-only">Ações</span></th></tr></thead><tbody>
    ${teams.map(t=>`<tr><td><div class="ad-user"><span class="team-avatar sm">${esc(initials(t.name))}</span><div><strong>${esc(t.name)}</strong><small>${esc(t.description||'')}</small></div></div></td>
      <td>${t.members}</td><td>${t.items}</td><td>${t.models}</td><td>${fmtDate(t.created)}</td><td>${fmtDateTime(t.lastActivity)}</td>
      <td><div class="ad-actions"><button class="set-plain-btn" data-ad-team="${t.id}" data-act="members" data-name="${esc(t.name)}">Membros</button>
        <button class="lib-icon-btn danger" data-ad-team="${t.id}" data-act="delete" data-name="${esc(t.name)}" title="Excluir equipe" aria-label="Excluir a equipe ${esc(t.name)}">${ICON_TRASH}</button></div></td></tr>`).join('')}
    </tbody></table></div>`:'<div class="cm-empty">Nenhuma equipe encontrada.</div>'}`;
}
function adLogHtml({log}){
  return `<section class="set-card"><div class="set-card-title">Ações dos administradores</div>
    <div class="team-activity ad-log">${log.length?log.map(l=>`<div class="ta-item"><span class="ta-who">${esc(l.who||'—')}</span> ${ADMIN_ACTIONS[l.action]||esc(l.action)} ${l.detail?`<strong>${esc(l.detail)}</strong>`:''}<span class="ta-date">${fmtDateTime(l.date)}</span></div>`).join(''):'<div class="cm-empty">Nenhuma ação registrada.</div>'}</div></section>`;
}
(function(){
  const page=document.getElementById('admin-page'),body=document.getElementById('ad-body');
  page.querySelectorAll('[data-ad-tab]').forEach(b=>b.addEventListener('click',()=>setAdTab(b.dataset.adTab)));
  let timer=null;
  body.addEventListener('input',e=>{
    if(e.target.id!=='ad-q'&&e.target.id!=='ad-tq')return;
    clearTimeout(timer);
    timer=setTimeout(()=>{if(e.target.id==='ad-q'){adQ=e.target.value.trim();adPage=1;}else adTeamQ=e.target.value.trim();renderAdmin();},300);
  });
  body.addEventListener('change',async e=>{
    if(e.target.id!=='ad-allow-register')return;
    try{await api('admin.php?action=settings',{allow_register:e.target.checked});showToast(e.target.checked?'Novos cadastros abertos.':'Novos cadastros fechados: só entra quem tiver convite.');}
    catch(er){showToast(er.message);e.target.checked=!e.target.checked;}
  });
  body.addEventListener('click',async e=>{
    const f=e.target.closest('[data-ad-filter]');
    if(f){adFilter=f.dataset.adFilter;adPage=1;renderAdmin();return;}
    const pg=e.target.closest('[data-ad-page]');
    if(pg){adPage=Number(pg.dataset.adPage);renderAdmin();return;}
    const u=e.target.closest('[data-ad-user]');
    if(u){
      const id=Number(u.dataset.adUser),act=u.dataset.act,name=u.closest('tr').querySelector('strong').textContent;
      try{
        if(act==='block'||act==='unblock'){
          if(act==='block'&&!confirm(`Bloquear ${name}? A pessoa é desconectada na hora e não consegue mais entrar.`))return;
          await api('admin.php?action=user_update',{user_id:id,blocked:act==='block'});showToast(act==='block'?'Conta bloqueada.':'Conta desbloqueada.');
        }else if(act==='admin'||act==='unadmin'){
          if(act==='admin'&&!confirm(`Tornar ${name} administrador(a) do sistema? Terá acesso a esta área e a todas as contas.`))return;
          await api('admin.php?action=user_update',{user_id:id,is_admin:act==='admin'});showToast(act==='admin'?'Agora é administrador(a).':'Acesso de administrador removido.');
        }else if(act==='password'){
          if(!confirm(`Gerar uma senha temporária para ${name}? A senha atual deixa de funcionar.`))return;
          const r=await api('admin.php?action=user_password',{user_id:id});
          libModal(`<div class="exp-title">Senha temporária</div><div class="exp-sub">Envie para ${esc(name)} por um canal seguro. Ela aparece <strong>só agora</strong>; a pessoa pode trocá-la depois.</div>
            <div class="lib-share-row"><input class="lib-field ad-pass" id="ad-pass" readonly value="${esc(r.password)}"><button class="lib-primary" id="ad-pass-copy">Copiar</button></div>
            <div class="lib-modal-actions"><button class="exp-cancel" onclick="libModalClose()">Fechar</button></div>`);
          document.getElementById('ad-pass-copy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(r.password);}catch(er){document.getElementById('ad-pass').select();document.execCommand('copy');}showToast('Senha copiada.');});
          return;
        }else if(act==='delete'){
          const typed=prompt(`Excluir a conta de ${name} para sempre? Os itens, modelos e comentários dessa pessoa são apagados.\n\nPara confirmar, digite o e-mail: ${u.dataset.email}`);
          if(typed===null)return;
          if(typed.trim().toLowerCase()!==u.dataset.email.toLowerCase()){showToast('O e-mail não confere. Nada foi excluído.');return;}
          await api('admin.php?action=user_delete',{user_id:id});showToast('Conta excluída.');
        }
        renderAdmin();
      }catch(er){showToast(er.message);}
      return;
    }
    const t=e.target.closest('[data-ad-team]');
    if(t){
      const id=Number(t.dataset.adTeam),name=t.dataset.name;
      try{
        if(t.dataset.act==='members'){
          const {members}=await api('admin.php?action=team&id='+id);
          libModal(`<div class="exp-title">Membros de ${esc(name)}</div><div class="cm-list">${members.map(m=>`<div class="team-member"><span class="team-avatar sm">${esc(initials(m.name))}</span><div class="tm-info"><div class="tm-name">${esc(m.name)}</div><div class="tm-mail">${esc(m.email)}</div></div><span class="team-role">${ROLE_LABEL[m.role]}</span></div>`).join('')}</div>
            <div class="lib-modal-actions"><button class="exp-cancel" onclick="libModalClose()">Fechar</button></div>`);
        }else{
          const typed=prompt(`Excluir a equipe "${name}" para todos os membros? Os itens voltam a ser só de quem os criou; modelos, convites e atividade da equipe são apagados.\n\nPara confirmar, digite o nome da equipe:`);
          if(typed===null)return;
          if(typed.trim()!==name){showToast('O nome não confere. Nada foi excluído.');return;}
          await api('admin.php?action=team_delete',{team_id:id});showToast('Equipe excluída.');renderAdmin();
        }
      }catch(er){showToast(er.message);}
    }
  });
})();

async function enterApp(user){
  currentUser=user;
  activeModel=null;
  updateAdminNav();
  await loadTeams();
  await loadCustomModels();
  fetchLibrary();
  capsuleSync();
  showUploadScreen();
  // Link de convite: ?equipe=CODIGO abre a página Equipes com o código preenchido; senão, a tela Início
  const code=new URLSearchParams(location.search).get('equipe');
  if(code){history.replaceState(null,'',location.pathname);openTeamsPage(code.toUpperCase());}
  else{
    openHome();
    // Primeiro acesso: a cápsula apresenta o sistema (depois, o tutorial fica no botão da tela Início)
    if(!tourDone())setTimeout(startTour,700);
  }
}
// Itens de navegação da administração (só para administradores do sistema)
function updateAdminNav(){
  const on=!!(currentUser&&currentUser.isAdmin);
  ['sidebar-admin-btn','menu-admin-btn'].forEach(id=>{const b=document.getElementById(id);if(b)b.hidden=!on;});
}
// ── Erros do navegador: vão para o registro do servidor (aba Erros, em Administração) ──
// Limite de 20 por página e nada repetido, para não entupir o registro
let clientErrCount=0;
const clientErrSeen=new Set();
function reportClientError(message,extra){
  if(clientErrCount>=20)return;
  const key=String(message).slice(0,120);
  if(clientErrSeen.has(key))return;
  clientErrSeen.add(key);clientErrCount++;
  fetch('api/log.php?action=client',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:String(message),url:location.href,...extra}),keepalive:true}).catch(()=>{});
}
addEventListener('error',e=>reportClientError(e.message||'Erro de script',{source:e.filename||'',line:e.lineno||'',stack:(e.error&&e.error.stack)||''}));
addEventListener('unhandledrejection',e=>{const r=e.reason;reportClientError(r&&r.message?r.message:String(r),{stack:(r&&r.stack)||''});});

// ── Personalização da Cápsula: página própria, salva na conta da pessoa ──
// Grade: corpo com 16×32 pixels (olhos nas linhas 14–15, boca nas 18–19). Acessórios com y negativo saem pelo overflow visível.
// Ordem de desenho (resolve as sobreposições): corpo → bigode → óculos → boca → destaque → cabelo → chapéu.
const CAPSULE_SKINS={
  classic:{name:'Clássica',p:'#7C3AED',l:'#C4B5FD',q:'#5B21B6'},
  menta:{name:'Menta',p:'#10B981',l:'#A7F3D0',q:'#047857'},
  sol:{name:'Sol',p:'#F59E0B',l:'#FDE68A',q:'#B45309'},
  rosa:{name:'Rosa',p:'#EC4899',l:'#FBCFE8',q:'#BE185D'},
  noite:{name:'Noite',p:'#1E3A8A',l:'#60A5FA',q:'#172554'},
  lima:{name:'Lima',p:'#84CC16',l:'#D9F99D',q:'#4D7C0F'},
  branco:{name:'Branca',p:'#CBD5E1',l:'#FFFFFF',q:'#64748B'},
  ceu:{name:'Céu',p:'#38BDF8',l:'#BAE6FD',q:'#0369A1'},
  grafite:{name:'Grafite',p:'#4B5563',l:'#D1D5DB',q:'#1F2937'},
};
const CAPSULE_GLASSES={none:'Sem óculos',redondos:'Redondos',quadrados:'Quadrados',sol:'Escuros'};
const CAPSULE_MOUTH={padrao:'Padrão',sorriso:'Sorriso',surpresa:'Surpresa',neutro:'Neutra'};
const CAPSULE_HAIR={none:'Sem cabelo',curto:'Curto',topete:'Topete',cachinhos:'Cachinhos',coque:'Coque',longo:'Longo',moicano:'Moicano',bob:'Bob'};
const CAPSULE_HAIR_COLORS={'#5B3A1A':'Castanho','#111827':'Preto','#F59E0B':'Loiro','#DC2626':'Ruivo','#EC4899':'Rosa','#3B82F6':'Azul','#9CA3AF':'Grisalho'};
const CAPSULE_HAT={none:'Sem chapéu',cartola:'Cartola',bone:'Boné',coroa:'Coroa',festa:'Festa',capacete:'Capacete',palha:'Palha',gorro:'Gorro'};
const CAPSULE_MUSTACHE={none:'Sem bigode',simples:'Simples',fino:'Fino',curvado:'Curvado',guidao:'Guidão',grosso:'Grosso',barba:'Barba',cavanhaque:'Cavanhaque'};
const CAPSULE_MUSTACHE_COLORS={'#111827':'Preto','#78350F':'Castanho','#F59E0B':'Dourado','#9CA3AF':'Grisalho','#DC2626':'Vermelho','#7C3AED':'Roxo','#3B82F6':'Azul'};
const CAPSULE_HALO={'#FFFFFF':'Branco','#FBBF24':'Dourado','#67E8F9':'Neon',nenhum:'Sem destaque'};
// Roupas: desenhadas no corpo, por baixo do rosto e dos acessórios. A cor da roupa vale para as peças coloridas.
const CAPSULE_OUTFIT={none:'Sem roupa',gravata:'Gravata',borboleta:'Gravata-borboleta',cachecol:'Cachecol',listrada:'Camiseta listrada',terno:'Terno',jaleco:'Jaleco',colete:'Colete de segurança',avental:'Avental',moletom:'Moletom',capa:'Capa'};
const CAPSULE_OUTFIT_COLORS={'#DC2626':'Vermelho','#2563EB':'Azul','#059669':'Verde','#F59E0B':'Amarelo','#EC4899':'Rosa','#7C3AED':'Roxo','#111827':'Preto'};
const OUTFIT_DARK={'#DC2626':'#991B1B','#2563EB':'#1E40AF','#059669':'#065F46','#F59E0B':'#B45309','#EC4899':'#BE185D','#7C3AED':'#5B21B6','#111827':'#000000'};
const CAPSULE_DEFAULT={skin:'classic',glasses:'none',mouth:'padrao',hair:'none',hairColor:'#5B3A1A',hat:'none',mustache:'none',mustacheColor:'#111827',halo:'#FFFFFF',outfit:'none',outfitColor:'#DC2626'};
const CAPSULE_OPTIONS={skin:CAPSULE_SKINS,glasses:CAPSULE_GLASSES,mouth:CAPSULE_MOUTH,hair:CAPSULE_HAIR,hairColor:CAPSULE_HAIR_COLORS,hat:CAPSULE_HAT,mustache:CAPSULE_MUSTACHE,mustacheColor:CAPSULE_MUSTACHE_COLORS,halo:CAPSULE_HALO,outfit:CAPSULE_OUTFIT,outfitColor:CAPSULE_OUTFIT_COLORS};
// Grupos (rótulo e, quando é cor, a bolinha de cada opção)
const CAPSULE_GROUPS=[
  {key:'skin',label:'Cor do corpo',swatch:k=>CAPSULE_SKINS[k].p},
  {key:'glasses',label:'Óculos'},
  {key:'mouth',label:'Boca'},
  {key:'hair',label:'Cabelo'},
  {key:'hairColor',label:'Cor do cabelo',swatch:k=>k},
  {key:'hat',label:'Chapéu'},
  {key:'mustache',label:'Bigode'},
  {key:'mustacheColor',label:'Cor do bigode',swatch:k=>k},
  {key:'halo',label:'Destaque dos acessórios',swatch:k=>k==='nenhum'?null:k},
  {key:'outfit',label:'Roupa'},
  {key:'outfitColor',label:'Cor da roupa',swatch:k=>k},
];
// Abas da página, cada uma com os grupos que mostra
const AVATAR_TABS=[
  {id:'corpo',label:'Corpo',groups:['skin']},
  {id:'roupa',label:'Roupa',groups:['outfit','outfitColor']},
  {id:'rosto',label:'Rosto',groups:['glasses','mouth']},
  {id:'cabelo',label:'Cabelo',groups:['hair','hairColor']},
  {id:'chapeu',label:'Chapéu',groups:['hat']},
  {id:'bigode',label:'Bigode',groups:['mustache','mustacheColor']},
  {id:'destaque',label:'Destaque',groups:['halo']},
];
// Chapéus que cobrem a cabeça: o cabelo de cima some por baixo deles (fica só nas laterais)
const HAT_COVERS=['cartola','bone','capacete','gorro','palha'];
// Cores fixas da arte. Z (cabelo) e D (bigode) mudam conforme a escolha.
const CAPSULE_ART_COLORS={'#':'#111827',R:'#DC2626',r:'#991B1B',Y:'#FBBF24',y:'#B45309',G:'#FACC15',g:'#CA8A04',K:'#EC4899',B:'#3B82F6'};
const CAPSULE_ART={
  hair:{
    curto:{y:6,rows:['    ZZZZZZZZ    ','   ZZZZZZZZZZ   ']},
    topete:{y:4,rows:['      Z  Z      ','     ZZZZZZ     ','    ZZZZZZZZ    ','   ZZZZZZZZZZ   ']},
    cachinhos:{y:5,rows:['   ZZ  ZZ  ZZ   ','  ZZZZZZZZZZZZ  ','  ZZZZZZZZZZZZ  ']},
    coque:{y:2,rows:['      ZZZZ      ','     ZZZZZZ     ','     ZZZZZZ     ','      ZZZZ      ','    ZZZZZZZZ    ','   ZZZZZZZZZZ   ']},
    longo:{y:6,rows:['    ZZZZZZZZ    ','   ZZZZZZZZZZ   '],sides:true},
    moicano:{y:3,rows:['      ZZZZ      ','      ZZZZ      ','      ZZZZ      ','      ZZZZ      ','      ZZZZ      ']},
    bob:{y:6,rows:['   ZZZZZZZZZZ   ','  ZZZZZZZZZZZZ  ','  ZZ        ZZ  ','  ZZ        ZZ  ','  ZZ        ZZ  ']},
  },
  hat:{
    cartola:{y:2,rows:['     ######     ','     ######     ','     ######     ','     ######     ','     RRRRRR     ','  ############  ']},
    bone:{y:5,rows:['    RRRRRRRR    ','   RRRRRRRRRR   ','        rrrrrrrr']},
    coroa:{y:5,rows:['   Y  Y  Y  Y   ','   YYYYYYYYYY   ','   yyyyyyyyyy   ']},
    festa:{y:2,rows:['       GG       ','       KK       ','      KKKK      ','     KKKKKK     ','    BBBBBBBB    ','    KKKKKKKK    ']},
    capacete:{y:5,rows:['    GGGGGGGG    ','   GGGGGGGGGG   ','  gggggggggggggg']},
    palha:{y:5,rows:['     YYYYYY     ','     YYYYYY     ','  yyyyyyyyyyyyyy  ']},
    gorro:{y:5,rows:['     BBBBBB     ','    BBBBBBBB    ','   YYYYYYYYYYYY   ']},
  },
  // Bigodes sempre a partir da linha 17: abaixo das lentes (até a 16) e acima da boca (18–19)
  mustache:{
    simples:{y:17,rows:['     DDDDDD     ']},
    fino:{y:17,rows:['      DDDD      ']},
    curvado:{y:17,rows:['    DDDDDDDD    ','    D      D    ']},
    guidao:{y:17,rows:['   DDDDDDDDDDDD   ','   D        D   ']},
    grosso:{y:17,rows:['    DDDDDDDD    ','    DD    DD    ']},
    barba:{y:17,rows:['   DDDDDDDDDDDD   ','   DD      DD   ','    DD    DD    ','     DD  DD     ']},
    cavanhaque:{y:20,rows:['      DDDD      ','       DD       ']},
  },
};
// Corpo em grade fina: cada pixel do desenho original vira 2×2; olhos com brilho
let capsuleBodyCache=null;
function capsuleBody(){
  if(capsuleBodyCache)return capsuleBodyCache;
  const rows=[];
  IG_PILL.forEach(r=>{const line=[...r].flatMap(c=>[c,c]);rows.push(line.slice());rows.push(line.slice());});
  rows[6][4]='W';rows[6][10]='W';
  capsuleBodyCache=rows;
  return capsuleBodyCache;
}
// Roupa: mapa "x,y" → cor. Pinta só dentro do corpo (nunca o contorno), exceto a capa, que sai pelas laterais.
// Grade do corpo: y 8–39; parte branca até a linha 23, roxa da 24 à 39; interior de x 2 a 13.
function capsuleOutfit(cfg){
  const m=new Map(),B=capsuleBody();
  const O=cfg.outfitColor,od=OUTFIT_DARK[O]||O,W='#F8FAFC',w='#CBD5E1';
  const cell=(x,y)=>{const r=B[y-8];return r?r[x]:undefined;};
  const inside=(x,y)=>{const c=cell(x,y);return !!c&&c!=='.'&&c!=='D';};
  const set=(x,y,c)=>{if(c&&inside(x,y))m.set(x+','+y,c);};
  const fill=(y0,y1,fn)=>{for(let y=y0;y<=y1;y++)for(let x=0;x<16;x++)set(x,y,fn(x,y));};
  // Desenho em linhas de texto: O = cor da roupa, o = tom escuro, W = branco, w = cinza
  const rows=(y0,list)=>list.forEach((line,i)=>[...line].forEach((ch,x)=>set(x,y0+i,{O,o:od,W,w}[ch])));
  switch(cfg.outfit){
    case 'gravata':
      rows(23,['      OOOO','       oo','      OOOO','      OOOO','     OOOOOO','     OOOOOO','      OOOO','       OO']);break;
    case 'borboleta':
      rows(22,['   OOO    OOO','   OOOOooOOOO','   OOO    OOO']);break;
    case 'cachecol':
      rows(21,['  OoOoOoOoOoOo','  oOoOoOoOoOoO','  OoOoOoOoOoOo','          oO','          Oo','          oO','          Oo','          OO']);break;
    case 'listrada':
      fill(24,37,(x,y)=>y%4<2?O:W);break;
    case 'terno':
      fill(22,37,(x,y)=>{
        if(x>=7&&x<=8&&y<=30)return y===22?od:O;                 // gravata
        if(y<=26&&Math.abs(x-7.5)<=(27-y)*.6)return W;            // camisa em V
        if(x===6&&(y===31||y===34))return '#9CA3AF';              // botões
        return '#1F2937';
      });break;
    case 'jaleco':
      fill(22,37,(x,y)=>{
        if(x>=7&&x<=8)return y<=27?O:W;                           // camisa colorida na gola
        if((x===6||x===9)&&y<=28)return w;                        // lapelas
        if(y===30&&x>=3&&x<=5||y===31&&(x===3||x===5))return w;   // bolso
        if(x===4&&y===29)return O;                                // caneta no bolso
        return W;
      });break;
    case 'colete':
      fill(24,37,(x,y)=>x>=7&&x<=8?null:(y===28||y===29||y===33)?'#FDE047':'#F97316');break;
    case 'avental':
      fill(22,37,(x,y)=>{
        if(y<=25)return x===4||x===11?w:null;                     // alças
        if(x<4||x>11)return null;
        return y===31&&x>=6&&x<=9?od:O;                           // bolso
      });break;
    case 'moletom':
      fill(22,37,(x,y)=>{
        if(y<=23)return od;                                       // capuz em volta do pescoço
        if((x===6||x===9)&&y<=27)return W;                        // cordões
        if(y>=31&&y<=33&&x>=5&&x<=10)return od;                   // bolso canguru
        return O;
      });break;
    case 'capa':
      for(let y=22;y<=39;y++){
        [0,1,14,15].forEach(x=>{if(cell(x,y)==='D')m.set(x+','+y,x===0||x===15?od:O);});
        if(y>=24&&y<=38){m.set('-1,'+y,od);m.set('16,'+y,od);}    // a capa sai pelas laterais
      }
      for(let x=2;x<=13;x++)if(inside(x,22))m.set(x+',22',O);      // gola
      break;
  }
  return m;
}
// Escolha da pessoa neste navegador (espelho da conta). Valor desconhecido volta ao padrão.
function capsuleCfg(){
  let saved={};
  try{saved=JSON.parse(localStorage.getItem('acredite.capsule')||'{}')||{};}catch(e){saved={};}
  const cfg={};
  Object.keys(CAPSULE_DEFAULT).forEach(k=>{
    const ok=saved[k]!==undefined&&Object.prototype.hasOwnProperty.call(CAPSULE_OPTIONS[k],saved[k]);
    cfg[k]=ok?saved[k]:CAPSULE_DEFAULT[k];
  });
  return cfg;
}
function capsuleSaveLocal(cfg){try{localStorage.setItem('acredite.capsule',JSON.stringify(cfg));}catch(e){}}
// Desenha a cápsula com uma escolha qualquer (usado também nas miniaturas da página)
function capsuleSvgFor(cfg,blink){
  const sk=CAPSULE_SKINS[cfg.skin];
  const C={D:'#0E1952',W:'#FFFFFF',E:'#0E1952',M:'#0E1952',P:sk.p,L:sk.l,Q:sk.q};
  if(blink)C.E=C.W;
  const put=(map,x,y,c)=>map.set(x+','+y,c);
  // Arte de cabelo, chapéu ou bigode, com filtro opcional (ex.: esconder o topo do cabelo sob o chapéu)
  const art=(def,dyn,filter)=>{
    const m=new Map();
    if(!def)return m;
    def.rows.forEach((line,i)=>[...line].forEach((ch,x)=>{
      if(ch===' ')return;
      const c=dyn[ch]||CAPSULE_ART_COLORS[ch];
      const y=def.y+i;
      if(c&&(!filter||filter(x,y)))put(m,x,y,c);
    }));
    if(def.sides)for(let y=8;y<28;y++)[0,1,14,15].forEach(x=>{if(!filter||filter(x,y))put(m,x,y,dyn.Z);});
    return m;
  };
  // Corpo
  const body=new Map();
  capsuleBody().forEach((row,y)=>row.forEach((ch,x)=>{if(C[ch])put(body,x,y+8,C[ch]);}));
  // Bigode e óculos (sobre o rosto)
  const mustache=art(CAPSULE_ART.mustache[cfg.mustache],{D:cfg.mustacheColor});
  const glasses=new Map();
  const frame={redondos:'#78350F',quadrados:'#111827',sol:'#111827'}[cfg.glasses];
  if(frame){
    const fill=cfg.glasses==='sol'?'#0F172A':null;
    const lens=(x0,x1,y0,y1)=>{
      for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++){
        const edge=x===x0||x===x1||y===y0||y===y1;
        const corner=(x===x0||x===x1)&&(y===y0||y===y1);
        if(edge&&!(cfg.glasses==='redondos'&&corner))put(glasses,x,y,frame);
        else if(fill)put(glasses,x,y,fill);
      }
    };
    lens(3,6,13,16);lens(9,12,13,16);
    put(glasses,7,14,frame);put(glasses,8,14,frame);
  }
  // Boca (quando não é a padrão, apaga a região e desenha a escolhida)
  const mouth=new Map();
  if(cfg.mouth!=='padrao'){
    const M=(cells)=>cells.forEach(([x,y])=>put(mouth,x,y,C.M));
    if(cfg.mouth==='sorriso')M([[5,18],[10,18],[6,19],[7,19],[8,19],[9,19]]);
    if(cfg.mouth==='surpresa')M([[7,18],[8,18],[6,19],[9,19],[7,20],[8,20]]);
    if(cfg.mouth==='neutro')M([[6,19],[7,19],[8,19],[9,19]]);
  }
  // Montagem: corpo < roupa < bigode < óculos < boca
  const final=new Map(body);
  capsuleOutfit(cfg).forEach((c,k)=>final.set(k,c));
  mustache.forEach((c,k)=>final.set(k,c));
  glasses.forEach((c,k)=>final.set(k,c));
  if(cfg.mouth!=='padrao'){
    for(let x=6;x<=9;x++)for(let y=18;y<=19;y++)final.set(x+','+y,'#FFFFFF');
    mouth.forEach((c,k)=>final.set(k,c));
  }
  // Rosto: nada de destaque pinta por cima de bigode, óculos ou boca
  const face=new Set([...mustache.keys(),...glasses.keys(),...mouth.keys()]);
  // Cabelo e chapéu: por cima do rosto. Com chapéu que cobre a cabeça, o topo do cabelo fica escondido
  const coverHat=HAT_COVERS.includes(cfg.hat);
  const hair=art(CAPSULE_ART.hair[cfg.hair],{Z:cfg.hairColor},coverHat?(x,y)=>y>=8||x<=1||x>=14:null);
  const hat=art(CAPSULE_ART.hat[cfg.hat],{});
  // Destaque: contorno de cor em volta de bigode, cabelo e chapéu (sem pintar o rosto)
  if(cfg.halo&&cfg.halo!=='nenhum'){
    const src=new Set([...mustache.keys(),...hair.keys(),...hat.keys()]);
    src.forEach(k=>{
      const [x,y]=k.split(',').map(Number);
      [[1,0],[-1,0],[0,1],[0,-1]].forEach(([dx,dy])=>{
        const nx=x+dx,ny=y+dy,nk=nx+','+ny;
        if(!src.has(nk)&&!face.has(nk)&&nx>=0&&nx<=15&&ny>=0)final.set(nk,cfg.halo);
      });
    });
  }
  hair.forEach((c,k)=>final.set(k,c));
  hat.forEach((c,k)=>final.set(k,c));
  let px='';
  final.forEach((c,k)=>{const [x,y]=k.split(',');px+=`<rect x="${x}" y="${y}" width="1" height="1" fill="${c}"/>`;});
  return `<svg viewBox="0 8 16 32" shape-rendering="crispEdges" overflow="visible" aria-hidden="true">${px}</svg>`;
}
function capsuleSvg(blink){return capsuleSvgFor(capsuleCfg(),blink);}
// Atualiza a cápsula em todas as telas onde ela aparece
function capsuleApply(){
  ['home-pill-body','assist-cap-body','assist-walker-pill','tour-pill-body'].forEach(id=>{const el=document.getElementById(id);if(el)el.innerHTML=homePillSvg(false);});
}
// Traz a aparência salva na conta (chamado ao entrar)
async function capsuleSync(){
  try{
    const r=await api('capsule.php?action=get');
    if(r.capsule){capsuleSaveLocal(r.capsule);capsuleApply();}
  }catch(e){}
}
// Mudança na página: vale na hora neste navegador e é salva na conta logo depois
let avatarSaveT=null;
function capsuleChanged(cfg){
  capsuleSaveLocal(cfg);
  capsuleApply();
  avatarStatus('Salvando…');
  clearTimeout(avatarSaveT);
  avatarSaveT=setTimeout(capsuleSaveRemote,600);
}
async function capsuleSaveRemote(){
  clearTimeout(avatarSaveT);
  try{
    await api('capsule.php?action=save',{capsule:capsuleCfg()});
    avatarStatus('Salvo na sua conta');
  }catch(e){avatarStatus('Não foi possível salvar: '+e.message);}
}
// ── Página Minha Cápsula ──
function avatarStatus(t){document.getElementById('avatar-save').textContent=t;}
// Avisos quando duas escolhas se encontram (o desenho resolve sozinho, e a pessoa fica sabendo)
function avatarNotes(cfg){
  const n=[];
  if(HAT_COVERS.includes(cfg.hat)&&cfg.hair!=='none')n.push('Com este chapéu, o cabelo aparece só nas laterais.');
  if(cfg.mouth!=='padrao'&&(cfg.mustache==='barba'||cfg.mustache==='cavanhaque'))n.push('A boca escolhida fica por cima da barba.');
  if(cfg.outfit==='colete')n.push('O colete de segurança é sempre laranja; a cor da roupa não muda ele.');
  if(cfg.outfit==='cachecol'&&cfg.mustache==='barba')n.push('O cachecol fica por baixo da barba.');
  return n;
}
function avatarRender(){
  const cfg=capsuleCfg();
  document.getElementById('avatar-big').innerHTML=capsuleSvgFor(cfg,false);
  document.getElementById('avatar-tabs').innerHTML=AVATAR_TABS.map(t=>`<button type="button" class="seg-btn${t.id===avatarTab?' on':''}" role="tab" data-avatar-tab="${t.id}" aria-selected="${t.id===avatarTab}">${t.label}</button>`).join('');
  const tab=AVATAR_TABS.find(t=>t.id===avatarTab)||AVATAR_TABS[0];
  document.getElementById('avatar-grid').innerHTML=tab.groups.map(key=>{
    const g=CAPSULE_GROUPS.find(x=>x.key===key);
    return `<h3 class="avatar-sub">${g.label}</h3><div class="avatar-cards">${Object.entries(CAPSULE_OPTIONS[key]).map(([id,v])=>{
      const name=typeof v==='string'?v:v.name;
      const sw=g.swatch?g.swatch(id):null;
      const on=cfg[key]===id;
      return `<button type="button" class="avatar-card${on?' on':''}" data-avatar-key="${key}" data-avatar-id="${esc(id)}" aria-pressed="${on}">
        <span class="avatar-thumb">${capsuleSvgFor({...cfg,[key]:id},false)}</span>
        <span class="avatar-name">${sw?`<i style="background:${sw}"></i>`:''}${esc(name)}</span>
      </button>`;
    }).join('')}</div>`;
  }).join('');
  document.getElementById('avatar-notes').innerHTML=avatarNotes(cfg).map(t=>`<p>${esc(t)}</p>`).join('');
}
let avatarTab='corpo';
function avatarOpen(){
  homeOpening=true;
  document.querySelectorAll('.page-overlay:not([hidden])').forEach(p=>closePage(p));
  homeOpening=false;
  avatarStatus('');
  avatarRender();
  openPage('avatar-page');
}
// Sorteia uma combinação completa
function capsuleRandom(){
  const cfg={};
  Object.keys(CAPSULE_OPTIONS).forEach(k=>{const ks=Object.keys(CAPSULE_OPTIONS[k]);cfg[k]=ks[Math.floor(Math.random()*ks.length)];});
  capsuleChanged(cfg);
  avatarRender();
}
document.getElementById('avatar-tabs').addEventListener('click',e=>{
  const b=e.target.closest('[data-avatar-tab]');
  if(!b)return;
  avatarTab=b.dataset.avatarTab;
  avatarRender();
});
document.getElementById('avatar-grid').addEventListener('click',e=>{
  const b=e.target.closest('[data-avatar-key]');
  if(!b)return;
  const cfg=capsuleCfg();
  cfg[b.dataset.avatarKey]=b.dataset.avatarId;
  capsuleChanged(cfg);
  avatarRender();
});
document.getElementById('avatar-random').addEventListener('click',capsuleRandom);
document.getElementById('avatar-reset').addEventListener('click',()=>{capsuleChanged({...CAPSULE_DEFAULT});avatarRender();});
document.getElementById('avatar-save-btn').addEventListener('click',capsuleSaveRemote);
document.getElementById('assist-skin').addEventListener('click',()=>{assistTogglePanel(false);avatarOpen();});
document.getElementById('set-skin-btn').addEventListener('click',()=>{document.getElementById('settings-screen').style.display='none';avatarOpen();});

// ── Assistente Cápsula: conversa sobre o sistema (IA) e leva a pessoa até a tela certa ──
const ASSIST_TARGETS_LABEL={home:'Início',models:'Nova análise',ig:'Criar infográfico',crm:'CRM de planilhas',library:'Biblioteca',teams:'Equipes',settings:'Configurações',admin:'Administração',tour:'Tutorial'};
let assistHist=[],assistBusy=false,assistGreeted=false;
const assistEl=id=>document.getElementById(id);
// Nome da tela em que a pessoa está: vai no pedido para a Cápsula dar uma resposta mais útil
function assistScreen(){
  if(assistEl('presentation-overlay').classList.contains('show'))return 'apresentação de slides';
  if(!assistEl('ig-show').hidden)return 'apresentação de infográfico';
  const open=document.querySelector('.page-overlay:not([hidden])');
  if(open)return open.getAttribute('aria-label')||'um módulo';
  if(assistEl('create-screen').style.display==='flex')return 'criar modelo';
  if(assistEl('dashboard-screen').style.display==='flex')return 'análise de planilha';
  if(assistEl('upload-screen').style.display==='flex')return 'Nova análise (modelos)';
  return 'desconhecida';
}
function assistLog(role,text){
  const log=assistEl('assist-log');
  const msg=document.createElement('div');
  msg.className='assist-msg '+role;
  msg.textContent=text;
  log.appendChild(msg);
  log.scrollTop=log.scrollHeight;
}
// Telas que já são a página pedida (aí não há botão para apontar)
const ASSIST_PAGE_ID={crm:'crm-page',teams:'teams-page',admin:'admin-page',ig:'ig-page',library:'library-screen',settings:'settings-screen',models:'upload-screen'};
// Botão da tela atual que leva à página pedida: card do Início, menu lateral ou, dentro de um módulo, o Voltar
function assistNav(action){
  const none={el:null,hint:''};
  if(!action||!ASSIST_TARGETS_LABEL[action])return none;
  const vis=el=>el&&el.getBoundingClientRect().width>0?el:null;
  const home=assistEl('home-page');
  const homeSel=action==='tour'?'#home-tour-btn':`[data-home="${action}"]`;
  const homeName=(home.querySelector(`${homeSel} strong`)||home.querySelector(homeSel)||{}).textContent||ASSIST_TARGETS_LABEL[action];
  const here=vis(assistEl(ASSIST_PAGE_ID[action]||''));
  const mod=[...document.querySelectorAll('.page-overlay:not([hidden])')].filter(p=>p!==home).pop();
  if(mod){
    if(mod.id===ASSIST_PAGE_ID[action])return none;
    const back=vis(mod.querySelector('[data-close-page]'));
    if(!back)return none;
    return {el:back,hint:action==='home'?'Clique em Voltar para ir ao Início.':`Clique em Voltar para ir ao Início e depois em “${homeName.trim()}”.`};
  }
  if(!home.hidden){
    return action==='home'?none:{el:vis(home.querySelector(`.home-body ${homeSel}`)),hint:''};
  }
  if(here)return none;
  if(action==='tour'){
    const el=vis(assistEl('sidebar-home-btn'));
    return el?{el,hint:'Clique em Início e depois em “Ver tutorial”.'}:none;
  }
  return {el:vis(assistEl(`sidebar-${action}-btn`)),hint:''};
}
// Onde fica cada elemento que a Cápsula pode apontar (só conta se estiver visível na tela)
const ASSIST_ANCHOR_SEL={'home-create':'.home-create-grid','home-explore':'.home-explore-grid','home-recent':'#home-recent','home-tour':'#home-tour-btn','home-pill':'#home-pill','brand':'[data-brand-home]','sidebar-library':'#sidebar-library-btn','model-grid':'#model-grid','file-drop':'#drop-zone','present-btn':'#present-btn','speed':'#speed-bar','ig-ai':'#ig-ai-prompt','ig-play':'#ig-play-btn','ig-mascot':'#ig-mascot-btn','crm-form':'#crm-blank-form','assist':'#assist-cap'};
const ASSIST_PILL_W=44,ASSIST_PILL_H=88;
let assistPointEl=null;
function assistFindTarget(key){
  const el=ASSIST_ANCHOR_SEL[key]?document.querySelector(ASSIST_ANCHOR_SEL[key]):null;
  return el&&el.getBoundingClientRect().width>0?el:null;
}
// Põe o anel, a Cápsula e o balão em volta do elemento apontado (ou ao lado da própria Cápsula)
function assistPlace(){
  const r=(assistPointEl||assistEl('assist-cap')).getBoundingClientRect();
  const ring=assistEl('assist-ring');
  ring.hidden=!assistPointEl;
  if(assistPointEl)Object.assign(ring.style,{left:(r.left-8)+'px',top:(r.top-8)+'px',width:(r.width+16)+'px',height:(r.height+16)+'px'});
  const W=innerWidth,H=innerHeight;
  let px=r.left-ASSIST_PILL_W-12;
  if(px<8)px=Math.min(r.right+12,W-ASSIST_PILL_W-8);
  const py=Math.min(Math.max(8,r.top+r.height/2-ASSIST_PILL_H/2),H-ASSIST_PILL_H-8);
  const walker=assistEl('assist-walker');
  walker.style.left=px+'px';walker.style.top=py+'px';
  const bubble=assistEl('assist-bubble');
  // O balão fica do lado oposto ao elemento destacado, para não cobrir o botão
  const roomLeft=px-300>=8,roomRight=px+ASSIST_PILL_W+300<=W;
  bubble.classList.toggle('flip',assistPointEl&&px<r.left?roomLeft||!roomRight:!roomRight);
  // Balão sobe se não couber embaixo da Cápsula
  bubble.style.top=Math.min(-8,H-8-(py+bubble.offsetHeight))+'px';
}
// Mostra a resposta na tela: a Cápsula caminha até o elemento, destaca e fala no balão
function assistShowOnScreen(text,target,navEl){
  // Página pedida: aponta o botão real da tela; senão, o elemento que a IA escolheu
  assistPointEl=navEl||assistFindTarget(target);
  assistEl('assist-bubble-text').textContent=text;
  const walker=assistEl('assist-walker');
  walker.hidden=false;
  walker.classList.add('moving');
  if(assistPointEl){
    assistPointEl.scrollIntoView({block:'center'});
    // A conversa fecha se estiver na frente do botão destacado
    const p=assistEl('assist-panel').getBoundingClientRect(),r=assistPointEl.getBoundingClientRect();
    if(!assistEl('assist-panel').hidden&&r.right>p.left&&r.left<p.right&&r.bottom>p.top&&r.top<p.bottom)assistTogglePanel(false);
  }
  requestAnimationFrame(()=>{
    assistPlace();
    setTimeout(()=>walker.classList.remove('moving'),650);
  });
}
function assistHideOnScreen(){
  assistPointEl=null;
  assistEl('assist-walker').hidden=true;
  assistEl('assist-ring').hidden=true;
}
addEventListener('resize',()=>{if(!assistEl('assist-walker').hidden)assistPlace();});
addEventListener('scroll',()=>{if(!assistEl('assist-walker').hidden)assistPlace();},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!assistEl('assist-walker').hidden)assistHideOnScreen();});
assistEl('assist-bubble-ok').addEventListener('click',assistHideOnScreen);
// Clicar no botão destacado leva à página e encerra o destaque
document.addEventListener('click',e=>{if(assistPointEl&&assistPointEl.contains(e.target))assistHideOnScreen();},true);

function assistCap(state){
  const cap=assistEl('assist-cap');
  cap.classList.remove('thinking','answer');
  if(state)cap.classList.add(state);
  if(state==='answer')setTimeout(()=>cap.classList.remove('answer'),700);
}
// Acha a planilha pelo nome (exato, depois parcial). Sem nome, não acha nada.
function assistFindSheet(list,arg){
  const want=norm(arg||'');
  if(!want)return null;
  return list.find(s=>norm(s.name)===want)||list.find(s=>norm(s.name).includes(want))||null;
}
// Executa um comando da lista do servidor. Devolve uma mensagem de aviso, ou null se deu certo.
async function assistRunCommand(cmd,arg){
  const crmVisible=!assistEl('crm-page').hidden&&!!crmSheet;
  const closeOthers=()=>{
    homeOpening=true;
    document.querySelectorAll('.page-overlay:not([hidden])').forEach(p=>{if(p.id!=='crm-page')closePage(p);});
    homeOpening=false;
  };
  const filterSet=(late,status)=>{
    assistEl('crm-f-late').checked=late;
    assistEl('crm-f-status').value=status;
    assistEl('crm-f-stage').value='';
    assistEl('crm-f-who').value='';
    assistEl('crm-q').value='';
    crmRenderRows();
    return null;
  };
  switch(cmd){
    case 'crm_open_sheet':{
      const s=assistFindSheet((await api('crm.php?action=list')).sheets,arg);
      if(!s)return `Não encontrei a planilha "${arg}".`;
      closeOthers();
      await openCrmPage();
      await crmOpen(s.id);
      return null;
    }
    case 'crm_new_blank':{
      const r=await api('crm.php?action=create',{name:(arg||'Nova planilha').slice(0,120),title_col:0,columns:['Nome','Contato','Observações']});
      closeOthers();
      await openCrmPage();
      await crmOpen(r.id);
      return null;
    }
    case 'crm_filter_late':return crmVisible?filterSet(true,''):'Abra uma planilha no CRM primeiro.';
    case 'crm_filter_open':return crmVisible?filterSet(false,'open'):'Abra uma planilha no CRM primeiro.';
    case 'crm_filter_done':return crmVisible?filterSet(false,'done'):'Abra uma planilha no CRM primeiro.';
    case 'crm_filter_clear':return crmVisible?filterSet(false,''):'Abra uma planilha no CRM primeiro.';
    case 'crm_export_excel':
      if(!crmVisible)return 'Abra uma planilha no CRM primeiro.';
      crmExportXlsx();
      return null;
    case 'crm_generate_infographic':
      if(!crmVisible)return 'Abra uma planilha no CRM primeiro.';
      await crmGenerate('retrato');
      return null;
    case 'crm_generate_presentation':
      if(!crmVisible)return 'Abra uma planilha no CRM primeiro.';
      await crmGenerate('apres');
      return null;
    case 'crm_delete_sheet':{
      const s=assistFindSheet((await api('crm.php?action=list')).sheets,arg);
      if(!s)return `Não encontrei a planilha "${arg}".`;
      // Apagar sempre pede confirmação própria
      if(!confirm(`Excluir a planilha "${s.name}" e todas as anotações? Não dá para desfazer.`))return 'Exclusão cancelada.';
      await api('crm.php?action=delete_sheet',{id:s.id});
      if(crmVisible&&crmSheet.id===s.id)await crmHome();
      showToast('Planilha excluída.');
      return null;
    }
    case 'crm_delete_column':{
      if(!crmVisible)return 'Abra a planilha no CRM primeiro.';
      const i=crmSheet.columns.findIndex(c=>norm(c)===norm(arg||''));
      if(i<0)return `Não encontrei a coluna "${arg}" nesta planilha.`;
      await crmDeleteColumn(i);
      return null;
    }
    case 'analysis_present':{
      const btn=assistEl('present-btn');
      if(!btn||btn.offsetParent===null)return 'Abra uma análise de planilha primeiro.';
      btn.click();
      return null;
    }
    case 'analysis_build':{
      // Abre a Nova análise e roda o "Montar com a IA" com a descrição pedida
      if(!arg)return 'Diga o que a planilha deve controlar.';
      appGo('models');
      await abGenerate(arg);
      return null;
    }
    default:return null;
  }
}
async function assistSend(text){
  text=text.trim();
  if(!text||assistBusy)return;
  assistBusy=true;
  assistHideOnScreen();
  assistEl('assist-send').disabled=true;
  assistLog('user',text);
  assistHist.push({role:'user',content:text});
  assistEl('assist-status').textContent='pensando…';
  assistCap('thinking');
  try{
    let sheets=[];
    try{sheets=(await api('crm.php?action=list')).sheets.map(s=>s.name);}catch(e){}
    const r=await api('ai.php?action=assist',{messages:assistHist.slice(-12),screen:assistScreen(),sheets});
    assistHist.push({role:'assistant',content:r.reply});
    let note=null;
    if(r.command){
      try{note=await assistRunCommand(r.command,r.arg||'');}
      catch(err){note=err.message||'Não consegui executar essa ação.';}
    }
    // Depois do comando (que pode ter trocado de tela), acha o botão da tela atual para a página pedida
    const nav=assistNav(r.action);
    const reply=nav.hint?`${r.reply}\n\n${nav.hint}`:r.reply;
    assistLog('bot',reply);
    if(note)assistLog('bot err',note);
    // Balão na tela só quando há algo para apontar; respostas gerais ficam na conversa
    if(nav.el||assistFindTarget(r.target))assistShowOnScreen(reply,r.target,nav.el);
    else if(assistEl('assist-panel').hidden)assistTogglePanel(true);
    assistCap('');
    // Respondeu: concorda com a cabeça; se executou uma ação na tela, comemora
    capsulePlay(assistEl('assist-cap-body'),r.command&&!note?'celebrate':'nod');
  }catch(e){
    assistHist.pop();
    assistLog('bot err',e.message||'Não consegui responder agora. Tente de novo.');
    assistCap('');
    capsulePlay(assistEl('assist-cap-body'),'shake');
  }finally{
    assistBusy=false;
    assistEl('assist-send').disabled=false;
    assistEl('assist-status').textContent='';
    assistStatus();
    if(!assistEl('assist-panel').hidden)assistEl('assist-input').focus();
  }
}
async function assistStatus(){
  try{
    const s=await api('ai.php?action=status');
    assistEl('assist-status').textContent=s.ok?'IA pronta':'IA indisponível';
    assistEl('assist-status').title=s.ok?'':(s.error||'');
  }catch(e){assistEl('assist-status').textContent='IA indisponível';}
}
function assistTogglePanel(on){
  assistEl('assist-panel').hidden=!on;
  assistEl('assist-cap').setAttribute('aria-expanded',String(on));
  if(!on)return;
  if(!assistGreeted){
    assistGreeted=true;
    assistLog('bot','Oi! Sou a Cápsula. Pode me perguntar qualquer coisa: sobre o sistema, fórmulas de planilha, qualidade e acreditação, ou qualquer outro assunto. Também monto planilhas e modelos de análise para você.');
  }
  assistStatus();
  assistEl('assist-input').focus();
}
assistEl('assist-cap').addEventListener('click',()=>assistTogglePanel(assistEl('assist-panel').hidden));
assistEl('assist-close').addEventListener('click',()=>assistTogglePanel(false));
assistEl('assist-form').addEventListener('submit',e=>{
  e.preventDefault();
  const input=assistEl('assist-input');
  const text=input.value;input.value='';
  assistSend(text);
});
assistEl('assist-panel').addEventListener('keydown',e=>{
  if(e.key==='Escape'){e.stopPropagation();assistTogglePanel(false);assistEl('assist-cap').focus();}
});
// O desenho da cápsula é montado depois que o script inteiro carregou
addEventListener('load',()=>{
  assistEl('assist-cap-body').innerHTML=homePillSvg(false);
  assistEl('assist-walker-pill').innerHTML=homePillSvg(false);
});

// ── Tutorial: a cápsula conduz a tela Início, passo a passo ──
const TOUR_STEPS=[
  {sel:'.home-hero',title:'Oi, eu sou a cápsula!',text:'Vou te mostrar o básico do acredite.se. Pode me arrastar pela tela a qualquer momento.'},
  {sel:'[data-home="models"]',title:'Nova análise',text:'Envie uma planilha (.xlsx, .xls ou .csv) e escolha um modelo de análise. Os quadros e indicadores aparecem sozinhos.'},
  {sel:'[data-home="ig"]',title:'Novo infográfico',text:'Descreva o que quer para a IA montar, use um modelo pronto ou gere direto dos seus dados. Depois dá para apresentar em tela cheia, ou baixar em PNG ou PDF.'},
  {sel:'[data-home="crm"]',title:'Planilha no CRM',text:'Acompanhe contatos, etapas e responsáveis, edite as linhas e gere infográficos ou apresentações com os dados. Também importa a exportação do Ramper.'},
  {sel:'[data-home="library"]',title:'Biblioteca',text:'Tudo o que você salva fica aqui, para reabrir, comparar ou compartilhar com um link.'},
  {sel:'#home-recent',title:'Recentes',text:'Os últimos itens salvos aparecem aqui. Um clique reabre a apresentação na hora.'},
  {sel:'[data-home="teams"]',title:'Equipes',text:'Convide pessoas, compartilhe modelos e itens, e receba alertas de meta por e-mail.'},
  {sel:'#home-pill',title:'Eu fico aqui!',text:'Arraste-me, toque para eu falar ou dê dois toques para eu voltar ao lugar. Nas apresentações, a barra de velocidade no canto controla o meu ritmo.'},
  {sel:null,title:'Pronto!',text:'Para rever este tutorial, use o botão Ver tutorial na tela Início. Bom trabalho!'},
];
let tourI=0;
const TOUR_KEY='acredite.tourDone';
function tourDone(){try{return localStorage.getItem(TOUR_KEY)==='1';}catch(e){return true;}}
function tourMark(){try{localStorage.setItem(TOUR_KEY,'1');}catch(e){}}
function startTour(){
  if(document.getElementById('home-page').hidden)openHome();
  tourI=0;
  document.getElementById('tour-pill-body').innerHTML=homePillSvg(false);
  document.getElementById('tour').hidden=false;
  tourRender();
  document.getElementById('tour-next').focus();
}
function tourEnd(){
  tourMark();
  document.getElementById('tour').hidden=true;
}
function tourRender(){
  const step=TOUR_STEPS[tourI],n=TOUR_STEPS.length,tour=document.getElementById('tour');
  document.getElementById('tour-step').textContent=`Passo ${tourI+1} de ${n}`;
  document.getElementById('tour-title').textContent=step.title;
  document.getElementById('tour-text').textContent=step.text;
  document.getElementById('tour-prev').disabled=tourI===0;
  document.getElementById('tour-next').textContent=tourI===n-1?'Concluir':'Próximo';
  document.getElementById('tour-dots').innerHTML=TOUR_STEPS.map((_,k)=>`<span class="tour-dot${k===tourI?' on':''}"></span>`).join('');
  // Destaca o elemento do passo (se estiver visível) e rola até ele
  const el=step.sel?document.querySelector(step.sel):null;
  const spot=document.getElementById('tour-spot');
  let r=el&&el.getBoundingClientRect();
  if(el&&r.width>0&&(r.top<0||r.bottom>innerHeight)){el.scrollIntoView({block:'center'});r=el.getBoundingClientRect();}
  const hasSpot=!!(r&&r.width>0);
  tour.classList.toggle('nospot',!hasSpot);
  spot.hidden=!hasSpot;
  if(hasSpot){
    const p=8;
    Object.assign(spot.style,{left:(r.left-p)+'px',top:(r.top-p)+'px',width:(r.width+2*p)+'px',height:(r.height+2*p)+'px'});
  }
  // O cartão fica abaixo do destaque (ou acima, se não couber); sem destaque, perto do rodapé
  const card=document.getElementById('tour-card'),cw=card.offsetWidth,ch=card.offsetHeight;
  let x,y;
  if(hasSpot){
    const below=r.bottom+18;
    y=below+ch<innerHeight-12?below:Math.max(12,r.top-ch-18);
    x=Math.min(Math.max(12,r.left+r.width/2-cw/2),innerWidth-cw-12);
  }else{
    x=(innerWidth-cw)/2;y=innerHeight-ch-48;
  }
  card.style.left=x+'px';card.style.top=y+'px';
  // A cápsula fica ao lado do cartão e pula a cada passo
  const pill=document.getElementById('tour-pill');
  const px=x-52>=8?x-52:x+cw+12;
  pill.style.left=px+'px';pill.style.top=(y+ch-72)+'px';
  pill.classList.remove('jump');void pill.offsetWidth;pill.classList.add('jump');
  document.getElementById('tour-next').focus({preventScroll:true});
}
function tourStep(d){
  const next=tourI+d;
  if(next<0)return;
  if(next>=TOUR_STEPS.length){tourEnd();return;}
  tourI=next;tourRender();
}
document.getElementById('tour-next').addEventListener('click',()=>tourStep(1));
document.getElementById('tour-prev').addEventListener('click',()=>tourStep(-1));
document.getElementById('tour-skip').addEventListener('click',tourEnd);
document.getElementById('home-tour-btn').addEventListener('click',startTour);
document.addEventListener('keydown',e=>{
  if(document.getElementById('tour').hidden)return;
  if(e.key==='Escape'){e.preventDefault();tourEnd();}
  else if(e.key==='ArrowRight'){e.preventDefault();tourStep(1);}
  else if(e.key==='ArrowLeft'){e.preventDefault();tourStep(-1);}
});
addEventListener('resize',()=>{if(!document.getElementById('tour').hidden)tourRender();});

// ── Início: tela home do sistema ──
const HOME_ACTIONS={
  models:()=>showUploadScreen(),
  library:()=>showLibraryScreen(),
  ig:()=>openIgPage(),
  crm:()=>openCrmPage(),
  teams:()=>openTeamsPage(),
  settings:()=>showSettingsScreen(),
  admin:()=>openAdminPage(),
  capsule:()=>avatarOpen(),
};
function homeRender(){
  const first=currentUser&&currentUser.name?currentUser.name.trim().split(/\s+/)[0]:'';
  document.getElementById('home-hi').textContent=first?`Olá, ${first}`:'Olá';
  document.getElementById('home-pill-body').innerHTML=homePillSvg(false);
  document.querySelector('#home-page [data-home="admin"]').hidden=!(currentUser&&currentUser.isAdmin);
  const entries=loadLibraryEntries();
  const models=MODELS.filter(m=>m.available).length;
  // Data por extenso no topo ("quinta-feira, 3 de dezembro")
  const hoje=new Date().toLocaleDateString('pt-BR',{weekday:'long',day:'numeric',month:'long'});
  document.querySelector('#home-page .home-eyebrow').textContent=hoje;
  // Faixa de métricas: número grande + rótulo + um detalhe real embaixo
  const pres=entries.filter(e=>e.presentation).length;
  const last=entries.reduce((m,e)=>Math.max(m,+new Date(e.date)||0),0);
  const custom=MODELS.filter(m=>m.id.startsWith('custom_')).length;
  const invites=(typeof myInvites!=='undefined'&&myInvites)?myInvites.length:0;
  const plural=(n,um,varios)=>`${n} ${n===1?um:varios}`;
  document.getElementById('home-stats').innerHTML=[
    [entries.length,entries.length===1?'Item salvo':'Itens salvos',last?`Último em ${new Date(last).toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit'})}`:'Nenhum ainda'],
    [pres,pres===1?'Apresentação':'Apresentações',plural(entries.length-pres,'infográfico','infográficos')],
    [myTeams.length,myTeams.length===1?'Equipe':'Equipes',invites?plural(invites,'convite pendente','convites pendentes'):'Sem convites pendentes'],
    [models,models===1?'Modelo de análise':'Modelos de análise',custom?plural(custom,'personalizado','personalizados'):'Só os padrões'],
  ].map(([n,label,sub])=>`<span class="home-stat"><b>${n}</b><span>${label}</span><small>${sub}</small></span>`).join('');
  const recent=entries.slice().sort((a,b)=>new Date(b.date)-new Date(a.date)).slice(0,4);
  const icon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M7 17v-4M12 17V8M17 17v-6"/></svg>';
  document.getElementById('home-recent').innerHTML=recent.length
    ?recent.map(e=>`<button class="home-rec" type="button" data-home-recent="${esc(e.id)}">
        <span class="home-rec-thumb">${e.thumb?`<img src="${e.thumb}" alt="">`:icon}</span>
        <span class="home-rec-body">
          <span class="home-chip">${e.presentation?'Apresentação':'Infográfico'}</span>
          <strong>${esc(e.title||e.file||'Sem título')}</strong>
          <small>${esc(e.model||'Modelo')} · ${new Date(e.date).toLocaleDateString('pt-BR')}</small>
        </span>
      </button>`).join('')
    :'<div class="home-empty">Nada salvo ainda.<br>Os infográficos e apresentações que você salvar aparecem aqui.</div>';
  homeLoadReminders();
}
// Lembretes do CRM: próximos contatos de hoje e atrasados da pessoa (some quando não há nenhum)
function remindItemHtml(i){
  return `<button class="home-remind${i.late?' late':''}" type="button" data-remind-sheet="${i.sheet}" data-remind-row="${i.id}">
    <span class="home-remind-when">${i.late?`Atrasado · ${esc(i.due.split('-').reverse().join('/'))}`:'Hoje'}</span>
    <strong>${esc(i.title)}</strong>
    <small>${esc(i.sheetName)} · ${esc(i.status)}</small>
  </button>`;
}
async function homeLoadReminders(){
  const sec=document.getElementById('home-remind');
  try{
    const r=await api('crm.php?action=reminders');
    sec.hidden=!r.items.length;
    document.getElementById('home-remind-list').innerHTML=r.items.slice(0,6).map(remindItemHtml).join('')
      +(r.items.length>6?`<button class="home-remind more" type="button" data-home="crm"><strong>+${r.items.length-6} lembretes</strong><small>Abrir o CRM</small></button>`:'');
  }catch(e){sec.hidden=true;}
}
// Abre a planilha do CRM já com a linha do lembrete
async function crmOpenRow(sheet,row){
  openPage('crm-page');
  await loadTeams();
  await crmOpen(sheet);
  if(crmSheet&&crmSheet.id===sheet)crmOpenDrawer(row);
}
// Cápsula da tela Início: arraste para mover, um toque faz ela pular e falar, dois toques a devolvem ao lugar
const HOME_SAYINGS=['Bora criar algo?','Me arraste para onde quiser!','Uma planilha por vez.','Dois toques me devolvem ao lugar.','Hoje sai infográfico?'];
// Toque na Cápsula do Início: [animação, fala]
const HOME_TAPS=[
  ['wave','Oi! Bora criar algo?'],['dance','Planilha nova, dancinha nova.'],['spin','Me arraste para onde quiser!'],
  ['celebrate','Hoje sai infográfico!'],['jump','Uma planilha por vez.'],['nod','Dois toques me devolvem ao lugar.'],
];
// Piscar: os olhos ficam da cor do branco por um instante
function homePillSvg(blink){
  return capsuleSvg(blink);
}
(function homePillInit(){
  const pill=document.getElementById('home-pill'),body=document.getElementById('home-pill-body'),say=document.getElementById('home-say');
  const hero=pill.closest('.home-hero');
  const pos={x:0,y:0};
  let drag=null,sayT=null,jumpT=null,blinkT=null;
  const apply=()=>{pill.style.transform=`translate(${pos.x}px,${pos.y}px)`;};
  const speak=t=>{say.textContent=t;say.hidden=false;clearTimeout(sayT);sayT=setTimeout(()=>{say.hidden=true;},2400);};
  const blink=()=>{body.innerHTML=homePillSvg(true);clearTimeout(blinkT);blinkT=setTimeout(()=>{body.innerHTML=homePillSvg(false);},160);};
  const jump=()=>{pill.classList.remove('jump');void pill.offsetWidth;pill.classList.add('jump');clearTimeout(jumpT);jumpT=setTimeout(()=>pill.classList.remove('jump'),650);};
  pill.addEventListener('pointerdown',e=>{
    if(e.button!==0)return;
    drag={x:e.clientX,y:e.clientY,ox:pos.x,oy:pos.y,moved:false};
    pill.setPointerCapture(e.pointerId);
  });
  pill.addEventListener('pointermove',e=>{
    if(!drag)return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(!drag.moved){
      if(Math.hypot(dx,dy)<5)return; // pequeno tremor não conta como arrasto
      drag.moved=true;pill.classList.add('grabbed');
    }
    // Não deixa a cápsula sair da faixa de destaque
    const h=hero.getBoundingClientRect(),r=pill.getBoundingClientRect();
    const baseL=r.left-pos.x,baseT=r.top-pos.y;
    pos.x=Math.min(Math.max(drag.ox+dx,h.left-baseL),h.right-(baseL+r.width));
    pos.y=Math.min(Math.max(drag.oy+dy,h.top-baseT),h.bottom-(baseT+r.height));
    apply();
  });
  const end=()=>{
    if(!drag)return;
    const moved=drag.moved;drag=null;
    pill.classList.remove('grabbed');
    if(moved){
      pill.classList.remove('dropped');void pill.offsetWidth;pill.classList.add('dropped');
      setTimeout(()=>pill.classList.remove('dropped'),420);
    }else{
      // Cada toque traz uma animação diferente, com uma fala que combina com ela
      const [anim,line]=capPick(HOME_TAPS);
      blink();speak(line);capsulePlay(body,anim);
    }
  };
  pill.addEventListener('pointerup',end);
  pill.addEventListener('pointercancel',end);
  pill.addEventListener('dblclick',()=>{
    pos.x=0;pos.y=0;
    pill.style.transition='transform .5s cubic-bezier(.34,1.56,.64,1)';apply();
    setTimeout(()=>{pill.style.transition='';},520);
    speak('De volta ao lugar!');
  });
})();
// A tela Início é a raiz do sistema: ao fechar um módulo, ela volta a aparecer
let homeOpening=false;
function openHome(){
  // Fecha as telas sobrepostas (infográfico, CRM, equipes…) e guarda o infográfico em edição
  if(typeof igFlushSave==='function')igFlushSave();
  homeOpening=true;
  document.querySelectorAll('.page-overlay:not([hidden])').forEach(p=>{if(p.id!=='home-page')closePage(p);});
  homeOpening=false;
  homeRender();
  openPage('home-page');
}
document.getElementById('home-page').addEventListener('click',e=>{
  const home=document.getElementById('home-page');
  const mod=e.target.closest('[data-home]');
  if(mod){closePage(home);HOME_ACTIONS[mod.dataset.home]();return;}
  const rem=e.target.closest('[data-remind-row]');
  if(rem){closePage(home);crmOpenRow(Number(rem.dataset.remindSheet),Number(rem.dataset.remindRow));return;}
  const rec=e.target.closest('[data-home-recent]');
  if(rec){
    const item=loadLibraryEntries().find(x=>x.id===rec.dataset.homeRecent);
    closePage(home);
    if(item&&item.presentation)libPresent(item.id);else showLibraryScreen();
  }
});
document.getElementById('sidebar-home-btn').addEventListener('click',openHome);
// As marcas do canto superior também levam ao início (clique ou Enter)
document.addEventListener('click',e=>{if(e.target.closest('[data-brand-home]'))openHome();});
document.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.closest&&e.target.closest('[data-brand-home]')){e.preventDefault();openHome();}});
document.getElementById('sidebar-teams-btn').addEventListener('click',()=>openTeamsPage());
document.getElementById('menu-teams-btn').addEventListener('click',()=>openTeamsPage());
document.getElementById('set-open-teams').addEventListener('click',()=>openTeamsPage());
document.getElementById('sidebar-admin-btn').addEventListener('click',()=>openAdminPage());
document.getElementById('menu-admin-btn').addEventListener('click',()=>openAdminPage());

function showSettingsScreen(){
  document.getElementById('upload-screen').style.display='none';
  document.getElementById('dashboard-screen').style.display='none';
  document.getElementById('create-screen').style.display='none';
  document.getElementById('library-screen').style.display='none';
  document.getElementById('settings-screen').style.display='flex';
  // Populate settings
  document.getElementById('set-email').textContent=currentUser?currentUser.email:'—';
  updateTeamBadges();loadTeams();
  try{document.getElementById('set-dark-toggle').checked=document.documentElement.getAttribute('data-theme')==='dark';}catch(e){}  const setLibCount=()=>{const n=loadLibraryEntries().length;document.getElementById('set-lib-count').textContent=n===0?'Nenhum infográfico':n+' infográficos salvos';};
  setLibCount();
  fetchLibrary().then(setLibCount);
  updateModelSettings();
}

function updateModelSettings(){
  const customCount=MODELS.filter(m=>m.id.startsWith('custom_')).length;
  document.getElementById('set-model-count').textContent=customCount===0?'Nenhum modelo':customCount+' modelos';
  const edited=MODELS.filter(m=>m.builtin&&m.edited).map(m=>`${m.name} editado`);
  const removed=[...hiddenBuiltins].map(id=>`${builtinModel(id).name} excluído`);
  const changes=[...edited,...removed];
  document.getElementById('set-builtin-desc').textContent=changes.length?changes.join(' · '):'Sem alterações';
  document.getElementById('set-restore-models-btn').disabled=!changes.length;
}

function doLogout(skipServer){
  if(skipServer!==true)api('auth.php?action=logout',{}).catch(()=>{});
  currentUser=null;libraryCache=[];wb=null;activeModel=null;myTeams=[];myInvites=[];tpSelected=null;
  document.querySelectorAll('.page-overlay').forEach(p=>{p.hidden=true;});document.body.classList.remove('page-open');
  updateTeamBadges();updateAdminNav();
  document.getElementById('dashboard-screen').style.display='none';
  document.getElementById('upload-screen').style.display='none';
  document.getElementById('create-screen').style.display='none';
  document.getElementById('library-screen').style.display='none';
  document.getElementById('settings-screen').style.display='none';
  document.getElementById('login-screen').classList.add('show');
  try{document.getElementById('login-email').value='';}catch(e){}
  try{document.getElementById('login-pass').value='';}catch(e){}
  try{document.getElementById('login-error').textContent='';}catch(e){}
  // Reseta botão de login (pode ter ficado disabled)
  try{const b=document.getElementById('login-btn');b.disabled=false;b.textContent='Entrar';}catch(e){}
}

// ── Navegação login ↔ registro ────────────────────────────────────
function showLoginScreen(){
  document.getElementById('register-screen').classList.remove('show');
  document.getElementById('forgot-screen').classList.remove('show');
  document.getElementById('login-screen').classList.add('show');
  // Reseta estado do botão de login (pode ter ficado desabilitado)
  const lb=document.getElementById('login-btn');lb.disabled=false;lb.textContent='Entrar';
  document.getElementById('login-error').textContent='';
  setTimeout(()=>{try{document.getElementById('login-email').focus();}catch(e){}},80);
}
function showRegisterScreen(){
  document.getElementById('login-screen').classList.remove('show');
  document.getElementById('forgot-screen').classList.remove('show');
  // Reseta formulário
  ['reg-name','reg-email','reg-pass','reg-pass2'].forEach(id=>{try{document.getElementById(id).value='';}catch(e){}});
  document.getElementById('reg-error').textContent='';
  document.getElementById('reg-strength-bar').style.width='0';
  document.getElementById('reg-pass-hint').textContent='';
  document.getElementById('reg-success').classList.remove('show');
  document.getElementById('reg-form').style.display='';
  // Reseta botão (pode ter ficado desabilitado após criar conta)
  const rb=document.getElementById('reg-btn');rb.disabled=false;rb.textContent='Criar conta';
  document.getElementById('register-screen').classList.add('show');
  setTimeout(()=>{try{document.getElementById('reg-name').focus();}catch(e){}},80);
}

// ── Navegação para "esqueci a senha" ─────────────────────────────
function showForgotScreen(){
  document.getElementById('login-screen').classList.remove('show');
  document.getElementById('register-screen').classList.remove('show');
  // Reseta tudo
  ['forgot-email'].forEach(id=>{try{document.getElementById(id).value='';}catch(e){}});
  document.getElementById('forgot-error').textContent='';
  ['forgot-result-found','forgot-result-notfound','forgot-result-done'].forEach(id=>{
    document.getElementById(id).classList.remove('show');
  });
  document.getElementById('forgot-form').style.display='';
  document.getElementById('forgot-screen').classList.add('show');
  setTimeout(()=>{try{document.getElementById('forgot-email').focus();}catch(e){}},80);
}

document.getElementById('go-register-btn').addEventListener('click',e=>{e.preventDefault();showRegisterScreen();});
document.getElementById('go-login-btn').addEventListener('click',e=>{e.preventDefault();showLoginScreen();});
document.getElementById('reg-goto-login-btn').addEventListener('click',()=>showLoginScreen());
document.getElementById('go-forgot-btn').addEventListener('click',e=>{e.preventDefault();showForgotScreen();});
document.getElementById('forgot-back-login-btn').addEventListener('click',e=>{e.preventDefault();
  document.getElementById('forgot-screen').classList.remove('show');
  document.getElementById('login-screen').classList.add('show');
  setTimeout(()=>{try{document.getElementById('login-email').focus();}catch(e){}},80);
});

// ── Força da senha no forgot ──────────────────────────────────────
document.getElementById('forgot-new-pass').addEventListener('input',()=>{
  const v=document.getElementById('forgot-new-pass').value;
  const bar=document.getElementById('forgot-strength-bar');
  const hint=document.getElementById('forgot-pass-hint');
  if(!v){bar.style.width='0';hint.textContent='';return;}
  let score=0;
  if(v.length>=6)score++;if(v.length>=10)score++;
  if(/[A-Z]/.test(v)&&/[a-z]/.test(v))score++;
  if(/\d/.test(v))score++;if(/[^A-Za-z0-9]/.test(v))score++;
  const levels=[
    {w:'20%',bg:'#DC2626',txt:'Muito fraca'},
    {w:'40%',bg:'#D97706',txt:'Fraca'},
    {w:'60%',bg:'#CA8A04',txt:'Razoável'},
    {w:'80%',bg:'#16A34A',txt:'Boa'},
    {w:'100%',bg:'#059669',txt:'Forte'},
  ];
  const lv=levels[Math.min(score,4)];
  bar.style.width=lv.w;bar.style.background=lv.bg;
  hint.textContent=lv.txt;hint.style.color=lv.bg;
});

// ── Busca de conta (forgot) ───────────────────────────────────────
let forgotEmail='';
document.getElementById('forgot-search-btn').addEventListener('click',async()=>{
  const email=(document.getElementById('forgot-email').value||'').trim().toLowerCase();
  const err=document.getElementById('forgot-error');
  const btn=document.getElementById('forgot-search-btn');
  err.textContent='';
  if(!email||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){err.textContent='Informe um e-mail válido.';document.getElementById('forgot-email').focus();return;}
  const label=btn.textContent;btn.disabled=true;btn.textContent='Enviando…';
  try{
    const r=await api('auth.php?action=forgot',{email});
    forgotEmail=email;
    document.getElementById('forgot-form').style.display='none';
    document.getElementById('forgot-found-msg').textContent=`Se ${email} estiver cadastrado, enviamos um código de 6 dígitos. Ele vale por 15 minutos.`;
    document.getElementById('forgot-code').value=r.debug_code||'';
    document.getElementById('forgot-new-pass').value='';
    document.getElementById('forgot-new-pass2').value='';
    document.getElementById('forgot-strength-bar').style.width='0';
    document.getElementById('forgot-pass-hint').textContent='';
    document.getElementById('forgot-reset-error').textContent='';
    document.getElementById('forgot-result-found').classList.add('show');
    setTimeout(()=>{try{document.getElementById('forgot-code').focus();}catch(e){}},80);
  }catch(e){err.textContent=e.message;}
  finally{btn.disabled=false;btn.textContent=label;}
});
document.getElementById('forgot-email').addEventListener('keydown',e=>{
  if(e.key==='Enter')document.getElementById('forgot-search-btn').click();
});

// ── Redefinir senha ───────────────────────────────────────────────
document.getElementById('forgot-reset-btn').addEventListener('click',async()=>{
  const code=(document.getElementById('forgot-code').value||'').replace(/\D/g,'');
  const pass=document.getElementById('forgot-new-pass').value||'';
  const pass2=document.getElementById('forgot-new-pass2').value||'';
  const err=document.getElementById('forgot-reset-error');
  const btn=document.getElementById('forgot-reset-btn');
  err.textContent='';
  if(code.length!==6){err.textContent='Digite o código de 6 dígitos.';document.getElementById('forgot-code').focus();return;}
  if(pass.length<6){err.textContent='A senha deve ter pelo menos 6 caracteres.';document.getElementById('forgot-new-pass').focus();return;}
  if(pass!==pass2){err.textContent='As senhas não coincidem.';document.getElementById('forgot-new-pass2').focus();return;}
  btn.disabled=true;
  try{
    await api('auth.php?action=reset',{email:forgotEmail,code,password:pass});
    document.getElementById('forgot-result-found').classList.remove('show');
    document.getElementById('forgot-result-done').classList.add('show');
  }catch(e){err.textContent=e.message;}
  finally{btn.disabled=false;}
});
['forgot-code','forgot-new-pass','forgot-new-pass2'].forEach((id,i,arr)=>{
  document.getElementById(id).addEventListener('keydown',e=>{
    if(e.key==='Enter'){
      if(i<arr.length-1)document.getElementById(arr[i+1]).focus();
      else document.getElementById('forgot-reset-btn').click();
    }
  });
});

// Botões de resultado no forgot
document.getElementById('forgot-goto-login-btn').addEventListener('click',()=>{
  document.getElementById('forgot-screen').classList.remove('show');
  document.getElementById('login-screen').classList.add('show');
  setTimeout(()=>{try{document.getElementById('login-email').value=forgotEmail;document.getElementById('login-pass').focus();}catch(e){}},80);
});
document.getElementById('forgot-try-again-btn').addEventListener('click',()=>{
  document.getElementById('forgot-result-notfound').classList.remove('show');
  document.getElementById('forgot-form').style.display='';
  document.getElementById('forgot-email').value='';
  setTimeout(()=>{try{document.getElementById('forgot-email').focus();}catch(e){}},80);
});
document.getElementById('forgot-go-register-btn').addEventListener('click',()=>{
  document.getElementById('forgot-screen').classList.remove('show');
  showRegisterScreen();
});

// ── Indicador de força da senha ───────────────────────────────────
document.getElementById('reg-pass').addEventListener('input',()=>{
  const v=document.getElementById('reg-pass').value;
  const bar=document.getElementById('reg-strength-bar');
  const hint=document.getElementById('reg-pass-hint');
  if(!v){bar.style.width='0';hint.textContent='';return;}
  let score=0;
  if(v.length>=6)score++;
  if(v.length>=10)score++;
  if(/[A-Z]/.test(v)&&/[a-z]/.test(v))score++;
  if(/\d/.test(v))score++;
  if(/[^A-Za-z0-9]/.test(v))score++;
  const levels=[
    {w:'20%',bg:'#DC2626',txt:'Muito fraca'},
    {w:'40%',bg:'#D97706',txt:'Fraca'},
    {w:'60%',bg:'#CA8A04',txt:'Razoável'},
    {w:'80%',bg:'#16A34A',txt:'Boa'},
    {w:'100%',bg:'#059669',txt:'Forte'},
  ];
  const lv=levels[Math.min(score,4)];
  bar.style.width=lv.w;bar.style.background=lv.bg;
  hint.textContent=lv.txt;hint.style.color=lv.bg;
});

// ── Registro ──────────────────────────────────────────────────────
document.getElementById('reg-btn').addEventListener('click',async()=>{
  const name=(document.getElementById('reg-name').value||'').trim();
  const email=(document.getElementById('reg-email').value||'').trim().toLowerCase();
  const pass=document.getElementById('reg-pass').value||'';
  const pass2=document.getElementById('reg-pass2').value||'';
  const err=document.getElementById('reg-error');
  const btn=document.getElementById('reg-btn');

  err.textContent='';
  if(!name){err.textContent='Informe seu nome.';document.getElementById('reg-name').focus();return;}
  if(!email||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){err.textContent='E-mail inválido.';document.getElementById('reg-email').focus();return;}
  if(pass.length<6){err.textContent='A senha deve ter pelo menos 6 caracteres.';document.getElementById('reg-pass').focus();return;}
  if(pass!==pass2){err.textContent='As senhas não coincidem.';document.getElementById('reg-pass2').focus();return;}

  btn.disabled=true;btn.textContent='Criando…';
  try{
    await api('auth.php?action=register',{name,email,password:pass});
  }catch(e){
    err.textContent=e.message;btn.disabled=false;btn.textContent='Criar conta';
    if(/e-mail/i.test(e.message))document.getElementById('reg-email').focus();
    return;
  }
  document.getElementById('reg-form').style.display='none';
  document.getElementById('reg-success').classList.add('show');
});

// Enter nos campos de registro
['reg-name','reg-email','reg-pass','reg-pass2'].forEach((id,i,arr)=>{
  document.getElementById(id).addEventListener('keydown',e=>{
    if(e.key==='Enter'){
      if(i<arr.length-1)document.getElementById(arr[i+1]).focus();
      else document.getElementById('reg-btn').click();
    }
  });
});

// ── Botão login
document.getElementById('login-btn').addEventListener('click',async()=>{
  const email=(document.getElementById('login-email').value||'').trim();
  const pass=document.getElementById('login-pass').value||'';
  const err=document.getElementById('login-error');
  const btn=document.getElementById('login-btn');
  if(!email||!pass){err.textContent='Preencha e-mail e senha.';return;}
  btn.disabled=true;btn.textContent='Entrando…';
  try{
    const {user}=await api('auth.php?action=login',{email,password:pass});
    err.textContent='';
    await enterApp(user);
  }catch(e){
    err.textContent=e.message;
    btn.disabled=false;btn.textContent='Entrar';
    document.getElementById('login-pass').value='';
    document.getElementById('login-pass').focus();
  }
});

// Enter no campo senha também submete
document.getElementById('login-pass').addEventListener('keydown',e=>{
  if(e.key==='Enter')document.getElementById('login-btn').click();
});
document.getElementById('login-email').addEventListener('keydown',e=>{
  if(e.key==='Enter')document.getElementById('login-pass').focus();
});

// Botões logout
document.getElementById('upload-logout-btn').addEventListener('click',doLogout);
document.getElementById('dash-logout-btn').addEventListener('click',doLogout);
document.getElementById('lib-logout-btn').addEventListener('click',doLogout);

// Sidebar nav
document.getElementById('sidebar-models-btn').addEventListener('click',()=>{
  // Já está na tela de upload — apenas scroll para o modelo grid
  document.getElementById('model-grid').scrollIntoView({behavior:'smooth',block:'center'});
});
document.getElementById('sidebar-library-btn').addEventListener('click',showLibraryScreen);
document.getElementById('sidebar-settings-btn').addEventListener('click',showSettingsScreen);

// Botões de configurações
document.getElementById('dash-settings-btn').addEventListener('click',showSettingsScreen);
document.getElementById('set-back-btn').addEventListener('click',()=>{
  document.getElementById('settings-screen').style.display='none';
  if(wb){document.getElementById('dashboard-screen').style.display='flex';}
  else{document.getElementById('upload-screen').style.display='flex';}
});
document.getElementById('set-dark-toggle').addEventListener('change',e=>{
  document.documentElement.setAttribute('data-theme',e.target.checked?'dark':'light');
});
document.getElementById('set-clear-lib-btn').addEventListener('click',async()=>{
  if(!loadLibraryEntries().length)return showToast('Biblioteca já está vazia.');
  if(!confirm('Excluir todos os infográficos da biblioteca?'))return;
  try{await api('library.php?action=clear',{});libraryCache=[];}
  catch(e){return showToast(e.message);}
  document.getElementById('set-lib-count').textContent='Nenhum infográfico';
  showToast('Biblioteca limpa com sucesso.');
});
document.getElementById('set-clear-models-btn').addEventListener('click',async()=>{
  const customs=MODELS.filter(m=>m.id.startsWith('custom_'));
  if(!customs.length)return showToast('Nenhum modelo customizado.');
  if(!confirm('Excluir todos os modelos personalizados?'))return;
  customs.forEach(m=>{const idx=MODELS.indexOf(m);if(idx>=0)MODELS.splice(idx,1);});
  if(activeModel&&activeModel.id.startsWith('custom_'))activeModel=null;
  saveCustomModels(); // mantém as alterações feitas nos modelos prontos
  updateModelSettings();buildModelGrid();
  showToast('Modelos customizados removidos.');
});
document.getElementById('set-restore-models-btn').addEventListener('click',()=>{
  if(!confirm('Restaurar os modelos prontos como eram originalmente? As edições feitas neles serão perdidas.'))return;
  hiddenBuiltins.clear();
  BUILTIN_IDS.forEach((id,i)=>{
    const idx=MODELS.findIndex(m=>m.id===id);
    if(idx>=0)MODELS[idx]=builtinModel(id);
    else MODELS.splice(i,0,builtinModel(id));
    if(activeModel&&activeModel.id===id)activeModel=MODELS.find(m=>m.id===id);
  });
  saveCustomModels();
  updateModelSettings();buildModelGrid();
  showToast('Modelos prontos restaurados.');
});

// Botões de biblioteca
document.getElementById('dash-library-btn').addEventListener('click',showLibraryScreen);
// Início a partir das telas que não são sobreposições: esconde a tela atual e abre a Início
function goHomeFrom(screenId){
  document.getElementById(screenId).style.display='none';
  openHome();
}
document.getElementById('lib-home-btn').addEventListener('click',()=>goHomeFrom('library-screen'));
document.getElementById('set-home-btn').addEventListener('click',()=>goHomeFrom('settings-screen'));
document.getElementById('lib-back-btn').addEventListener('click',()=>{
  document.getElementById('library-screen').style.display='none';
  // Volta para a tela que estiver disponível (upload se não há planilha carregada, dashboard se sim)
  if(wb){
    document.getElementById('dashboard-screen').style.display='flex';
  }else{
    document.getElementById('upload-screen').style.display='flex';
  }
});

// ── Inicialização: verifica sessão ────────────────────────────────
(async function initAuth(){
  // Link compartilhado: abre só a apresentação, sem login
  const shareToken=new URLSearchParams(location.search).get('apresentacao');
  if(shareToken){
    presReadOnly=true;
    document.getElementById('pres-close-btn').style.display='none';
    try{
      const r=await api('share.php?t='+encodeURIComponent(shareToken));
      document.title=(r.title||'Apresentação')+' · acredite.se';
      startPresentation(r.presentation,new Date(r.date),r.title);
    }catch(e){
      presSlides=[()=>`<div class="pres-header">${presBrand()}</div><div class="pres-kpi-lbl" style="margin-bottom:8px">Apresentação indisponível</div><div class="pres-meta" style="text-align:left">${esc(e.message)}</div>`];
      openSlides();
    }
    return;
  }
  let user=null;
  try{user=(await api('auth.php?action=me')).user;}catch(e){}
  if(user){
    await enterApp(user);
  } else {
    document.getElementById('login-screen').classList.add('show');
    setTimeout(()=>{try{document.getElementById('login-email').focus();}catch(e){}},100);
  }
})();

// ── Sample ────────────────────────────────────────────────────────
function sampleBreno(){
  const modulos=['Ensino','Pesquisa','Extensão','Gestão','Infraestrutura','Tecnologia'];
  const origens=['Federal','Estadual','Municipal','Privado','Filantrópico'];
  const esferas=['Pública','Privada','Público-Privada','Filantrópica'];
  const statuses=['Aprovado','Pendente','Em análise','Reprovado','Aguardando'];
  const ufs=['SP','PR','RJ','MG','RS','SC','BA','GO','PE','CE'];
  const h=['Código','Data','Módulo','Origem','Esfera','Status','Ano','Pontuação','UF'];
  const rows=Array.from({length:280},(_,i)=>{const dt=new Date(2023,0,2+Math.floor(Math.random()*720));return[
    `AC-${String(i+1).padStart(4,'0')}`,
    dt,
    modulos[Math.floor(Math.random()*modulos.length)],
    origens[Math.floor(Math.random()*origens.length)],
    esferas[Math.floor(Math.random()*esferas.length)],
    statuses[Math.floor(Math.random()*statuses.length)],
    dt.getFullYear(),
    +(Math.random()*40+60).toFixed(1),
    ufs[Math.floor(Math.random()*ufs.length)],
  ];});
  const ws=XLSX.utils.aoa_to_sheet([h,...rows]);
  wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'Acreditações');
  sheetSource=null;updateSourceUi();
  document.getElementById('file-lbl').textContent='exemplo-breno.xlsx';
  document.getElementById('upload-screen').style.display='none';
  document.getElementById('dashboard-screen').style.display='flex';
  document.getElementById('dash-model-tag').textContent=activeModel.name;
  activeSheetIdx=0;buildSheetList();loadSheet(0);
}

// ── Criador de infográficos (do zero, estilo Canva) ───────────────
// Cada design é {id,name,w,h,bg,els,updated}; cada elemento é {id,type,x,y,w,h,p}.
// Os gráficos viram uma lista de primitivas (rect/text/path/arc) desenhada em SVG
// no editor e em canvas na exportação — assim o PNG sai igual ao que se vê na tela.
// Os designs ficam salvos neste navegador (localStorage), por usuário.
const IG_PAL=['#2563EB','#7C3AED','#06B6D4','#8B5CF6','#F59E0B','#10B981','#EC4899'];
const IG_SIZES=[
  {id:'post',name:'Post quadrado',w:1080,h:1080},
  {id:'retrato',name:'Retrato',w:1080,h:1350},
  {id:'apres',name:'Apresentação',w:1920,h:1080},
  {id:'a4',name:'Folha A4',w:1240,h:1754},
];
const IG_TYPES={text:'Texto',card:'Card',button:'Botão',kpi:'Número animado',bar:'Gráfico de barras',line:'Gráfico de linha',donut:'Gráfico de rosca',progress:'Barra de progresso'};
const IG_ICONS={
  text:'<svg viewBox="0 0 32 32"><path d="M8 9h16M16 9v15" stroke="#7C3AED" stroke-width="3" stroke-linecap="round" fill="none"/></svg>',
  card:'<svg viewBox="0 0 32 32"><rect x="5" y="7" width="22" height="18" rx="5" fill="#E0E7FF" stroke="#2563EB" stroke-width="2"/><path d="M10 14h8M10 19h12" stroke="#2563EB" stroke-width="2" stroke-linecap="round"/></svg>',
  button:'<svg viewBox="0 0 32 32"><rect x="3" y="10" width="26" height="12" rx="6" fill="#7C3AED"/><path d="M11 16h10" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>',
  kpi:'<svg viewBox="0 0 32 32"><text x="16" y="20" text-anchor="middle" font-family="Inter,sans-serif" font-weight="900" font-size="14" fill="#7C3AED">98%</text><path d="M9 25h14" stroke="#06B6D4" stroke-width="2" stroke-linecap="round"/></svg>',
  bar:'<svg viewBox="0 0 32 32"><rect x="5" y="15" width="5" height="12" rx="1.5" fill="#2563EB"/><rect x="13.5" y="8" width="5" height="19" rx="1.5" fill="#7C3AED"/><rect x="22" y="12" width="5" height="15" rx="1.5" fill="#06B6D4"/></svg>',
  line:'<svg viewBox="0 0 32 32"><path d="M4 24l7-8 6 4 11-12" stroke="#7C3AED" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="28" cy="8" r="2.5" fill="#06B6D4"/></svg>',
  donut:'<svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="10" fill="none" stroke="#E0E7FF" stroke-width="6"/><circle cx="16" cy="16" r="10" fill="none" stroke="#7C3AED" stroke-width="6" pathLength="100" stroke-dasharray="62 38" stroke-dashoffset="25"/></svg>',
  progress:'<svg viewBox="0 0 32 32"><rect x="4" y="13" width="24" height="7" rx="3.5" fill="#E0E7FF"/><rect x="4" y="13" width="16" height="7" rx="3.5" fill="#06B6D4"/></svg>',
};
const IG_FIELDS={
  text:[['text','Texto','area'],['size','Tamanho','num'],['weight','Peso','select',[[300,'Leve'],[400,'Normal'],[600,'Médio'],[800,'Negrito'],[900,'Extra']]],['align','Alinhamento','select',[['left','Esquerda'],['center','Centro'],['right','Direita']]],['color','Cor','color']],
  card:[['fill','Preenchimento','color'],['border','Borda','color'],['radius','Arredondamento','num'],['shadow','Sombra','check']],
  button:[['label','Texto do botão','text'],['size','Tamanho do texto','num'],['radius','Arredondamento','num'],['fill','Cor do botão','color'],['color','Cor do texto','color'],['pulse','Pulsar (animação contínua)','check']],
  kpi:[['value','Valor','num'],['dec','Casas decimais','num'],['prefix','Antes do número','text'],['suffix','Depois do número','text'],['label','Legenda','text'],['size','Tamanho','num'],['color','Cor do número','color'],['ink','Cor da legenda','color']],
  bar:[['title','Título','text'],['data','Dados — um por linha: rótulo;valor','area'],['color','Cor das barras','color'],['ink','Cor do texto','color'],['values','Mostrar valores','check']],
  line:[['title','Título','text'],['data','Dados — um por linha: rótulo;valor','area'],['color','Cor da linha','color'],['ink','Cor do texto','color'],['values','Mostrar valores','check']],
  donut:[['title','Título','text'],['data','Dados — um por linha: rótulo;valor','area'],['ink','Cor do texto','color'],['values','Mostrar porcentagens','check']],
  progress:[['label','Legenda','text'],['value','Porcentagem','num'],['color','Cor','color'],['ink','Cor do texto','color']],
};
// Animação de entrada escolhida para cada bloco (p.fx); "auto" mantém a padrão do tipo
const IG_FX_BASE=[['auto','Padrão'],['slide','Desliza da esquerda'],['drop','Cai de cima'],['zoom','Cresce com salto'],['flip','Gira na horizontal'],['none','Sem animação']];
const IG_FX_OPTS={bar:[...IG_FX_BASE,['bounce','Barras balançam']],donut:[...IG_FX_BASE,['spin','Gira ao entrar']],line:IG_FX_BASE};
for(const t of Object.keys(IG_FIELDS))IG_FIELDS[t]=[...IG_FIELDS[t],['fx','Animação de entrada','select',IG_FX_OPTS[t]||IG_FX_BASE]];
const igFxClass=el=>el.p.fx&&el.p.fx!=='auto'?` fx-${el.p.fx}`:'';
function igDefaults(type){
  switch(type){
    case 'text':return{w:640,h:90,p:{text:'Seu título aqui',size:64,weight:800,color:'#0E1952',align:'left'}};
    case 'card':return{w:420,h:260,p:{fill:'#FFFFFF',border:'#E2E1ED',radius:28,shadow:true}};
    case 'button':return{w:320,h:88,p:{label:'Saiba mais',size:30,radius:44,fill:'#7C3AED',color:'#FFFFFF',pulse:true}};
    case 'kpi':return{w:360,h:170,p:{value:98,dec:0,prefix:'',suffix:'%',label:'Conformidade',size:96,color:'#7C3AED',ink:'#0E1952'}};
    case 'bar':return{w:640,h:400,p:{title:'Conformidade por setor',data:'Ensino;92\nPesquisa;78\nExtensão;85\nGestão;64',color:'#2563EB',ink:'#0E1952',values:true}};
    case 'line':return{w:640,h:380,p:{title:'Evolução mensal',data:'Jan;40\nFev;52\nMar;48\nAbr;66\nMai;71\nJun;84',color:'#7C3AED',ink:'#0E1952',values:true}};
    case 'donut':return{w:520,h:340,p:{title:'Status',data:'Aprovado;58\nEm análise;24\nPendente;18',ink:'#0E1952',values:true}};
    case 'progress':return{w:560,h:90,p:{label:'Meta anual',value:72,color:'#06B6D4',ink:'#0E1952'}};
  }
}
let igDoc=null,igSel=null,igHist=[],igHistI=-1,igScale=1,igSaveT=null,igPlayT=null,igTplThumbs=null;
// igSelIds = todos os selecionados; igSel = o id só quando há exatamente um (é o que o painel edita)
let igSelIds=[],igZoom=null,igClipboard=null,igPasteN=0; // igZoom null = ajustar à tela
let igDocKey=null; // chave de quem abriu o design: um salvamento pendente não vai para outra conta após sair
const igUid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
const igById=id=>igDoc&&igDoc.els.find(e=>e.id===id);
const igKey=()=>'acredite.designs.'+(currentUser?currentUser.email:'anon');
const igFmt=(v,dec)=>Number(v||0).toLocaleString('pt-BR',{minimumFractionDigits:dec||0,maximumFractionDigits:dec==null?1:dec});
function igLoadAll(key=igKey()){try{return JSON.parse(localStorage.getItem(key)||'[]');}catch(e){return[];}}
function igStoreAll(list,key=igKey()){try{localStorage.setItem(key,JSON.stringify(list));return true;}catch(e){return false;}}
function igMk(type,x,y,w,h,p){const d=igDefaults(type);return{id:igUid(),type,x,y,w:w||d.w,h:h||d.h,p:{...d.p,...p}};}
function igBlank(sizeId){const s=IG_SIZES.find(z=>z.id===sizeId)||IG_SIZES[0];return{id:igUid(),name:'Infográfico sem título',w:s.w,h:s.h,bg:{c1:'#FFFFFF',c2:'#EEF2FF',grad:false},els:[],updated:Date.now()};}
function igData(s){
  return String(s||'').split('\n').map(l=>{const m=l.split(/[;\t]/);return{l:(m[0]||'').trim(),v:parseFloat(String(m[1]||'').replace(',','.'))||0};})
    .filter(d=>d.l||d.v).slice(0,12);
}
const igKpiTxt=(p,v)=>`${p.prefix||''}${igFmt(v,Math.max(0,Math.min(4,+p.dec||0)))}${p.suffix||''}`;
const igBgCss=bg=>bg.grad?`linear-gradient(135deg,${bg.c1},${bg.c2})`:bg.c1;

// ── Modelos prontos ──
const IG_TPLS=[
  {id:'relatorio',name:'Relatório de qualidade',desc:'Retrato · KPIs, barras e rosca',build(){
    const d=igBlank('retrato');d.name='Relatório de qualidade';d.bg={c1:'#F5F3FF',c2:'#E0E7FF',grad:true};
    d.els=[
      igMk('text',80,80,700,40,{text:'RELATÓRIO 2026',size:26,weight:800,color:'#7C3AED'}),
      igMk('text',80,122,920,96,{text:'Qualidade em números',size:76,weight:900}),
      igMk('text',80,222,920,44,{text:'Resultados do programa de acreditação institucional',size:30,weight:400,color:'#4D5A8C'}),
      igMk('card',80,300,296,220),igMk('card',392,300,296,220),igMk('card',704,300,296,220),
      igMk('kpi',108,336,250,160,{value:94,suffix:'%',label:'Conformidade',size:80,color:'#2563EB'}),
      igMk('kpi',420,336,250,160,{value:128,suffix:'',label:'Processos avaliados',size:80,color:'#7C3AED'}),
      igMk('kpi',732,336,250,160,{value:4.8,dec:1,suffix:'',label:'Nota média',size:80,color:'#06B6D4'}),
      igMk('card',80,550,920,410),
      igMk('bar',120,580,840,350,{title:'Conformidade por setor',data:'Ensino;92\nPesquisa;78\nExtensão;85\nGestão;64\nInfraestrutura;71\nTecnologia;88'}),
      igMk('card',80,990,452,260),igMk('donut',104,1012,404,216,{title:'Status das acreditações'}),
      igMk('card',548,990,452,260),
      igMk('progress',580,1014,388,72,{label:'Meta anual',value:72}),
      igMk('progress',580,1104,388,72,{label:'Documentação',value:88,color:'#7C3AED'}),
      igMk('button',580,1192,220,44,{label:'Ver detalhes',size:20,radius:22}),
      igMk('text',80,1282,920,32,{text:'acredite.se · Sistema para gestão de qualidade',size:20,weight:600,color:'#59628A'}),
    ];return d;}},
  {id:'indicadores',name:'Painel de indicadores',desc:'Post · tema escuro',build(){
    const d=igBlank('post');d.name='Painel de indicadores';d.bg={c1:'#0E1952',c2:'#3B1E8A',grad:true};
    const card=(x,y,w,h)=>igMk('card',x,y,w,h,{fill:'#24306E',border:'#3D4A8F',shadow:false,radius:24});
    const kpi=(x,y,value,suffix,label,color,dec)=>igMk('kpi',x,y,400,150,{value,suffix,label,color,dec:dec||0,size:80,ink:'#BEC5F5'});
    d.els=[
      igMk('text',80,72,920,80,{text:'Painel de indicadores',size:64,weight:900,color:'#FFFFFF'}),
      igMk('text',80,156,920,40,{text:'Atualizado em outubro de 2026',size:26,weight:400,color:'#BEC5F5'}),
      card(80,230,452,200),card(548,230,452,200),card(80,446,452,200),card(548,446,452,200),
      kpi(112,256,280,'','Avaliações concluídas','#67E8F9'),kpi(580,256,96,'%','Satisfação','#C4B5FD'),
      kpi(112,472,12,'','Setores acreditados','#93C5FD'),kpi(580,472,3.2,' dias','Tempo médio de resposta','#F9A8D4',1),
      card(80,662,920,340),
      igMk('line',112,686,856,292,{title:'Avaliações por mês',data:'Mai;18\nJun;26\nJul;31\nAgo;29\nSet;42\nOut;55',color:'#67E8F9',ink:'#E8EAFF'}),
    ];return d;}},
  {id:'apresentacao',name:'Resultado da acreditação',desc:'Apresentação 16:9',build(){
    const d=igBlank('apres');d.name='Resultado da acreditação';
    d.els=[
      igMk('card',0,0,700,1080,{fill:'#6D28D9',border:'#6D28D9',radius:0,shadow:false}),
      igMk('text',80,120,560,40,{text:'RESULTADO FINAL',size:30,weight:800,color:'#DDD6FE'}),
      igMk('text',80,176,560,280,{text:'Instituição acreditada com distinção',size:76,weight:900,color:'#FFFFFF'}),
      igMk('kpi',80,520,560,220,{value:4.8,dec:1,suffix:'/5',label:'Nota geral da avaliação',size:130,color:'#FFFFFF',ink:'#DDD6FE'}),
      igMk('button',80,860,360,96,{label:'Conheça o relatório',size:30,radius:48,fill:'#FFFFFF',color:'#6D28D9'}),
      igMk('bar',800,110,1040,470,{title:'Pontuação por dimensão',data:'Ensino;4,9\nPesquisa;4,5\nExtensão;4,7\nGestão;4,6\nInfraestrutura;4,8',color:'#7C3AED'}),
      igMk('donut',800,650,560,340,{title:'Recomendações',data:'Atendidas;71\nEm andamento;21\nNovas;8'}),
      igMk('progress',1420,700,420,90,{label:'Plano de ação',value:64}),
      igMk('progress',1420,830,420,90,{label:'Capacitação da equipe',value:91,color:'#7C3AED'}),
    ];return d;}},
];

// ── Primitivas dos elementos (compartilhadas por SVG e canvas) ──
function igPrims(el){
  const {w,h,p}=el,P=[],ink=p.ink||'#0E1952';
  const ts=Math.max(16,Math.min(34,h*.075)),top=p.title?ts*2.2:0;
  if(p.title)P.push({t:'text',x:0,y:ts*.6,s:ts,txt:p.title,fill:ink,wt:800});
  if(el.type==='card'){
    P.push({t:'rect',x:0,y:0,w,h,r:Math.min(+p.radius||0,w/2,h/2),fill:p.fill,stroke:p.border,shadow:p.shadow});
  }else if(el.type==='button'){
    P.push({t:'rect',x:0,y:0,w,h,r:Math.min(+p.radius||0,h/2,w/2),fill:p.fill});
    P.push({t:'text',x:w/2,y:h/2,s:+p.size||24,txt:p.label,fill:p.color,wt:700,anchor:'middle'});
  }else if(el.type==='kpi'){
    const vs=+p.size||80,ls=Math.max(13,vs*.26);
    P.push({t:'text',x:0,y:vs*.55,s:vs,txt:igKpiTxt(p,p.value),fill:p.color,wt:900,count:1});
    P.push({t:'text',x:0,y:vs*1.12+ls*.6,s:ls,txt:p.label,fill:ink,wt:600,op:.8,maxw:w});
  }else if(el.type==='progress'){
    const v=Math.max(0,Math.min(100,+p.value||0)),ls=Math.max(14,Math.min(30,h*.3)),th=Math.max(8,h*.28),ty=h-th;
    P.push({t:'text',x:0,y:ls*.6,s:ls,txt:p.label,fill:ink,wt:700,maxw:Math.max(ls,w-ls*3.4)});
    P.push({t:'text',x:w,y:ls*.6,s:ls,txt:igFmt(v,0)+'%',fill:p.color,wt:800,anchor:'end'});
    P.push({t:'rect',x:0,y:ty,w,h:th,r:th/2,fill:ink,op:.1});
    P.push({t:'rect',x:0,y:ty,w:w*v/100,h:th,r:th/2,fill:p.color,anim:'grow'});
  }else if(el.type==='bar'){
    const d=igData(p.data);if(!d.length)return P;
    const ls=Math.max(12,Math.min(22,h*.05)),bottom=ls*2.2,vh=p.values?ls*1.8:0;
    const chartH=Math.max(10,h-top-bottom-vh),max=Math.max(...d.map(x=>x.v),1),gap=w/d.length,bw=gap*.62;
    P.push({t:'path',d:`M0 ${h-bottom}H${w}`,stroke:ink,sw:2,op:.15});
    d.forEach((x,i)=>{
      const bh=chartH*Math.max(0,x.v)/max,bx=i*gap+(gap-bw)/2,by=h-bottom-bh;
      P.push({t:'rect',x:bx,y:by,w:bw,h:bh,r:Math.min(12,bw/4,bh/2),fill:p.color,op:1-i%2*.22,anim:'bar',i});
      if(p.values)P.push({t:'text',x:bx+bw/2,y:by-ls*.9,s:ls,txt:igFmt(x.v),fill:ink,wt:700,anchor:'middle',anim:'pop',i});
      P.push({t:'text',x:bx+bw/2,y:h-bottom+ls*1.1,s:ls*.9,txt:x.l,fill:ink,wt:500,anchor:'middle',op:.75,maxw:gap*.96});
    });
  }else if(el.type==='line'){
    const d=igData(p.data);if(!d.length)return P;
    const ls=Math.max(12,Math.min(22,h*.05)),bottom=ls*2.2,pad=w*.05,y0=top+(p.values?ls*1.8:ls*.6),y1=h-bottom;
    const max=Math.max(...d.map(x=>x.v),1),min=Math.min(0,...d.map(x=>x.v));
    const pts=d.map((x,i)=>[pad+(d.length<2?(w-pad*2)/2:i*(w-pad*2)/(d.length-1)),y1-(x.v-min)/(max-min||1)*(y1-y0)]);
    const line=pts.map((q,i)=>(i?'L':'M')+q[0].toFixed(1)+' '+q[1].toFixed(1)).join('');
    P.push({t:'path',d:`M0 ${y1}H${w}`,stroke:ink,sw:2,op:.15});
    P.push({t:'path',d:`${line}L${pts[pts.length-1][0].toFixed(1)} ${y1}L${pts[0][0].toFixed(1)} ${y1}Z`,fill:p.color,op:.14,anim:'fade'});
    P.push({t:'path',d:line,stroke:p.color,sw:Math.max(3,h*.012),anim:'line'});
    pts.forEach((q,i)=>{
      P.push({t:'circle',cx:q[0],cy:q[1],r:Math.max(5,h*.016),fill:p.color,stroke:'#FFFFFF',sw:3,anim:'pop',i});
      if(p.values)P.push({t:'text',x:q[0],y:q[1]-ls*1.2,s:ls,txt:igFmt(d[i].v),fill:ink,wt:700,anchor:'middle',anim:'pop',i});
      P.push({t:'text',x:q[0],y:y1+ls*1.1,s:ls*.9,txt:d[i].l,fill:ink,wt:500,anchor:'middle',op:.75});
    });
  }else if(el.type==='donut'){
    const d=igData(p.data).filter(x=>x.v>0);if(!d.length)return P;
    const tot=d.reduce((s,x)=>s+x.v,0),r=Math.max(20,Math.min(h-top,w*.5)/2),sw=r*.34,cx=r,cy=top+(h-top)/2;
    let acc=0;
    d.forEach((x,i)=>{const pct=x.v/tot*100;P.push({t:'arc',cx,cy,r:r-sw/2,sw,start:acc,pct,stroke:IG_PAL[i%IG_PAL.length],i});acc+=pct;});
    P.push({t:'text',x:cx,y:cy,s:r*.42,txt:igFmt(d[0].v/tot*100,0)+'%',fill:ink,wt:900,anchor:'middle',anim:'pop',i:0});
    const ls=Math.max(12,Math.min(20,(h-top)/(d.length*2.6))),lx=cx+r+Math.max(16,w*.05),ly=cy-(d.length-1)*ls*1.25;
    d.forEach((x,i)=>{
      const y=ly+i*ls*2.5;
      P.push({t:'rect',x:lx,y:y-ls*.45,w:ls*.9,h:ls*.9,r:ls*.25,fill:IG_PAL[i%IG_PAL.length]});
      P.push({t:'text',x:lx+ls*1.4,y,s:ls,txt:x.l+(p.values?'  '+igFmt(x.v/tot*100,0)+'%':''),fill:ink,wt:600,maxw:w-lx-ls*1.4});
    });
  }
  return P;
}
function igSvgPrim(q){
  const st=[];if(q.i!=null)st.push(`--i:${q.i}`);if(q.shadow)st.push('filter:drop-shadow(0 10px 22px rgba(14,25,82,.14))');
  const a=(q.op!=null?` opacity="${q.op}"`:'')+(q.anim?` class="ig-a-${q.anim}"`:'')+(st.length?` style="${st.join(';')}"`:'');
  if(q.t==='rect')return `<rect x="${q.x}" y="${q.y}" width="${Math.max(0,q.w)}" height="${Math.max(0,q.h)}" rx="${Math.max(0,q.r||0)}" fill="${esc(q.fill)}"${q.stroke?` stroke="${esc(q.stroke)}" stroke-width="2"`:''}${a}/>`;
  if(q.t==='text'){
    const txt=q.maxw?igClip(q.txt,q.s,q.wt,q.maxw):q.txt;
    return `<text x="${q.x}" y="${q.y}" font-size="${q.s}" font-weight="${q.wt}" fill="${esc(q.fill)}" text-anchor="${q.anchor||'start'}" dominant-baseline="central"${q.count?' data-count="1"':''}${a}>${esc(txt)}</text>`;
  }
  if(q.t==='path')return `<path d="${q.d}" fill="${q.fill?esc(q.fill):'none'}"${q.stroke?` stroke="${esc(q.stroke)}" stroke-width="${q.sw}" stroke-linecap="round" stroke-linejoin="round"`:''}${q.anim==='line'?' pathLength="1" stroke-dasharray="1"':''}${a}/>`;
  if(q.t==='circle')return `<circle cx="${q.cx}" cy="${q.cy}" r="${q.r}" fill="${esc(q.fill)}" stroke="${esc(q.stroke)}" stroke-width="${q.sw}"${a}/>`;
  if(q.t==='arc')return `<circle cx="${q.cx}" cy="${q.cy}" r="${q.r}" fill="none" stroke="${esc(q.stroke)}" stroke-width="${q.sw}" pathLength="100" stroke-dasharray="${q.pct} ${100-q.pct}" stroke-dashoffset="${25-q.start}" class="ig-a-arc" style="--i:${q.i}"/>`;
  return '';
}
// Corta rótulos longos com "…" para caber na largura (mesma medida no SVG e no canvas)
let igMeasureCtx=null;
function igClip(txt,size,wt,maxw){
  igMeasureCtx=igMeasureCtx||document.createElement('canvas').getContext('2d');
  const c=igMeasureCtx;c.font=`${wt} ${size}px Inter,sans-serif`;
  let s=String(txt);if(c.measureText(s).width<=maxw)return s;
  while(s.length>1&&c.measureText(s+'…').width>maxw)s=s.slice(0,-1);
  return s+'…';
}
function igInner(el){
  if(el.type==='text'){const p=el.p;return `<div class="ig-text" style="font-size:${+p.size||16}px;font-weight:${+p.weight||400};color:${esc(p.color)};text-align:${esc(p.align)}">${esc(p.text)}</div>`;}
  return `<svg viewBox="0 0 ${el.w} ${el.h}" preserveAspectRatio="none" aria-hidden="true">${igPrims(el).map(igSvgPrim).join('')}</svg>`;
}
const igHandles=()=>['nw','n','ne','e','se','s','sw','w'].map(d=>`<span class="ig-h" data-dir="${d}"></span>`).join('');

// ── Desenho em canvas (PNG, PDF e miniaturas) ──
function igRender(doc,scale){
  const cv=document.createElement('canvas');cv.width=Math.max(1,Math.round(doc.w*scale));cv.height=Math.max(1,Math.round(doc.h*scale));
  const ctx=cv.getContext('2d');ctx.scale(scale,scale);
  if(doc.bg.grad){
    const ang=135*Math.PI/180,len=Math.abs(doc.w*Math.sin(ang))+Math.abs(doc.h*Math.cos(ang)),dx=Math.sin(ang)*len/2,dy=-Math.cos(ang)*len/2;
    const g=ctx.createLinearGradient(doc.w/2-dx,doc.h/2-dy,doc.w/2+dx,doc.h/2+dy);g.addColorStop(0,doc.bg.c1);g.addColorStop(1,doc.bg.c2);ctx.fillStyle=g;
  }else ctx.fillStyle=doc.bg.c1;
  ctx.fillRect(0,0,doc.w,doc.h);
  doc.els.forEach(el=>{
    ctx.save();ctx.translate(el.x,el.y);
    if(el.type==='text')igPaintText(ctx,el);else igPrims(el).forEach(q=>igPaintPrim(ctx,q));
    ctx.restore();
  });
  return cv;
}
function igPaintText(ctx,el){
  const p=el.p,s=+p.size||16,lh=s*1.25;
  ctx.font=`${+p.weight||400} ${s}px Inter,sans-serif`;ctx.fillStyle=p.color;ctx.textBaseline='middle';
  ctx.textAlign=p.align==='center'?'center':p.align==='right'?'right':'left';
  const x=p.align==='center'?el.w/2:p.align==='right'?el.w:0,lines=[];
  String(p.text).split('\n').forEach(par=>{
    let cur='';
    par.split(/(\s+)/).forEach(word=>{const t=cur+word;if(cur.trim()&&ctx.measureText(t.trimEnd()).width>el.w){lines.push(cur.trimEnd());cur=word.trimStart();}else cur=t;});
    lines.push(cur.trimEnd());
  });
  lines.forEach((l,i)=>ctx.fillText(l,x,lh*(i+.5)));
}
function igPaintPrim(ctx,q){
  ctx.save();ctx.globalAlpha=q.op!=null?q.op:1;
  if(q.t==='rect'){
    if(q.w<=0||q.h<=0){ctx.restore();return;}
    ctx.beginPath();ctx.roundRect(q.x,q.y,q.w,q.h,Math.max(0,Math.min(q.r||0,q.w/2,q.h/2)));
    if(q.shadow){ctx.shadowColor='rgba(14,25,82,.14)';ctx.shadowBlur=22;ctx.shadowOffsetY=10;}
    ctx.fillStyle=q.fill;ctx.fill();ctx.shadowColor='transparent';
    if(q.stroke){ctx.lineWidth=2;ctx.strokeStyle=q.stroke;ctx.stroke();}
  }else if(q.t==='text'){
    ctx.font=`${q.wt} ${q.s}px Inter,sans-serif`;ctx.fillStyle=q.fill;ctx.textBaseline='middle';
    ctx.textAlign=q.anchor==='middle'?'center':q.anchor==='end'?'right':'left';
    ctx.fillText(q.maxw?igClip(q.txt,q.s,q.wt,q.maxw):q.txt,q.x,q.y);
  }else if(q.t==='path'){
    const path=new Path2D(q.d);
    if(q.fill){ctx.fillStyle=q.fill;ctx.fill(path);}
    if(q.stroke){ctx.strokeStyle=q.stroke;ctx.lineWidth=q.sw;ctx.lineCap='round';ctx.lineJoin='round';ctx.stroke(path);}
  }else if(q.t==='circle'){
    ctx.beginPath();ctx.arc(q.cx,q.cy,q.r,0,Math.PI*2);ctx.fillStyle=q.fill;ctx.fill();
    ctx.lineWidth=q.sw;ctx.strokeStyle=q.stroke;ctx.stroke();
  }else if(q.t==='arc'){
    const a0=-Math.PI/2+q.start/100*Math.PI*2;
    ctx.beginPath();ctx.arc(q.cx,q.cy,q.r,a0,a0+q.pct/100*Math.PI*2);ctx.lineWidth=q.sw;ctx.strokeStyle=q.stroke;ctx.stroke();
  }
  ctx.restore();
}
// ── Páginas ──
// Um design é {id,name,w,h,pages:[{id,bg,els}],page,updated}. igDoc.bg e igDoc.els são
// atalhos (não enumeráveis) para a página aberta: o editor segue mexendo "numa página" e o
// JSON salvo/desfazer leva só pages. Designs antigos ({bg,els}) viram uma página só.
const IG_MAX_PAGES=20;
function igWrap(doc){
  if(!Array.isArray(doc.pages)||!doc.pages.length)doc.pages=[{id:igUid(),bg:doc.bg||{c1:'#FFFFFF',c2:'#EEF2FF',grad:false},els:doc.els||[]}];
  delete doc.bg;delete doc.els;
  doc.page=Math.max(0,Math.min(doc.pages.length-1,+doc.page||0));
  Object.defineProperty(doc,'bg',{get(){return this.pages[this.page].bg;},set(v){this.pages[this.page].bg=v;},configurable:true});
  Object.defineProperty(doc,'els',{get(){return this.pages[this.page].els;},set(v){this.pages[this.page].els=v;},configurable:true});
  return doc;
}
// Uma página como documento simples, para desenhar em canvas
function igPageDoc(doc,i){
  const list=Array.isArray(doc.pages)&&doc.pages.length?doc.pages:[doc],p=list[Math.min(i,list.length-1)];
  return{w:doc.w,h:doc.h,bg:p.bg,els:p.els};
}
const igPageCount=doc=>Array.isArray(doc.pages)&&doc.pages.length?doc.pages.length:1;
const igThumb=doc=>igRender(igPageDoc(doc,0),360/Math.max(doc.w,doc.h)).toDataURL('image/jpeg',.82);

// ── Gerar com IA ──
// A IA (api/ai.php) devolve só o conteúdo: título, números, gráficos e barras.
// Aqui ele vira elementos diagramados, para o resultado sempre caber na página.
function igTextH(txt,size,wt,w){
  igMeasureCtx=igMeasureCtx||document.createElement('canvas').getContext('2d');
  const c=igMeasureCtx;c.font=`${wt} ${size}px Inter,sans-serif`;
  let lines=0;
  String(txt).split('\n').forEach(par=>{
    let cur='';lines++;
    par.split(/(\s+)/).forEach(word=>{const t=cur+word;if(cur.trim()&&c.measureText(t.trimEnd()).width>w){lines++;cur=word.trimStart();}else cur=t;});
  });
  return Math.ceil(lines*size*1.25)+4;
}
function igFromSpec(spec,W,H){
  const s={kicker:'',subtitle:'',footer:'',conclusion:'',kpis:[],charts:[],progress:[],highlights:[],...spec};
  const d={id:igUid(),name:(s.title||'Infográfico sem título').slice(0,80),w:W,h:H,pages:[],page:0,updated:Date.now()};
  const dark=s.theme==='dark',land=W>H*1.2,u=Math.min(W,H)/1080,R=Math.round;
  const ink=dark?'#FFFFFF':'#0E1952',soft=dark?'#BEC5F5':'#4D5A8C',accent=dark?'#C4B5FD':'#7C3AED';
  const pal=dark?['#67E8F9','#C4B5FD','#93C5FD','#F9A8D4']:['#2563EB','#7C3AED','#06B6D4','#EC4899'];
  const card=(x,y,w,h,p)=>igMk('card',x,y,w,h,{...(dark?{fill:'#24306E',border:'#3D4A8F',shadow:false,radius:24}:{radius:24}),...p});
  const text=(x,y,w,t,size,weight,color,align)=>igMk('text',x,y,w,igTextH(t,size,weight,w),{text:t,size,weight,color,align:align||'left'});
  const m=R(80*u),gap=R(22*u),pad=R(28*u),ncol=land?2:1,colW=R((W-m*2-(ncol-1)*gap*2)/ncol),colX=k=>m+k*(colW+gap*2);
  const footS=R(20*u),footH=R(footS*1.4),bottom=H-m-footH-gap;

  // Cada bloco sabe a própria altura numa coluna e desenha seus elementos em (x,y,w,h).
  // flex = gráfico que pode encolher até min ou crescer para ocupar a sobra da coluna.
  const blocks=[];
  {
    const parts=[];
    if(s.kicker)parts.push([s.kicker,R(26*u),800,accent,R(6*u)]);
    parts.push([s.title,R((land?72:76)*u),900,ink,R(10*u)]);
    if(s.subtitle)parts.push([s.subtitle,R(30*u),400,soft,0]);
    const h=parts.reduce((t,q)=>t+igTextH(q[0],q[1],q[2],colW)+q[4],0)+R(14*u);
    blocks.push({h,draw:(x,y,w)=>parts.map(q=>{const e=text(x,y,w,q[0],q[1],q[2],q[3]);y+=e.h+q[4];return e;})});
  }
  if(s.kpis.length){
    const max=land?3:4,rows=Math.ceil(s.kpis.length/max),per=Math.ceil(s.kpis.length/rows);
    for(let r=0;r<rows;r++){
      const chunk=s.kpis.slice(r*per,r*per+per),off=r*per;
      blocks.push({h:R(200*u),draw:(x,y,w,h)=>{
        const n=chunk.length,cw=R((w-gap*(n-1))/n),vs=R(Math.min(80*u,cw*.3)),out=[];
        chunk.forEach((k,i)=>{
          const cx=x+i*(cw+gap);
          out.push(card(cx,y,cw,h));
          out.push(igMk('kpi',cx+pad,y+pad,cw-pad*2,h-pad*2,{value:k.value,dec:Number.isInteger(k.value)?0:1,prefix:k.prefix,suffix:k.suffix,label:k.label,size:vs,color:pal[(off+i)%pal.length],ink:soft}));
        });
        return out;
      }});
    }
  }
  const insS=R(22*u);
  s.charts.forEach((c,i)=>{
    const ih=c.insight?igTextH(c.insight,insS,500,colW-pad*2):0,extra=ih?ih+R(12*u):0;
    blocks.push({h:R((land?420:460)*u)+extra,min:R((H<=W*1.05?230:280)*u)+extra,flex:true,draw:(x,y,w,h)=>{
      const ch=h-pad*2-extra,out=[card(x,y,w,h)];
      out.push(igMk(c.type,x+pad,y+pad,w-pad*2,ch,{title:c.title,data:c.data.map(p=>`${p.label.replace(/[;\t\n]/g,' ')};${p.value}`).join('\n'),color:pal[i%pal.length],ink,values:true}));
      if(ih)out.push(text(x+pad,y+pad+ch+R(12*u),w-pad*2,c.insight,insS,500,soft));
      return out;
    }});
  });
  if(s.progress.length){
    const ph=R(78*u),n=s.progress.length,h=n*ph+(n-1)*gap+pad*2;
    blocks.push({h,draw:(x,y,w)=>[card(x,y,w,h),...s.progress.map((p,i)=>igMk('progress',x+pad,y+pad+i*(ph+gap),w-pad*2,ph,{label:p.label,value:p.value,color:pal[(i+1)%pal.length],ink}))]});
  }
  if(s.highlights.length){
    const hs=R(34*u);
    blocks.push({h:igTextH('Destaques',hs,900,colW),keep:true,draw:(x,y,w)=>[text(x,y,w,'Destaques',hs,900,ink)]});
    const ts=R(27*u),bs=R(23*u);
    for(let r=0;r<s.highlights.length;r+=2){
      const pair=s.highlights.slice(r,r+2),cw=pair.length===2?R((colW-gap)/2):colW;
      const h=Math.max(...pair.map(q=>igTextH(q.title,ts,800,cw-pad*2)+R(8*u)+igTextH(q.text,bs,400,cw-pad*2)))+pad*2;
      blocks.push({h,draw:(x,y,w,hh)=>{
        const out=[],cw2=pair.length===2?R((w-gap)/2):w;
        pair.forEach((q,i)=>{
          const cx=x+i*(cw2+gap),t=text(cx+pad,y+pad,cw2-pad*2,q.title,ts,800,pal[(r+i)%pal.length]);
          out.push(card(cx,y,cw2,hh),t,text(cx+pad,y+pad+t.h+R(8*u),cw2-pad*2,q.text,bs,400,soft));
        });
        return out;
      }});
    }
  }
  if(s.conclusion){
    const ls=R(20*u),cs=R(30*u),lh=igTextH('CONCLUSÃO',ls,800,colW),h=pad*2+lh+R(8*u)+igTextH(s.conclusion,cs,700,colW-pad*2);
    blocks.push({h,draw:(x,y,w,hh)=>{
      const fill=dark?'#C4B5FD':'#6D28D9',fg=dark?'#0E1952':'#FFFFFF';
      return[card(x,y,w,hh,{fill,border:fill,shadow:false}),text(x+pad,y+pad,w-pad*2,'CONCLUSÃO',ls,800,fg),text(x+pad,y+pad+lh+R(8*u),w-pad*2,s.conclusion,cs,700,fg)];
    }});
  }

  // Distribui os blocos: na primeira coluna da página onde couber; senão, página nova
  const pages=[];
  const newPage=()=>{
    const pg={top:m,head:null,cols:Array.from({length:ncol},()=>[])};
    if(pages.length){
      // Páginas seguintes repetem o título pequeno no topo
      const t=text(m,m,W-m*2,(s.kicker?s.kicker+' · ':'')+s.title,R(22*u),800,accent);
      pg.head=t;pg.top=m+t.h+gap;
    }
    pg.y=pg.cols.map(()=>pg.top);
    pages.push(pg);return pg;
  };
  let pg=newPage(),stick=-1;
  blocks.forEach((b,k)=>{
    const next=blocks[k+1],need=b.keep&&next?b.h+gap+(next.min||next.h):(b.min||b.h);
    const fits=c=>pg.y[c]+need<=bottom||pg.y[c]===pg.top;
    let c=stick>=0&&fits(stick)?stick:pg.cols.findIndex((_,i)=>fits(i));
    if(c<0){pg=newPage();c=0;}
    // Gráficos entram no tamanho mínimo (cabe mais por página) e crescem depois
    const h=b.flex?b.min:b.h;
    pg.cols[c].push({b,h});pg.y[c]+=h+gap;
    stick=b.keep?c:-1;
  });
  // Sobra no fim de uma coluna vira altura extra para os gráficos dela
  d.pages=pages.map((pg,pi)=>{
    const els=pg.head?[pg.head]:[];
    pg.cols.forEach((items,c)=>{
      if(!items.length)return;
      const used=items.reduce((t,it)=>t+it.h,0)+gap*(items.length-1),flex=items.filter(it=>it.b.flex);
      const free=Math.max(0,bottom-pg.top-used);
      flex.forEach(it=>{it.h+=Math.min(Math.floor(free/flex.length),R(it.b.h*1.25)-it.h);});
      let y=pg.top;
      items.forEach(it=>{els.push(...it.b.draw(colX(c),y,colW,it.h));y+=it.h+gap;});
    });
    const fy=H-m-footH+R(10*u);
    if(s.footer)els.push(text(m,fy,W-m*2-R(140*u),s.footer,footS,600,soft));
    if(pages.length>1)els.push(text(W-m-R(140*u),fy,R(140*u),`${pi+1} / ${pages.length}`,footS,700,soft,'right'));
    return{id:igUid(),bg:dark?{c1:'#0E1952',c2:'#3B1E8A',grad:true}:{c1:'#F5F3FF',c2:'#E0E7FF',grad:true},els};
  });
  return d;
}
let igAiBusy=false;
async function igAiSpec(prompt,btn){
  if(igAiBusy)return null;
  if(prompt.trim().length<5){showToast('Descreva o infográfico que você quer.');return null;}
  igAiBusy=true;
  const old=btn.innerHTML;btn.disabled=true;btn.textContent='Gerando…';
  try{return (await api('ai.php?action=generate',{prompt})).spec;}
  catch(e){showToast(e.message);return null;}
  finally{igAiBusy=false;if(btn.isConnected){btn.disabled=false;btn.innerHTML=old;}}
}
const IG_AI_HINT='Ex.: Relatório de qualidade 2026: 94% de conformidade, 128 processos avaliados, nota média 4,8. Conformidade por setor: Ensino 92, Pesquisa 78, Extensão 85, Gestão 64.';
const IG_AI_ICO='<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.2 6.3L20.5 10l-6.3 2.2L12 18.5l-2.2-6.3L3.5 10l6.3-1.7zM19 15l.9 2.6 2.6.9-2.6.9L19 22l-.9-2.6-2.6-.9 2.6-.9z"/></svg>';

// ── Gerar a partir de dados (planilha aberta, CRM ou exportação do Ramper) ──
// Não usa IA: conta categorias, soma e média das colunas numéricas e agrupa datas por mês.
// Os números batem com a planilha. Quem chama passa headers (cabeçalhos) e rows (texto).
const IG_NUM_RE=/^-?\d{1,3}(\.\d{3})+(,\d+)?$|^-?\d+(,\d+)?$|^-?\d+(\.\d+)?$/;
const IG_DATE_RE=/^\d{1,2}\/\d{1,2}\/\d{4}$|^\d{4}-\d{2}-\d{2}/;
const sheetCell=v=>v instanceof Date?v.toLocaleDateString('pt-BR'):String(v??'').trim();
const round=(v,d)=>Math.round(v*10**d)/10**d;
const shorten=(t,n)=>String(t).length>n?String(t).slice(0,n-1)+'…':String(t);
function igNum(v){
  const s=String(v).trim();
  if(!IG_NUM_RE.test(s))return null;
  if(s.includes(','))return Number(s.replace(/\./g,'').replace(',','.'));
  return Number(/^-?\d{1,3}(\.\d{3})+$/.test(s)?s.replace(/\./g,''):s);
}
function igMonthKey(v){
  const m=v.includes('/')?v.split('/').reverse():v.split('-');
  return `${m[0]}-${m[1].padStart(2,'0')}`;
}
function igAutoSpec(o){
  const H=o.headers,R=o.rows,n=R.length;
  const col=i=>R.map(r=>r[i]).filter(v=>v!=='');
  const tally=i=>{const m=new Map();col(i).forEach(v=>m.set(v,(m.get(v)||0)+1));return[...m].sort((a,b)=>b[1]-a[1]);};
  const kinds=H.map((_,i)=>{
    const vals=col(i);
    if(!vals.length)return'empty';
    if(vals.filter(v=>IG_DATE_RE.test(v)).length>=vals.length*.8)return'date';
    if(vals.filter(v=>igNum(v)!==null).length>=vals.length*.8)return'num';
    return'cat';
  });
  // Categorias úteis: entre 2 e 12 valores e repetidas (nomes e códigos sem repetição ficam de fora)
  const cats=H.map((_,i)=>i).filter(i=>{if(kinds[i]!=='cat')return false;const d=tally(i).length;return d>=2&&d<=12&&d<col(i).length;});
  const numIdx=kinds.indexOf('num'),dateIdx=kinds.indexOf('date');
  const charts=[];
  cats.slice(0,2).forEach(i=>{
    const t=tally(i),top=t.slice(0,8),rest=t.slice(8).reduce((s,[,c])=>s+c,0);
    const data=top.map(([l,c])=>({label:shorten(l,18),value:c}));
    if(rest)data.push({label:'Outros',value:rest});
    charts.push({type:t.length<=5?'donut':'bar',title:`Por ${H[i]}`,data});
  });
  if(numIdx>=0&&cats.length){
    const i=cats[0],m=new Map();
    R.forEach(r=>{const v=igNum(r[numIdx]);if(v!==null&&r[i]!=='')m.set(r[i],(m.get(r[i])||0)+v);});
    const data=[...m].sort((a,b)=>b[1]-a[1]).slice(0,8).map(([l,v])=>({label:shorten(l,18),value:round(v,2)}));
    if(data.length>=2&&charts.length<4)charts.push({type:'bar',title:`${H[numIdx]} por ${H[i]}`,data});
  }
  if(dateIdx>=0&&charts.length<4){
    const m=new Map();
    col(dateIdx).filter(v=>IG_DATE_RE.test(v)).forEach(v=>{const k=igMonthKey(v);m.set(k,(m.get(k)||0)+1);});
    const keys=[...m.keys()].sort().slice(-12);
    if(keys.length>=2)charts.push({type:'line',title:`${H[dateIdx]} por mês`,data:keys.map(k=>({label:k.slice(5)+'/'+k.slice(2,4),value:m.get(k)}))});
  }
  const kpis=[{value:n,prefix:'',suffix:'',label:'Registros'}];
  if(numIdx>=0){
    const vals=R.map(r=>igNum(r[numIdx])).filter(v=>v!==null);
    const sum=vals.reduce((a,b)=>a+b,0);
    if(vals.length){
      kpis.push({value:round(sum,2),prefix:'',suffix:'',label:shorten(`Total de ${H[numIdx]}`,28)});
      kpis.push({value:round(sum/vals.length,1),prefix:'',suffix:'',label:shorten(`Média de ${H[numIdx]}`,28)});
    }
  }
  const highlights=[];
  if(cats.length){
    const i=cats[0],[l,c]=tally(i)[0],base=col(i).length;
    highlights.push({title:shorten(`${l} lidera`,40),text:`${c} de ${base} registros (${Math.round(c/base*100)}%) em ${H[i]}.`});
  }
  const blanks=H.map((_,i)=>R.filter(r=>r[i]==='').length),worst=blanks.indexOf(Math.max(...blanks));
  if(blanks[worst]>0)highlights.push({title:'Campos em branco',text:`${blanks[worst]} de ${n} linhas sem preenchimento em ${H[worst]}.`});
  if(numIdx>=0&&n){
    let best=-1,bv=-Infinity;
    R.forEach((r,k)=>{const v=igNum(r[numIdx]);if(v!==null&&v>bv){bv=v;best=k;}});
    if(best>=0)highlights.push({title:shorten(`Maior ${H[numIdx]}`,40),text:`${round(bv,2).toLocaleString('pt-BR')} em ${shorten(R[best][0]||'(sem nome)',60)}.`});
  }
  return{
    kicker:o.kicker||'RELATÓRIO',title:o.title,subtitle:`${n} registros · ${H.length} campos`,theme:'light',
    kpis:[...(o.kpis||[]),...kpis].slice(0,4),charts:charts.slice(0,4),progress:(o.progress||[]).slice(0,4),
    highlights:highlights.slice(0,4),
    conclusion:cats.length?`${n} registros analisados. ${tally(cats[0])[0][0]} é a categoria mais frequente em ${H[cats[0]]}.`:`${n} registros analisados.`,
    footer:o.footer||`Fonte: ${o.source||o.title}`,
  };
}
async function igShowSheet(opts,sizeId){
  const size=IG_SIZES.find(z=>z.id===sizeId)||IG_SIZES[0];
  await document.fonts.ready;
  const doc=igFromSpec(igAutoSpec(opts),size.w,size.h);
  openIgPage();igOpen(doc);
  showToast(`Pronto! ${doc.pages.length>1?doc.pages.length+' páginas criadas. ':''}Confira os números antes de usar.`);
}
function igFromOpenSheet(){
  if(!allRows.length||!cols.length){showToast('Abra uma planilha no painel primeiro.');return;}
  igShowSheet({title:document.getElementById('file-lbl').textContent.replace(/\.[^.]+$/,'')||'Planilha',kicker:'PLANILHA',
    headers:cols.map(c=>c.name),rows:allRows.map(row=>cols.map((c,i)=>sheetCell(row[i])))},document.getElementById('ig-data-size').value);
}
document.getElementById('ig-home').addEventListener('click',e=>{
  if(e.target.closest('[data-ig-sheet]'))igFromOpenSheet();
  if(e.target.closest('#ig-ramper-btn'))document.getElementById('ig-ramper-file').click();
});
document.getElementById('ig-home').addEventListener('change',async e=>{
  if(e.target.id!=='ig-ramper-file'||!e.target.files[0])return;
  const file=e.target.files[0];e.target.value='';
  try{const p=await crmReadRamper(file);await igShowSheet({title:p.name,kicker:'RAMPER',source:'Exportação do Ramper',headers:p.headers,rows:p.rows},document.getElementById('ig-data-size').value);}
  catch(err){showToast(err.message||'Não consegui ler a planilha.');}
});

// ── Abrir / fechar ──
function openIgPage(){
  igShowHome();
  openPage('ig-page');
}
function igShowHome(){
  igFlushSave();
  igDoc=null;igSel=null;igSelIds=[];
  document.getElementById('ig-ai-pop').hidden=true;document.getElementById('ig-ai-open').setAttribute('aria-expanded','false');
  document.getElementById('ig-editor').hidden=true;
  document.getElementById('ig-head-actions').hidden=true;
  document.getElementById('ig-title').hidden=false;
  const home=document.getElementById('ig-home');home.hidden=false;
  if(!igTplThumbs)igTplThumbs=Object.fromEntries(IG_TPLS.map(t=>[t.id,igThumb(t.build())]));
  const list=igLoadAll().sort((a,b)=>b.updated-a.updated);
  const ico=(d)=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  home.innerHTML=`
    <div class="ig-hero"><h2>Crie um infográfico do zero</h2><p>Descreva o que você quer e deixe a IA montar, ou escolha um tamanho ou modelo abaixo. Depois é só ajustar e baixar em PNG ou PDF.</p>
      <form class="ig-ai" id="ig-ai-form">
        <textarea id="ig-ai-prompt" rows="3" maxlength="2000" aria-label="Descreva o infográfico" placeholder="${esc(IG_AI_HINT)}"></textarea>
        <div class="ig-ai-row">
          <select id="ig-ai-size" aria-label="Tamanho">${IG_SIZES.map(s=>`<option value="${s.id}">${s.name}</option>`).join('')}</select>
          <button class="sys-btn ig-ai-btn" type="submit">${IG_AI_ICO}Gerar com IA</button>
          <small>Confira números e textos antes de usar.</small>
        </div>
      </form>
    </div>
    <section class="ig-data"><div class="ig-sec-title">Gerar a partir de dados</div>
      <div class="ig-data-row">
        <select id="ig-data-size" aria-label="Tamanho">${IG_SIZES.map(s=>`<option value="${s.id}"${s.id==='apres'?' selected':''}>${s.name}</option>`).join('')}</select>
        <button class="sys-btn" type="button" data-ig-sheet${allRows.length&&cols.length?'':' disabled'}>Usar a planilha aberta</button>
        <button class="sys-btn" type="button" id="ig-ramper-btn">Importar do Ramper</button>
        <input type="file" id="ig-ramper-file" accept=".xlsx,.xls,.csv" hidden>
      </div>
      <small>Os números saem exatamente da planilha: gráficos por categoria, totais, médias e evolução por mês. Nada é inventado.</small>
    </section>
    <section><div class="ig-sec-title">Comece do zero</div><div class="ig-grid">${IG_SIZES.map((s,i)=>{const k=110/Math.max(s.w,s.h);return `
      <button class="ig-tile" type="button" data-ig-new="${s.id}" style="animation-delay:${i*50}ms">
        <div class="ig-tile-thumb"><div class="ig-size-box" style="width:${Math.round(s.w*k)}px;height:${Math.round(s.h*k)}px">+</div></div>
        <div class="ig-tile-body"><strong>${s.name}</strong><small>${s.w} × ${s.h} px</small></div>
      </button>`;}).join('')}</div></section>
    <section><div class="ig-sec-title">Modelos prontos</div><div class="ig-grid">${IG_TPLS.map((t,i)=>`
      <button class="ig-tile" type="button" data-ig-tpl="${t.id}" style="animation-delay:${i*60+200}ms">
        <div class="ig-tile-thumb"><img src="${igTplThumbs[t.id]}" alt=""></div>
        <div class="ig-tile-body"><strong>${esc(t.name)}</strong><small>${esc(t.desc)}</small></div>
      </button>`).join('')}</div></section>
    <section><div class="ig-sec-title">Seus designs</div>${list.length?`<div class="ig-grid">${list.map(d=>`
      <div class="ig-tile" role="button" tabindex="0" data-ig-open="${esc(d.id)}">
        <div class="ig-tile-thumb">${d.thumb?`<img src="${d.thumb}" alt="">`:''}</div>
        <div class="ig-tile-body"><strong>${esc(d.name)}</strong><small>${d.w} × ${d.h}${igPageCount(d)>1?` · ${igPageCount(d)} páginas`:''} · ${new Date(d.updated).toLocaleDateString('pt-BR')}</small></div>
        <div class="ig-tile-tools">
          <button type="button" data-ig-show="${esc(d.id)}" title="Apresentar" aria-label="Apresentar ${esc(d.name)}"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z"/></svg></button>
          <button type="button" data-ig-dup="${esc(d.id)}" title="Duplicar" aria-label="Duplicar ${esc(d.name)}">${ico('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>')}</button>
          <button type="button" data-ig-del="${esc(d.id)}" title="Excluir" aria-label="Excluir ${esc(d.name)}">${ico('<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>')}</button>
        </div>
      </div>`).join('')}</div>`:`<div class="ig-empty">Nenhum design ainda. Os infográficos que você criar aparecem aqui e ficam salvos neste navegador.</div>`}</section>`;
}
function igOpen(saved){
  const {thumb,...doc}=JSON.parse(JSON.stringify(saved)); // a miniatura não entra no histórico de desfazer
  igDoc=igWrap(doc);igSel=null;igSelIds=[];igZoom=null;igHist=[JSON.stringify(doc)];igHistI=0;igDocKey=igKey();
  document.getElementById('ig-home').hidden=true;
  document.getElementById('ig-title').hidden=true;
  document.getElementById('ig-editor').hidden=false;
  document.getElementById('ig-head-actions').hidden=false;
  document.getElementById('ig-name').value=doc.name;
  igUpdMascotBtn();
  document.getElementById('ig-status').textContent='';
  igRenderLeft();igRenderStage(true);igUpdUndo();
  if(!igLoadAll().some(d=>d.id===doc.id))igSaveNow();
}
document.getElementById('ig-home').addEventListener('click',e=>{
  const b=e.target.closest('[data-ig-new],[data-ig-tpl],[data-ig-open],[data-ig-dup],[data-ig-del],[data-ig-show]');if(!b)return;
  const list=igLoadAll();
  if(b.dataset.igShow){const d=list.find(x=>x.id===b.dataset.igShow);if(d)igShowOpen(d,0);}
  else if(b.dataset.igDel){
    const d=list.find(x=>x.id===b.dataset.igDel);
    if(d&&confirm(`Excluir "${d.name}"?`)){igStoreAll(list.filter(x=>x.id!==d.id));igShowHome();showToast('Design excluído.');}
  }else if(b.dataset.igDup){
    const d=list.find(x=>x.id===b.dataset.igDup);
    if(d){list.push({...JSON.parse(JSON.stringify(d)),id:igUid(),name:d.name+' (cópia)',updated:Date.now()});igStoreAll(list);igShowHome();}
  }else if(b.dataset.igOpen){const d=list.find(x=>x.id===b.dataset.igOpen);if(d)igOpen(d);}
  else if(b.dataset.igTpl)igOpen(IG_TPLS.find(t=>t.id===b.dataset.igTpl).build());
  else igOpen(igBlank(b.dataset.igNew));
});
document.getElementById('ig-home').addEventListener('keydown',e=>{
  if((e.key==='Enter'||e.key===' ')&&e.target.matches('[data-ig-open]')){e.preventDefault();e.target.click();}
  if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&e.target.id==='ig-ai-prompt'){e.preventDefault();e.target.form.requestSubmit();}
});
document.getElementById('ig-home').addEventListener('submit',async e=>{
  if(e.target.id!=='ig-ai-form')return;
  e.preventDefault();
  const f=e.target,size=IG_SIZES.find(z=>z.id===f.querySelector('#ig-ai-size').value)||IG_SIZES[0];
  const spec=await igAiSpec(f.querySelector('#ig-ai-prompt').value,f.querySelector('.ig-ai-btn'));
  if(!spec||document.getElementById('ig-home').hidden)return;
  await document.fonts.ready;
  const doc=igFromSpec(spec,size.w,size.h);
  igOpen(doc);
  showToast(`Pronto! ${doc.pages.length>1?doc.pages.length+' páginas criadas. ':''}Confira os números e textos antes de usar.`);
});
document.getElementById('ig-home-btn').addEventListener('click',openHome);
document.getElementById('sidebar-ig-btn').addEventListener('click',openIgPage);
document.getElementById('menu-ig-btn').addEventListener('click',openIgPage);
document.querySelector('#ig-page [data-close-page]').addEventListener('click',igFlushSave);

// ── Painel esquerdo: elementos, camadas e modelos ──
const igIco=d=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const igLockIco=on=>igIco(on?'<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>':'<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>');
function igRenderLeft(){
  document.getElementById('ig-tab-els').innerHTML=`
    <div class="ig-add-grid">${Object.keys(IG_TYPES).map(t=>`<button class="ig-add" type="button" data-ig-add="${t}">${IG_ICONS[t]}${IG_TYPES[t]}</button>`).join('')}</div>
    <p class="ig-hint">Clique para adicionar. Arraste para mover: o elemento encaixa nas bordas e no centro da página e dos outros elementos (segure <kbd>Alt</kbd> para soltar livre). Nas alças, <kbd>Shift</kbd> mantém a proporção. Dois cliques ou <kbd>Enter</kbd> editam um texto.<br><br>
    <kbd>Shift</kbd>+clique ou arrastar no fundo seleciona vários · <kbd>Ctrl</kbd>+<kbd>A</kbd> seleciona tudo · <kbd>Ctrl</kbd>+<kbd>C</kbd>/<kbd>X</kbd>/<kbd>V</kbd> copia, recorta e cola · <kbd>Ctrl</kbd>+<kbd>D</kbd> duplica · <kbd>Ctrl</kbd>+<kbd>Z</kbd> desfaz · <kbd>Del</kbd> exclui · setas movem (<kbd>Shift</kbd> = 10 px) · <kbd>Ctrl</kbd>+roda do mouse dá zoom · <kbd>Ctrl</kbd>+<kbd>I</kbd> abre a IA</p>`;
  document.getElementById('ig-tab-tpls').innerHTML=`<div class="ig-tpl-list">${IG_TPLS.map(t=>`
    <button class="ig-tile" type="button" data-ig-apply="${t.id}"><div class="ig-tile-thumb"><img src="${igTplThumbs?igTplThumbs[t.id]:igThumb(t.build())}" alt=""></div>
    <div class="ig-tile-body"><strong>${esc(t.name)}</strong><small>${esc(t.desc)}</small></div></button>`).join('')}</div>
    <p class="ig-hint">Aplicar um modelo troca o conteúdo da página atual (dá para desfazer).</p>`;
}
// Nome curto de cada elemento na lista de camadas
function igElName(el){
  const p=el.p,s={text:p.text,button:p.label,kpi:p.label,progress:p.label,bar:p.title,line:p.title,donut:p.title}[el.type];
  const t=String(s||'').split('\n')[0].trim();
  return t?(t.length>28?t.slice(0,27)+'…':t):IG_TYPES[el.type];
}
function igRenderLayers(){
  const box=document.getElementById('ig-tab-layers');if(!igDoc)return;
  if(!igDoc.els.length){box.innerHTML='<div class="ig-empty">A página está vazia. Adicione elementos na aba Elementos.</div>';return;}
  box.innerHTML=`<div class="ig-layers">${igDoc.els.slice().reverse().map(el=>`
    <div class="ig-layer${igSelIds.includes(el.id)?' sel':''}" draggable="true" data-layer="${esc(el.id)}">
      <span class="ig-layer-ico" aria-hidden="true">${IG_ICONS[el.type]}</span>
      <button type="button" class="ig-layer-name" data-layer-sel="${esc(el.id)}" title="${esc(IG_TYPES[el.type])}">${esc(igElName(el))}</button>
      <button type="button" class="ig-layer-lock${el.lock?' on':''}" data-layer-lock="${esc(el.id)}" title="${el.lock?'Destravar':'Travar'}" aria-label="${el.lock?'Destravar':'Travar'} ${esc(igElName(el))}" aria-pressed="${!!el.lock}">${igLockIco(el.lock)}</button>
    </div>`).join('')}</div>
    <p class="ig-hint">A camada de cima fica na frente. Arraste as linhas para mudar a ordem. Elementos travados não se movem nem são excluídos por engano.</p>`;
}
function igToggleLock(els){
  const on=!els.every(x=>x.lock);
  els.forEach(x=>{if(on)x.lock=true;else delete x.lock;});
  igRenderStage();igCommit();
}
document.querySelector('#ig-page .ig-left').addEventListener('click',e=>{
  const tab=e.target.closest('[data-ig-tab]');
  if(tab){
    document.querySelectorAll('[data-ig-tab]').forEach(b=>{const on=b===tab;b.classList.toggle('on',on);b.setAttribute('aria-selected',on);});
    ['els','layers','tpls'].forEach(k=>{document.getElementById('ig-tab-'+k).hidden=tab.dataset.igTab!==k;});
    return;
  }
  const lk=e.target.closest('[data-layer-lock]');
  if(lk){const el=igById(lk.dataset.layerLock);if(el)igToggleLock([el]);return;}
  const ls=e.target.closest('[data-layer-sel]');
  if(ls){if(e.shiftKey||e.ctrlKey||e.metaKey)igToggleSel(ls.dataset.layerSel);else igSelect(ls.dataset.layerSel);return;}
  const add=e.target.closest('[data-ig-add]');
  if(add){
    const el=igMk(add.dataset.igAdd,0,0);
    el.w=Math.min(el.w,igDoc.w*.8);el.x=Math.round((igDoc.w-el.w)/2);el.y=Math.round((igDoc.h-el.h)/2);
    igDoc.els.push(el);igSelIds=[el.id];igRenderStage();igCommit();
    const node=document.querySelector(`#ig-stage .ig-el[data-id="${el.id}"]`);
    if(node){node.classList.add('ig-enter');igCountUp(node,0);setTimeout(()=>node.classList.remove('ig-enter'),2200);}
    return;
  }
  const ap=e.target.closest('[data-ig-apply]');
  if(ap){
    const t=IG_TPLS.find(x=>x.id===ap.dataset.igApply).build();
    Object.assign(igDoc,{w:t.w,h:t.h,bg:t.bg,els:t.els});
    if(igDoc.name==='Infográfico sem título'){igDoc.name=t.name;document.getElementById('ig-name').value=t.name;}
    igSelIds=[];igRenderStage(true);igCommit();
  }
});
// ── IA dentro do editor: edita o que já existe (ou refaz a página) ──
// Campos de conteúdo que a IA pode ler e mudar em cada tipo (cards não têm conteúdo)
const IG_AI_FIELDS={text:['text'],button:['label'],kpi:['value','prefix','suffix','label'],bar:['title','data'],line:['title','data'],donut:['title','data'],progress:['label','value']};
const igAiPop=document.getElementById('ig-ai-pop');
// Com elementos selecionados, a IA mexe só neles; senão, na página toda
function igAiPool(){
  const sel=igSelEls().filter(e=>IG_AI_FIELDS[e.type]);
  return{sel:sel.length>0,els:(sel.length?sel:igDoc.els.filter(e=>IG_AI_FIELDS[e.type])).slice(0,40)};
}
function igAiScope(){
  if(igAiPop.hidden||!igDoc)return;
  const {sel,els}=igAiPool();
  document.getElementById('ig-ai-scope').textContent=sel?`Só ${els.length===1?'no elemento selecionado':`nos ${els.length} elementos selecionados`}`:'Na página inteira · selecione elementos para mexer só neles';
}
function igAiToggle(open){
  open=open==null?igAiPop.hidden:open;
  igAiPop.hidden=!open;
  document.getElementById('ig-ai-open').setAttribute('aria-expanded',open);
  if(open){igAiScope();document.getElementById('ig-ai-edit').focus();}
}
const igIsDark=()=>{const h=igDoc.bg.c1.replace('#','');const [r,g,b]=[0,2,4].map(i=>parseInt(h.substr(i,2),16)/255);return .2126*r+.7152*g+.0722*b<.4;};
// Cor "neutra" (cinza/azul-marinho/branco) pode trocar com o tema; cores da marca ficam
function igNeutral(hex){
  const h=String(hex||'').replace('#','');if(h.length!==6)return false;
  const v=[0,2,4].map(i=>parseInt(h.substr(i,2),16)/255),mx=Math.max(...v),mn=Math.min(...v);
  return mx===0||(mx-mn)/mx<.45&&(mx<.45||mn>.8);
}
function igRetheme(dark){
  igDoc.pages.forEach(pg=>{
    pg.bg=dark?{c1:'#0E1952',c2:'#3B1E8A',grad:true}:{c1:'#F5F3FF',c2:'#E0E7FF',grad:true};
    pg.els.forEach(el=>{
      const p=el.p;
      if(el.type==='card'&&igNeutral(p.fill))Object.assign(p,dark?{fill:'#24306E',border:'#3D4A8F',shadow:false}:{fill:'#FFFFFF',border:'#E2E1ED',shadow:true});
      if(el.type==='text'&&igNeutral(p.color))p.color=dark?(+p.weight>=600?'#FFFFFF':'#BEC5F5'):(+p.weight>=600?'#0E1952':'#4D5A8C');
      if(p.ink&&igNeutral(p.ink))p.ink=dark?'#E8EAFF':'#0E1952';
    });
  });
}
// Elementos novos pedidos à IA: entram no meio da página, em cascata, já selecionados
function igAiAdd(add){
  const dark=igIsDark(),ink=dark?'#E8EAFF':'#0E1952',pal=dark?['#67E8F9','#C4B5FD','#93C5FD','#F9A8D4']:['#2563EB','#7C3AED','#06B6D4','#EC4899'];
  const items=[
    ...add.charts.map((c,i)=>igMk(c.type,0,0,0,0,{title:c.title,data:c.data.map(d=>`${d.label};${d.value}`).join('\n'),color:pal[i%4],ink})),
    ...add.kpis.map((k,i)=>igMk('kpi',0,0,0,0,{value:k.value,dec:Number.isInteger(k.value)?0:1,prefix:k.prefix,suffix:k.suffix,label:k.label,color:pal[(i+1)%4],ink})),
    ...add.progress.map((p,i)=>igMk('progress',0,0,0,0,{label:p.label,value:p.value,color:pal[(i+2)%4],ink})),
  ];
  items.forEach((el,i)=>{
    el.w=Math.min(el.w,Math.round(igDoc.w*.8));
    el.x=Math.round((igDoc.w-el.w)/2+i*30);el.y=Math.round((igDoc.h-el.h)/2+i*30);
    igDoc.els.push(el);
  });
  return items.map(e=>e.id);
}
async function igAiCall(path,payload,btn,wait){
  if(igAiBusy)return null;
  igAiBusy=true;igAiPop.classList.add('busy');
  const old=btn.innerHTML;btn.disabled=true;btn.textContent=wait||'Pensando…';
  try{return await api(path,payload);}
  catch(e){showToast(e.message);return null;}
  finally{igAiBusy=false;igAiPop.classList.remove('busy');if(btn.isConnected){btn.disabled=false;btn.innerHTML=old;}}
}
async function igAiEdit(btn){
  const prompt=document.getElementById('ig-ai-edit').value.trim();
  if(prompt.length<3){showToast('Diga o que a IA deve mudar.');return;}
  const doc=igDoc,{els}=igAiPool();
  // A IA recebe ids curtos (e1, e2…) — mais fáceis de copiar certo para um modelo pequeno
  const alias={},elements=els.map((el,i)=>{
    const id='e'+(i+1),o={id,type:el.type};alias[id]=el;
    IG_AI_FIELDS[el.type].forEach(f=>{o[f]=String(el.p[f]??'');});
    return o;
  });
  const res=await igAiCall('ai.php?action=edit',{prompt,elements},btn);
  if(!res||igDoc!==doc)return; // saiu do design enquanto a IA trabalhava
  const touched=new Set();
  res.changes.forEach(c=>{
    const el=alias[c.id];if(!el||!IG_AI_FIELDS[el.type].includes(c.field))return;
    const v=c.field==='value'?+c.value:c.value;
    if(el.p[c.field]===v)return;
    el.p[c.field]=v;
    if(c.field==='value'&&el.type==='kpi')el.p.dec=Number.isInteger(v)?0:Math.max(1,+el.p.dec||0);
    touched.add(el.id);
  });
  if(res.theme!=='keep'&&igIsDark()!==(res.theme==='dark'))igRetheme(res.theme==='dark');
  else res.theme='keep';
  const added=igAiAdd(res.add);
  if(!touched.size&&!added.length&&res.theme==='keep'){showToast('A IA não achou o que mudar. Tente explicar de outro jeito.');return;}
  if(added.length)igSelIds=added;
  igRenderStage();igCommit();
  // Destaca o que mudou
  [...touched,...added].forEach(id=>{const n=igNode(id);if(n){n.classList.add('ig-enter');igCountUp(n,0);setTimeout(()=>n.classList.remove('ig-enter'),2200);}});
  const parts=[touched.size&&`${touched.size} elemento${touched.size>1?'s':''} editado${touched.size>1?'s':''}`,added.length&&`${added.length} novo${added.length>1?'s':''}`,res.theme!=='keep'&&'tema trocado'].filter(Boolean);
  showToast(`IA: ${parts.join(', ')}. Confira e use Ctrl+Z para desfazer.`);
}
async function igAiRedo(btn){
  const prompt=document.getElementById('ig-ai-edit').value.trim();
  if(prompt.length<5){showToast('Descreva o infográfico que a IA deve montar.');return;}
  if(igDoc.pages.some(p=>p.els.length)&&!confirm('Refazer do zero troca todas as páginas pelo que a IA montar. Dá para desfazer com Ctrl+Z. Continuar?'))return;
  const doc=igDoc,res=await igAiCall('ai.php?action=generate',{prompt},btn,'Montando…');
  if(!res||igDoc!==doc)return;
  await document.fonts.ready;
  const t=igFromSpec(res.spec,igDoc.w,igDoc.h);
  Object.assign(igDoc,{pages:t.pages,page:0});
  if(igDoc.name==='Infográfico sem título'){igDoc.name=t.name;document.getElementById('ig-name').value=t.name;}
  igSelIds=[];igRenderStage(true);igCommit();
  showToast(`Pronto! ${t.pages.length>1?t.pages.length+' páginas criadas. ':''}Confira os números e textos. Ctrl+Z desfaz.`);
}
document.getElementById('ig-ai-open').addEventListener('click',()=>igAiToggle());
igAiPop.addEventListener('click',e=>{
  if(e.target.closest('[data-ig-ai-close]')){igAiToggle(false);return;}
  const chip=e.target.closest('[data-ig-ai-chip]');
  if(chip){const t=document.getElementById('ig-ai-edit');t.value=chip.dataset.igAiChip;t.focus();t.setSelectionRange(t.value.length,t.value.length);return;}
  const b=e.target.closest('[data-ig-ai]');if(!b)return;
  if(b.dataset.igAi==='edit')igAiEdit(b);else igAiRedo(b);
});
igAiPop.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&e.target.id==='ig-ai-edit'){e.preventDefault();igAiEdit(igAiPop.querySelector('[data-ig-ai="edit"]'));}
});
// O palco não perde a seleção ao clicar na caixa da IA
igAiPop.addEventListener('pointerdown',e=>e.stopPropagation());
// Arrastar as linhas da lista de camadas muda a ordem (frente/trás)
const igLayersBox=document.getElementById('ig-tab-layers');
let igDragLayer=null;
igLayersBox.addEventListener('dragstart',e=>{
  const r=e.target.closest('[data-layer]');if(!r)return;
  igDragLayer=r.dataset.layer;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',igDragLayer);r.classList.add('drag');
});
igLayersBox.addEventListener('dragover',e=>{
  const r=e.target.closest('[data-layer]');if(!r||!igDragLayer)return;
  e.preventDefault();
  igLayersBox.querySelectorAll('.ig-layer.over').forEach(x=>{if(x!==r)x.classList.remove('over');});r.classList.add('over');
});
igLayersBox.addEventListener('drop',e=>{
  const r=e.target.closest('[data-layer]');if(!r||!igDragLayer)return;
  e.preventDefault();
  const f=igDoc.els.findIndex(x=>x.id===igDragLayer),t=igDoc.els.findIndex(x=>x.id===r.dataset.layer);
  igDragLayer=null;
  if(f<0||t<0||f===t){igRenderLayers();return;}
  igDoc.els.splice(t,0,igDoc.els.splice(f,1)[0]);igRenderStage();igCommit();
});
igLayersBox.addEventListener('dragend',()=>{igDragLayer=null;igLayersBox.querySelectorAll('.drag,.over').forEach(x=>x.classList.remove('drag','over'));});

// ── Palco ──
function igRenderStage(play){
  const st=document.getElementById('ig-stage');
  if(!play)st.classList.remove('ig-play');
  st.style.width=igDoc.w+'px';st.style.height=igDoc.h+'px';st.style.background=igBgCss(igDoc.bg);
  st.innerHTML=igDoc.els.map((el,i)=>`<div class="ig-el${el.p.pulse?' ig-pulse':''}${el.lock?' locked':''}${igFxClass(el)}" data-id="${el.id}" style="left:${el.x}px;top:${el.y}px;width:${el.w}px;height:${el.h}px;--d:${Math.min(i,14)*90}ms">${igInner(el)}</div>`).join('')
    +'<div class="ig-guide v" hidden></div><div class="ig-guide h" hidden></div>';
  // Textos crescem para caber o conteúdo
  st.querySelectorAll('.ig-text').forEach(t=>{const el=igById(t.parentNode.dataset.id);if(t.scrollHeight>el.h){el.h=Math.ceil(t.scrollHeight);t.parentNode.style.height=el.h+'px';}});
  igFit();
  igSetSel(igSelIds);
  igRenderPages();
  if(play)igPlay();
}
// ── Barra de páginas ──
function igRenderPages(){
  const n=igDoc.pages.length,i=igDoc.page,bar=document.querySelector('#ig-page .ig-pagebar');
  document.getElementById('ig-pg-list').innerHTML=igDoc.pages.map((_,k)=>`<button type="button" class="ig-pg${k===i?' on':''}" data-ig-pg-go="${k}" aria-label="Página ${k+1}"${k===i?' aria-current="page"':''}>${k+1}</button>`).join('');
  const dis={prev:i===0,next:i===n-1,del:n<2,left:i===0,right:i===n-1,add:n>=IG_MAX_PAGES,dup:n>=IG_MAX_PAGES};
  bar.querySelectorAll('[data-ig-pg]').forEach(b=>{b.disabled=!!dis[b.dataset.igPg];});
  const cur=bar.querySelector('.ig-pg.on');if(cur)cur.scrollIntoView({block:'nearest',inline:'nearest'});
}
function igGoPage(k){
  if(!igDoc||k<0||k>=igDoc.pages.length||k===igDoc.page)return;
  igDoc.page=k;igSelIds=[];igRenderStage(true);
}
function igPageAction(a){
  const P=igDoc.pages,i=igDoc.page;
  if(a==='prev'||a==='next'){igGoPage(i+(a==='next'?1:-1));return;}
  if((a==='add'||a==='dup')&&P.length>=IG_MAX_PAGES){showToast(`Limite de ${IG_MAX_PAGES} páginas.`);return;}
  if(a==='add')P.splice(i+1,0,{id:igUid(),bg:JSON.parse(JSON.stringify(P[i].bg)),els:[]});
  else if(a==='dup'){const c=JSON.parse(JSON.stringify(P[i]));c.id=igUid();c.els.forEach(e=>{e.id=igUid();});P.splice(i+1,0,c);}
  else if(a==='del'){if(P.length<2)return;P.splice(i,1);igDoc.page=Math.min(i,P.length-1);showToast(`Página ${i+1} excluída. Ctrl+Z desfaz.`);}
  else if(a==='left'||a==='right'){const j=i+(a==='right'?1:-1);if(j<0||j>=P.length)return;[P[i],P[j]]=[P[j],P[i]];igDoc.page=j;}
  if(a==='add'||a==='dup')igDoc.page=i+1;
  igSelIds=[];igRenderStage(a==='add'||a==='dup');igCommit();
}
document.querySelector('#ig-page .ig-pagebar').addEventListener('click',e=>{
  const go=e.target.closest('[data-ig-pg-go]');if(go){igGoPage(+go.dataset.igPgGo);return;}
  const b=e.target.closest('[data-ig-pg]');if(b&&igDoc)igPageAction(b.dataset.igPg);
});
const igNode=id=>document.querySelector(`#ig-stage .ig-el[data-id="${id}"]`);
function igRepaint(el){
  const node=igNode(el.id);if(!node)return;
  node.style.left=el.x+'px';node.style.top=el.y+'px';node.style.width=el.w+'px';node.style.height=el.h+'px';
  node.classList.toggle('ig-pulse',!!el.p.pulse);node.classList.toggle('locked',!!el.lock);
  node.innerHTML=igInner(el)+(el.id===igSel&&!el.lock?igHandles():'');
  const t=node.querySelector('.ig-text');
  if(t&&t.scrollHeight>el.h){el.h=Math.ceil(t.scrollHeight);node.style.height=el.h+'px';}
}
function igFit(){
  const c=document.getElementById('ig-center');if(!igDoc||!c.clientWidth)return;
  const fit=Math.max(.05,Math.min((c.clientWidth-56)/igDoc.w,(Math.max(c.clientHeight,320)-56)/igDoc.h,1));
  igScale=igZoom||fit;
  const st=document.getElementById('ig-stage');st.style.transform=`scale(${igScale})`;st.style.setProperty('--s',igScale);
  const z=document.getElementById('ig-zoomwrap');z.style.width=igDoc.w*igScale+'px';z.style.height=igDoc.h*igScale+'px';
  document.getElementById('ig-zoom-lbl').textContent=Math.round(igScale*100)+'%';
}
function igSetZoom(z){igZoom=z==null?null:Math.max(.1,Math.min(3,z));igFit();}
new ResizeObserver(()=>{if(igDoc&&!document.getElementById('ig-editor').hidden)igFit();}).observe(document.getElementById('ig-center'));
document.querySelector('#ig-page .ig-zoombar').addEventListener('click',e=>{
  const b=e.target.closest('[data-ig-zoom]');if(!b||!igDoc)return;
  const z=b.dataset.igZoom;igSetZoom(z==='fit'?null:igScale*(z==='in'?1.25:.8));
});
document.getElementById('ig-center').addEventListener('wheel',e=>{
  if(!igDoc||!(e.ctrlKey||e.metaKey))return;
  e.preventDefault();igSetZoom(igScale*(e.deltaY<0?1.1:1/1.1));
},{passive:false});
// Seleção (um ou vários elementos)
function igSetSel(ids){
  igSelIds=[...new Set(ids)].filter(id=>igById(id));
  igSel=igSelIds.length===1?igSelIds[0]:null;
  const one=igById(igSel);
  document.querySelectorAll('#ig-stage .ig-el').forEach(n=>{
    const on=igSelIds.includes(n.dataset.id);n.classList.toggle('sel',on);
    n.querySelectorAll('.ig-h').forEach(h=>h.remove());
    if(on&&one&&!one.lock)n.insertAdjacentHTML('beforeend',igHandles());
  });
  igPanel();igRenderLayers();igAiScope();
}
function igSelect(id){igSetSel(id?[id]:[]);}
function igToggleSel(id){igSetSel(igSelIds.includes(id)?igSelIds.filter(x=>x!==id):[...igSelIds,id]);}
const igSelEls=()=>igDoc?igDoc.els.filter(e=>igSelIds.includes(e.id)):[]; // na ordem das camadas
function igPlay(){
  const st=document.getElementById('ig-stage');
  st.classList.remove('ig-play');void st.offsetWidth;st.classList.add('ig-play');
  st.querySelectorAll('.ig-el').forEach((n,i)=>igCountUp(n,Math.min(i,14)*90));
  if(igDoc.mascot!==false)igMascotRun(st,igDoc.els,igDoc.w,igDoc.h);
  clearTimeout(igPlayT);igPlayT=setTimeout(()=>st.classList.remove('ig-play'),4000);
}
// Números dos KPIs sobem de 0 até o valor
function igCountUp(node,delay,el){
  const t=node.querySelector('[data-count]');if(!t||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  el=el||igById(node.dataset.id);if(!el)return;
  const to=+el.p.value||0,dur=1300,t0=performance.now()+delay+150;
  const step=now=>{
    if(!t.isConnected)return;
    const k=Math.max(0,Math.min(1,(now-t0)/dur)),e=1-Math.pow(1-k,3);
    t.textContent=igKpiTxt(el.p,to*e);
    if(k<1)requestAnimationFrame(step);
  };
  t.textContent=igKpiTxt(el.p,0);requestAnimationFrame(step);
  // Garante o valor final mesmo se a aba ficar em segundo plano (rAF pausado)
  setTimeout(()=>{if(t.isConnected)t.textContent=igKpiTxt(el.p,to);},delay+150+dur+200);
}

// Arrastar, redimensionar e selecionar por área (com guias que encaixam)
function igTrack(mv,up){
  const end=ev=>{
    document.removeEventListener('pointermove',mv);document.removeEventListener('pointerup',end);document.removeEventListener('pointercancel',end);
    up(ev);
  };
  document.addEventListener('pointermove',mv);document.addEventListener('pointerup',end);document.addEventListener('pointercancel',end);
}
// Fecha a edição de texto/campo em andamento: o preventDefault do pointerdown impediria o blur
function igBlurEditing(){
  const a=document.activeElement;
  if(a&&(a.isContentEditable||a.closest('#ig-props')))a.blur();
}
function igBounds(els){
  const x=Math.min(...els.map(e=>e.x)),y=Math.min(...els.map(e=>e.y));
  return{x,y,w:Math.max(...els.map(e=>e.x+e.w))-x,h:Math.max(...els.map(e=>e.y+e.h))-y};
}
// Linha mais próxima (página e outros elementos) para as bordas e o centro da caixa
function igSnap(b,skip){
  const tol=7/igScale,xs=[0,igDoc.w/2,igDoc.w],ys=[0,igDoc.h/2,igDoc.h];
  igDoc.els.forEach(el=>{if(skip.has(el.id))return;xs.push(el.x,el.x+el.w/2,el.x+el.w);ys.push(el.y,el.y+el.h/2,el.y+el.h);});
  const best=(lines,edges)=>{let r=null;lines.forEach(t=>edges.forEach(v=>{const d=t-v;if(Math.abs(d)<tol&&(!r||Math.abs(d)<Math.abs(r.d)))r={d,t};}));return r;};
  const bx=best(xs,[b.x,b.x+b.w/2,b.x+b.w]),by=best(ys,[b.y,b.y+b.h/2,b.y+b.h]);
  return{dx:bx?bx.d:0,dy:by?by.d:0,gx:bx?bx.t:null,gy:by?by.t:null};
}
function igGuides(sn){
  const gv=document.querySelector('#ig-stage .ig-guide.v'),gh=document.querySelector('#ig-stage .ig-guide.h');if(!gv)return;
  gv.hidden=!sn||sn.gx==null;gh.hidden=!sn||sn.gy==null;
  if(sn&&sn.gx!=null)gv.style.left=sn.gx+'px';
  if(sn&&sn.gy!=null)gh.style.top=sn.gy+'px';
}
function igMoveDrag(e,clickedId){
  const els=igSelEls().filter(x=>!x.lock);if(!els.length)return;
  const sx=e.clientX,sy=e.clientY,o=els.map(el=>({el,x:el.x,y:el.y})),ids=new Set(els.map(x=>x.id)),b0=igBounds(els);
  let moved=false;
  igTrack(ev=>{
    if(!moved&&Math.abs(ev.clientX-sx)+Math.abs(ev.clientY-sy)<3)return;
    moved=true;
    let dx=(ev.clientX-sx)/igScale,dy=(ev.clientY-sy)/igScale;
    const sn=ev.altKey?null:igSnap({x:b0.x+dx,y:b0.y+dy,w:b0.w,h:b0.h},ids);
    if(sn){dx+=sn.dx;dy+=sn.dy;}
    igGuides(sn);
    o.forEach(q=>{
      q.el.x=Math.round(q.x+dx);q.el.y=Math.round(q.y+dy);
      const n=igNode(q.el.id);if(n){n.style.left=q.el.x+'px';n.style.top=q.el.y+'px';}
    });
  },()=>{
    igGuides(null);
    if(moved){igCommit();igPanel();}
    else if(igSelIds.length>1)igSelect(clickedId); // clique sem arrastar num grupo: fica só esse
  });
}
function igResizeDrag(e,el,dir){
  const sx=e.clientX,sy=e.clientY,o={x:el.x,y:el.y,w:el.w,h:el.h};
  let moved=false;
  igTrack(ev=>{
    const dx=(ev.clientX-sx)/igScale,dy=(ev.clientY-sy)/igScale;
    if(!moved&&Math.abs(ev.clientX-sx)+Math.abs(ev.clientY-sy)<3)return;
    moved=true;
    let {x,y,w,h}=o;const min=20;
    if(dir.includes('e'))w=o.w+dx;
    if(dir.includes('s'))h=o.h+dy;
    if(dir.includes('w')){w=o.w-dx;x=o.x+dx;}
    if(dir.includes('n')){h=o.h-dy;y=o.y+dy;}
    // Shift numa alça de canto mantém a proporção
    if(ev.shiftKey&&dir.length===2){
      const k=Math.max(w/o.w,h/o.h);w=o.w*k;h=o.h*k;
      if(dir.includes('w'))x=o.x+o.w-w;
      if(dir.includes('n'))y=o.y+o.h-h;
    }
    if(w<min){if(dir.includes('w'))x-=min-w;w=min;}
    if(h<min){if(dir.includes('n'))y-=min-h;h=min;}
    Object.assign(el,{x:Math.round(x),y:Math.round(y),w:Math.round(w),h:Math.round(h)});
    igRepaint(el);
  },()=>{if(moved){igCommit();igPanel();}});
}
function igStagePt(e){const r=document.getElementById('ig-stage').getBoundingClientRect();return{x:(e.clientX-r.left)/igScale,y:(e.clientY-r.top)/igScale};}
// Arrastar no fundo desenha uma área: seleciona o que estiver inteiro dentro dela
function igMarquee(e,add){
  e.preventDefault();igBlurEditing();
  const st=document.getElementById('ig-stage'),a=igStagePt(e),base=add?igSelIds.slice():[];
  let box=null,moved=false,last='';
  igTrack(ev=>{
    if(!moved&&Math.abs(ev.clientX-e.clientX)+Math.abs(ev.clientY-e.clientY)<4)return;
    if(!moved){moved=true;box=document.createElement('div');box.className='ig-marquee';st.appendChild(box);}
    const b=igStagePt(ev),x=Math.min(a.x,b.x),y=Math.min(a.y,b.y),w=Math.abs(b.x-a.x),h=Math.abs(b.y-a.y);
    Object.assign(box.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'});
    const hit=igDoc.els.filter(el=>!el.lock&&el.x>=x&&el.y>=y&&el.x+el.w<=x+w&&el.y+el.h<=y+h).map(el=>el.id),key=hit.join();
    if(key!==last){last=key;igSetSel([...base,...hit]);}
  },()=>{
    if(box)box.remove();
    if(!moved&&!add)igSelect(null);
  });
}
document.getElementById('ig-stage').addEventListener('pointerdown',e=>{
  if(e.button!==0||e.target.closest('[contenteditable="true"]'))return;
  const node=e.target.closest('.ig-el'),add=e.shiftKey||e.ctrlKey||e.metaKey;
  if(!node){igMarquee(e,add);return;}
  e.preventDefault();igBlurEditing();
  const id=node.dataset.id;
  if(add){igToggleSel(id);return;}
  if(!igSelIds.includes(id))igSelect(id);
  const handle=e.target.closest('.ig-h');
  if(handle)igResizeDrag(e,igById(id),handle.dataset.dir);else igMoveDrag(e,id);
});
document.getElementById('ig-center').addEventListener('pointerdown',e=>{
  const c=e.currentTarget;
  if(!igDoc||e.button!==0||e.target.closest('#ig-stage'))return;
  if(e.target===c&&(e.offsetX>c.clientWidth||e.offsetY>c.clientHeight))return; // clique na barra de rolagem
  igMarquee(e,e.shiftKey||e.ctrlKey||e.metaKey);
});
// Dois cliques (ou Enter) num texto: edita direto no palco
document.getElementById('ig-stage').addEventListener('dblclick',e=>{
  const t=e.target.closest('.ig-text');if(t)igEditText(t.parentNode);
});
function igEditText(node){
  const t=node&&node.querySelector('.ig-text'),el=t&&igById(node.dataset.id);
  if(!el||el.lock)return;
  t.contentEditable='true';t.focus();
  const r=document.createRange();r.selectNodeContents(t);const s=getSelection();s.removeAllRanges();s.addRange(r);
  t.addEventListener('blur',()=>{
    t.contentEditable='false';
    const v=t.innerText.replace(/\n$/,'');
    if(v!==el.p.text){el.p.text=v;igCommit();}
    igRepaint(el);igPanel();
  },{once:true});
}

// ── Painel de propriedades ──
function igField(prop,label,kind,val,opts){
  const id='igf-'+prop;
  if(kind==='check')return `<label class="ig-check"><input type="checkbox" data-p="${prop}" data-k="check"${val?' checked':''}>${label}</label>`;
  const lbl=`<label class="lib-field-lbl" for="${id}">${label}</label>`;
  if(kind==='area')return lbl+`<textarea class="lib-field" id="${id}" rows="${prop==='data'?6:3}" data-p="${prop}" data-k="area">${esc(val)}</textarea>`;
  if(kind==='select')return lbl+`<select class="lib-field" id="${id}" data-p="${prop}" data-k="select">${opts.map(([v,l])=>`<option value="${v}"${String(v)===String(val)?' selected':''}>${l}</option>`).join('')}</select>`;
  if(kind==='color')return lbl+`<input type="color" id="${id}" data-p="${prop}" data-k="color" value="${esc(val)}">`;
  return lbl+`<input class="lib-field" id="${id}" type="${kind==='num'?'number':'text'}" data-p="${prop}" data-k="${kind}" value="${esc(val)}"${kind==='num'?' step="any"':''}>`;
}
const IG_ALIGN=[
  ['left','Alinhar à esquerda','<path d="M4 3v18"/><rect x="8" y="6" width="12" height="4" rx="1"/><rect x="8" y="14" width="7" height="4" rx="1"/>'],
  ['hcenter','Centralizar na horizontal','<path d="M12 3v18"/><rect x="5" y="6" width="14" height="4" rx="1"/><rect x="8" y="14" width="8" height="4" rx="1"/>'],
  ['right','Alinhar à direita','<path d="M20 3v18"/><rect x="4" y="6" width="12" height="4" rx="1"/><rect x="9" y="14" width="7" height="4" rx="1"/>'],
  ['top','Alinhar ao topo','<path d="M3 4h18"/><rect x="6" y="8" width="4" height="12" rx="1"/><rect x="14" y="8" width="4" height="7" rx="1"/>'],
  ['vmiddle','Centralizar na vertical','<path d="M3 12h18"/><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="8" width="4" height="8" rx="1"/>'],
  ['bottom','Alinhar à base','<path d="M3 20h18"/><rect x="6" y="4" width="4" height="12" rx="1"/><rect x="14" y="9" width="4" height="7" rx="1"/>'],
];
const IG_DIST=[
  ['dh','Distribuir na horizontal (3 ou mais)','<path d="M4 3v18M20 3v18"/><rect x="9" y="7" width="6" height="10" rx="1"/>'],
  ['dv','Distribuir na vertical (3 ou mais)','<path d="M3 4h18M3 20h18"/><rect x="7" y="9" width="10" height="6" rx="1"/>'],
];
function igAlignRow(multi,free){
  const btn=([k,l,d],off)=>`<button class="ig-icon-btn" type="button" data-ig-align="${k}" title="${l}" aria-label="${l}"${off?' disabled':''}>${igIco(d)}</button>`;
  return `<div class="lib-field-lbl">${multi?'Alinhar entre si':'Alinhar na página'}</div>
    <div class="ig-align">${IG_ALIGN.map(a=>btn(a,!free)).join('')}${multi?IG_DIST.map(a=>btn(a,free<3)).join(''):''}</div>`;
}
function igAlign(k){
  const sel=igSelEls(),els=sel.filter(x=>!x.lock);if(!els.length)return;
  const ref=sel.length>1?igBounds(sel):{x:0,y:0,w:igDoc.w,h:igDoc.h};
  if(k==='dh'||k==='dv'){
    // Mantém o primeiro e o último no lugar e deixa espaços iguais entre eles
    if(els.length<3)return;
    const P=k==='dh'?'x':'y',S=k==='dh'?'w':'h',s=els.slice().sort((a,b)=>(a[P]+a[S]/2)-(b[P]+b[S]/2));
    const start=s[0][P],end=s[s.length-1][P]+s[s.length-1][S],gap=(end-start-s.reduce((t,e)=>t+e[S],0))/(s.length-1);
    let cur=start;s.forEach(e=>{e[P]=Math.round(cur);cur+=e[S]+gap;});
  }else els.forEach(e=>{
    if(k==='left')e.x=ref.x;
    else if(k==='hcenter')e.x=Math.round(ref.x+(ref.w-e.w)/2);
    else if(k==='right')e.x=ref.x+ref.w-e.w;
    else if(k==='top')e.y=ref.y;
    else if(k==='vmiddle')e.y=Math.round(ref.y+(ref.h-e.h)/2);
    else e.y=ref.y+ref.h-e.h;
  });
  els.forEach(igRepaint);igCommit();igPanel();
}
function igPanel(){
  const box=document.getElementById('ig-props'),el=igById(igSel),ico=igIco;
  const lockBtn=on=>`<button class="ig-icon-btn" type="button" data-ig-act="lock" title="${on?'Destravar':'Travar posição'}" aria-label="${on?'Destravar':'Travar posição'}" aria-pressed="${on}">${igLockIco(on)}</button>`;
  const swatches=`<div class="ig-swatches" aria-label="Cores da marca">${IG_PAL.map(c=>`<button type="button" class="ig-swatch" data-swatch="${c}" style="background:${c}" aria-label="Aplicar cor ${c}"></button>`).join('')}</div>`;
  if(igSelIds.length>1){
    const sel=igSelEls(),free=sel.filter(x=>!x.lock).length;
    box.innerHTML=`<div class="ig-p-head"><strong>${sel.length} elementos</strong><div class="ig-p-tools">
        ${lockBtn(sel.every(x=>x.lock))}
        <button class="ig-icon-btn" type="button" data-ig-act="dup" title="Duplicar (Ctrl+D)" aria-label="Duplicar">${ico('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>')}</button>
        <button class="ig-icon-btn" type="button" data-ig-act="del" title="Excluir (Del)" aria-label="Excluir">${ico('<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>')}</button>
      </div></div>
      ${igAlignRow(true,free)}
      <div class="lib-field-lbl">Cor</div>${swatches}
      <p class="ig-hint">Arraste qualquer um deles para mover o grupo. <kbd>Shift</kbd>+clique tira ou põe um elemento na seleção.${free<sel.length?' Os travados ficam parados.':''}</p>`;
    return;
  }
  if(!el){
    const bg=igDoc.bg;
    box.innerHTML=`<div class="ig-p-head"><strong>Página</strong></div>
      <label class="lib-field-lbl" for="ig-size">Tamanho</label>
      <select class="lib-field" id="ig-size">${IG_SIZES.map(s=>`<option value="${s.id}"${s.w===igDoc.w&&s.h===igDoc.h?' selected':''}>${s.name} · ${s.w}×${s.h}</option>`).join('')}${IG_SIZES.some(s=>s.w===igDoc.w&&s.h===igDoc.h)?'':`<option selected>${igDoc.w}×${igDoc.h}</option>`}</select>
      <label class="lib-field-lbl" for="ig-bg1">Cor de fundo</label><input type="color" id="ig-bg1" data-bg="c1" value="${esc(bg.c1)}">
      <div class="ig-swatches">${['#FFFFFF','#F5F3FF','#EEF2FF','#ECFEFF','#FEF3C7','#0E1952','#1E1B4B','#111827'].map(c=>`<button type="button" class="ig-swatch" data-swatch="${c}" style="background:${c}" aria-label="Fundo ${c}"></button>`).join('')}</div>
      <label class="ig-check"><input type="checkbox" data-bg="grad"${bg.grad?' checked':''}>Fundo em degradê</label>
      ${bg.grad?`<label class="lib-field-lbl" for="ig-bg2">Segunda cor</label><input type="color" id="ig-bg2" data-bg="c2" value="${esc(bg.c2)}">`:''}
      <p class="ig-hint">Selecione um elemento no palco para editar. ${igDoc.els.length} elemento${igDoc.els.length===1?'':'s'} nesta página.</p>`;
    return;
  }
  box.innerHTML=`<div class="ig-p-head"><strong>${IG_TYPES[el.type]}</strong><div class="ig-p-tools">
      <button class="ig-icon-btn" type="button" data-ig-act="front" title="Trazer para frente" aria-label="Trazer para frente">${ico('<path d="M12 19V5M5 12l7-7 7 7"/>')}</button>
      <button class="ig-icon-btn" type="button" data-ig-act="back" title="Enviar para trás" aria-label="Enviar para trás">${ico('<path d="M12 5v14M19 12l-7 7-7-7"/>')}</button>
      ${lockBtn(!!el.lock)}
      <button class="ig-icon-btn" type="button" data-ig-act="dup" title="Duplicar (Ctrl+D)" aria-label="Duplicar">${ico('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>')}</button>
      <button class="ig-icon-btn" type="button" data-ig-act="del" title="Excluir (Del)" aria-label="Excluir">${ico('<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>')}</button>
    </div></div>
    ${el.lock?'<p class="ig-hint" style="margin-top:4px">Travado: destrave para mover, redimensionar ou excluir.</p>':''}
    ${IG_FIELDS[el.type].map(([p,l,k,o])=>igField(p,l,k,el.p[p],o)).join('')}
    <div class="ig-p-grid">${[['x','X'],['y','Y'],['w','Largura'],['h','Altura']].map(([g,l])=>`<div><label class="lib-field-lbl" for="igg-${g}">${l}</label><input class="lib-field" id="igg-${g}" type="number" data-g="${g}" value="${el[g]}"${el.lock?' disabled':''}></div>`).join('')}</div>
    ${igAlignRow(false,el.lock?0:1)}
    ${swatches}`;
}
function igApplyField(t){
  const el=igById(igSel);
  if(t.dataset.bg){
    if(t.dataset.bg==='grad'){igDoc.bg.grad=t.checked;igPanel();}else igDoc.bg[t.dataset.bg]=t.value;
    document.getElementById('ig-stage').style.background=igBgCss(igDoc.bg);return true;
  }
  if(!el)return false;
  if(t.dataset.g){const v=Math.round(+t.value);if(!Number.isFinite(v))return false;el[t.dataset.g]=t.dataset.g==='w'||t.dataset.g==='h'?Math.max(20,v):v;igRepaint(el);return true;}
  const k=t.dataset.k,p=t.dataset.p;if(!p)return false;
  if(k==='check')el.p[p]=t.checked;
  else if(k==='num'){if(t.value===''||!Number.isFinite(+t.value))return false;el.p[p]=+t.value;}
  else if(k==='select')el.p[p]=typeof el.p[p]==='number'?+t.value:t.value;
  else el.p[p]=t.value;
  igRepaint(el);return true;
}
const igProps=document.getElementById('ig-props');
igProps.addEventListener('input',e=>{if(e.target.dataset.k!=='check'&&e.target.dataset.bg!=='grad')igApplyField(e.target);});
igProps.addEventListener('change',e=>{
  if(e.target.id==='ig-size'){const s=IG_SIZES.find(z=>z.id===e.target.value);if(s){igDoc.w=s.w;igDoc.h=s.h;igRenderStage();igCommit();}return;}
  if(igApplyField(e.target))igCommit();
});
igProps.addEventListener('click',e=>{
  const sw=e.target.closest('[data-swatch]');
  if(sw){
    const sel=igSelEls(),c=sw.dataset.swatch;
    if(!sel.length){igDoc.bg.c1=c;igRenderStage();}
    else{
      let n=0;
      sel.forEach(el=>{const key={text:'color',card:'fill',button:'fill'}[el.type]||(el.type==='donut'?null:'color');if(key){el.p[key]=c;igRepaint(el);n++;}});
      if(!n)return;igPanel();
    }
    igCommit();return;
  }
  const al=e.target.closest('[data-ig-align]');if(al){igAlign(al.dataset.igAlign);return;}
  const a=e.target.closest('[data-ig-act]');if(a)igAction(a.dataset.igAct);
});
const igCloneEl=(el,dx,dy)=>{const c={...JSON.parse(JSON.stringify(el)),id:igUid(),x:el.x+dx,y:el.y+dy};delete c.lock;return c;};
function igAction(act){
  const sel=igSelEls();if(!sel.length)return;
  if(act==='lock'){igToggleLock(sel);return;}
  const free=sel.filter(x=>!x.lock);
  if(act==='del'){
    if(!free.length){showToast(sel.length>1?'Os elementos estão travados. Destrave para excluir.':'Elemento travado. Destrave para excluir.');return;}
    igDoc.els=igDoc.els.filter(x=>!free.includes(x));igSelIds=sel.filter(x=>x.lock).map(x=>x.id);
  }else if(act==='dup'){
    const copies=sel.map(el=>igCloneEl(el,30,30));
    igDoc.els.splice(igDoc.els.indexOf(sel[sel.length-1])+1,0,...copies);igSelIds=copies.map(c=>c.id);
  }
  else if(act==='front')igDoc.els=[...igDoc.els.filter(x=>!sel.includes(x)),...sel];
  else if(act==='back')igDoc.els=[...sel,...igDoc.els.filter(x=>!sel.includes(x))];
  igRenderStage();igCommit();
}
// Área de transferência interna: funciona também entre designs diferentes
function igCopy(){
  const sel=igSelEls();if(!sel.length)return false;
  igClipboard=JSON.parse(JSON.stringify(sel));igPasteN=0;return true;
}
function igPaste(){
  if(!igClipboard||!igClipboard.length)return;
  const off=30*++igPasteN;
  const copies=igClipboard.map(el=>{const c=igCloneEl(el,off,off);c.x=Math.max(0,Math.min(c.x,igDoc.w-c.w));c.y=Math.max(0,Math.min(c.y,igDoc.h-c.h));return c;});
  igDoc.els.push(...copies);igSelIds=copies.map(c=>c.id);igRenderStage();igCommit();
}

// ── Atalhos de teclado (captura: roda antes do Esc que fecha a página) ──
document.getElementById('ig-page').addEventListener('keydown',e=>{
  if(e.key==='Escape')igFlushSave();
  if(!igDoc||document.getElementById('ig-editor').hidden)return;
  const t=e.target,typing=t.matches('input,textarea,select')||t.isContentEditable;
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='i'&&!t.isContentEditable){e.preventDefault();igAiToggle();return;}
  if(e.key==='F5'){e.preventDefault();if(t.isContentEditable)t.blur();igFlushSave();igShowOpen(igDoc,e.shiftKey?igDoc.page:0);return;}
  if((e.key==='PageDown'||e.key==='PageUp')&&!typing){e.preventDefault();igGoPage(igDoc.page+(e.key==='PageDown'?1:-1));return;}
  if(e.key==='Escape'&&!igAiPop.hidden&&(t.closest('#ig-ai-pop')||!igSelIds.length)){
    e.stopPropagation();igAiToggle(false);document.getElementById('ig-ai-open').focus();return;
  }
  if(e.key==='Escape'&&(t.isContentEditable||igSelIds.length)){
    e.stopPropagation();
    if(t.isContentEditable)t.blur();else igSelect(null);
    return;
  }
  if(typing)return;
  const mod=e.ctrlKey||e.metaKey,key=e.key.toLowerCase();
  if(mod&&key==='z'){e.preventDefault();igUndo(e.shiftKey?1:-1);return;}
  if(mod&&key==='y'){e.preventDefault();igUndo(1);return;}
  if(mod&&(key==='='||key==='+')){e.preventDefault();igSetZoom(igScale*1.25);return;}
  if(mod&&key==='-'){e.preventDefault();igSetZoom(igScale*.8);return;}
  if(mod&&key==='0'){e.preventDefault();igSetZoom(null);return;}
  if(mod&&key==='a'){e.preventDefault();igSetSel(igDoc.els.map(x=>x.id));return;}
  if(mod&&key==='v'){e.preventDefault();igPaste();return;}
  const sel=igSelEls();if(!sel.length)return;
  if(mod&&key==='c'){e.preventDefault();if(igCopy())showToast(sel.length>1?sel.length+' elementos copiados.':'Elemento copiado.');return;}
  if(mod&&key==='x'){e.preventDefault();if(igCopy())igAction('del');return;}
  if(mod&&key==='d'){e.preventDefault();igAction('dup');return;}
  if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();igAction('del');return;}
  if(e.key==='Enter'&&igSel&&sel[0].type==='text'){e.preventDefault();igEditText(igNode(igSel));return;}
  const mv={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
  if(mv){
    e.preventDefault();
    const n=e.shiftKey?10:1,free=sel.filter(x=>!x.lock);if(!free.length)return;
    free.forEach(el=>{el.x+=mv[0]*n;el.y+=mv[1]*n;igRepaint(el);});igCommit();igPanel();
  }
},true);

// ── Histórico (desfazer/refazer) e salvamento automático ──
function igCommit(){
  igHist=igHist.slice(0,igHistI+1);igHist.push(JSON.stringify(igDoc));
  if(igHist.length>80)igHist.shift();
  igHistI=igHist.length-1;igUpdUndo();igQueueSave();igRenderLayers();
}
function igUndo(dir){
  const j=igHistI+dir;if(j<0||j>=igHist.length)return;
  igHistI=j;igDoc=igWrap(JSON.parse(igHist[j]));
  document.getElementById('ig-name').value=igDoc.name;
  igRenderStage();igUpdUndo();igUpdMascotBtn();igQueueSave();
}
function igUpdUndo(){
  document.getElementById('ig-undo').disabled=igHistI<=0;
  document.getElementById('ig-redo').disabled=igHistI>=igHist.length-1;
}
function igQueueSave(){
  document.getElementById('ig-status').textContent='Salvando…';
  clearTimeout(igSaveT);igSaveT=setTimeout(igSaveNow,700);
}
function igFlushSave(){if(igSaveT){clearTimeout(igSaveT);igSaveNow();}}
function igSaveNow(){
  igSaveT=null;if(!igDoc)return;
  igDoc.updated=Date.now();
  const list=igLoadAll(igDocKey).filter(d=>d.id!==igDoc.id);
  list.push({...igDoc,thumb:igThumb(igDoc)});
  const ok=igStoreAll(list,igDocKey);
  document.getElementById('ig-status').textContent=ok?'Salvo':'Não foi possível salvar (armazenamento cheio)';
}
document.getElementById('ig-name').addEventListener('input',e=>{if(igDoc){igDoc.name=e.target.value.trim()||'Infográfico sem título';igQueueSave();}});
document.getElementById('ig-name').addEventListener('change',()=>{if(igDoc)igCommit();});
document.getElementById('ig-undo').addEventListener('click',()=>igUndo(-1));
document.getElementById('ig-redo').addEventListener('click',()=>igUndo(1));
document.getElementById('ig-play-btn').addEventListener('click',()=>{igSelect(null);igPlay();});
function igUpdMascotBtn(){document.getElementById('ig-mascot-btn').setAttribute('aria-pressed',String(!igDoc||igDoc.mascot!==false));}
document.getElementById('ig-mascot-btn').addEventListener('click',()=>{
  if(!igDoc)return;
  igDoc.mascot=igDoc.mascot===false;
  igUpdMascotBtn();igCommit();
  showToast(igDoc.mascot===false?'Mascote desligado neste infográfico.':'Mascote ligado: veja a animação.');
  if(igDoc.mascot!==false)igPlay();
});
document.getElementById('ig-show-btn').addEventListener('click',()=>{if(igDoc){igFlushSave();igShowOpen(igDoc,igDoc.page);}});

// ── Velocidade do mascote: barra global, disponível em todos os módulos ──
const MASCOT_SPEED_KEY='acredite.mascotSpeed';
function mascotSpeed(){try{const v=parseFloat(localStorage.getItem(MASCOT_SPEED_KEY));return v>=.5&&v<=2?v:1;}catch(e){return 1;}}
function speedBarShow(v){
  document.getElementById('speed-range').value=v;
  document.getElementById('speed-out').textContent=`${v.toLocaleString('pt-BR',{maximumFractionDigits:2})}×`;
}
speedBarShow(mascotSpeed());
// A barra só aparece nas apresentações (slides e infográfico em tela cheia)
function speedBarOn(on){document.getElementById('speed-bar').hidden=!on;}
document.getElementById('speed-range').addEventListener('input',e=>{
  const v=parseFloat(e.target.value);
  speedBarShow(v);
  try{localStorage.setItem(MASCOT_SPEED_KEY,String(v));}catch(err){}
});
document.getElementById('speed-bar-toggle').addEventListener('click',e=>{
  const collapsed=document.getElementById('speed-bar').classList.toggle('collapsed');
  e.currentTarget.setAttribute('aria-expanded',String(!collapsed));
});

// ── Mascote: uma cápsula bicolor em pixel art (8×16), de pé. Branca em cima, roxa embaixo. ──
// D contorno · W branco · E olhos · M boca · P roxo · L brilho · Q roxo escuro · . transparente
const IG_PILL=[
  '..DDDD..',
  '.DWWWWD.',
  'DWWWWWWD',
  'DWEWWEWD',
  'DWWWWWWD',
  'DWWMMWWD',
  'DWWWWWWD',
  'DWWWWWWD',
  'DPLPPPPD',
  'DPPPPPPD',
  'DPPPPPPD',
  'DPPPPPPD',
  'DPPPPPPD',
  'DQQQQQQD',
  '.DQQQQD.',
  '..DDDD..',
];
const IG_PILL_COLORS={D:'#0E1952',W:'#FFFFFF',E:'#0E1952',M:'#0E1952',P:'#7C3AED',L:'#C4B5FD',Q:'#5B21B6'};
const IG_M={w:48,h:96};
let igMascotSeq=0;
const igSleep=ms=>new Promise(r=>setTimeout(r,ms));
const igPillSvg=()=>capsuleSvg(false);
// Um bloco dentro de outro bloco maior vai junto com ele (ex.: KPI dentro de um card)
const igInside=(a,b)=>a.x>=b.x&&a.y>=b.y&&a.x+a.w<=b.x+b.w&&a.y+a.h<=b.y+b.h;
const IG_CARRY=['card','kpi','button','progress','bar','line','donut'];
const IG_CHARTS=['bar','line','donut'];
// Itens são {node, box:{x,y,w,h,type}}, com a caixa em coordenadas do lugar onde o mascote anda.
// Blocos que o mascote carrega: os que não estão dentro de outro bloco, na ordem de leitura
function mascotRoots(items){
  const blocks=items.filter(it=>IG_CARRY.includes(it.box.type));
  return blocks
    .filter(it=>!blocks.some(o=>o!==it&&o.box.w*o.box.h>it.box.w*it.box.h&&igInside(it.box,o.box)))
    .sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x)
    .slice(0,8);
}
// Onde o mascote fica ao soltar o bloco: à esquerda dele, ou em cima se não houver espaço
function mascotDropSpot(r){
  const left=r.x-IG_M.w-6;
  if(left>=0)return{x:left,y:r.y+r.h/2-IG_M.h/2};
  return{x:r.x+r.w/2-IG_M.w/2,y:Math.max(0,r.y-IG_M.h+6)};
}
// Coreografia: o mascote entra, leva cada bloco até o lugar dele e pula sobre o maior gráfico do grupo.
// host = elemento posicionado onde o mascote anda; w/h = tamanho do host.
// exit = true: o mascote sai no fim (página de modelos). Senão fica parado no último lugar.
async function mascotRun({host,items,w,h,exit=false,pace=1,style='carry'}){
  const run=++igMascotSeq;
  // Velocidade da barra global: quanto mais rápida, menor o tempo de cada passo.
  // pace < 1 acelera quando há muitos blocos (ex.: slide com 8 cartões).
  const speed=pace/mascotSpeed();
  const wait=ms=>igSleep(ms*speed);
  host.querySelectorAll(':scope > .ig-mascot').forEach(n=>n.remove());
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const roots=mascotRoots(items);
  if(!roots.length)return;
  const groups=roots.map(root=>items.filter(it=>it===root||igInside(it.box,root.box)));
  // Blocos carregados começam invisíveis; a animação deles é comandada pelo mascote
  groups.flat().forEach(it=>it.node&&it.node.classList.add('mascot-carried'));
  const m=document.createElement('div');
  m.className='ig-mascot';
  m.innerHTML=`<div class="ig-mascot-body">${igPillSvg()}</div>`;
  host.appendChild(m);
  const body=m.firstElementChild;
  const alive=()=>run===igMascotSeq&&m.isConnected;
  // Interrompida (outra animação começou, slide trocou, tela fechou): o que faltava aparece na hora
  const reveal=()=>{groups.flat().forEach(it=>{if(it.node){it.node.classList.remove('mascot-carried');it.node.style.opacity='';}});if(m.isConnected&&run!==igMascotSeq)m.remove();};
  const at=p=>`translate(${p.x}px,${p.y}px)`;
  // Outros jeitos de apresentar (Personalizar → Apresentação → Como a Cápsula apresenta)
  if(style==='mix')style=capPick(['carry','point','draw','drop','spotlight']);
  if(style!=='carry'&&MASCOT_STYLES[style]){
    const done=await MASCOT_STYLES[style]({host,w,h,roots,groups,m,body,alive,wait,at,speed});
    if(!done||!alive())return reveal();
    if(exit){
      await capsulePlay(body,capPick(['wave','celebrate','spin']));
      if(!alive())return reveal();
      m.classList.add('leaving');
      await wait(600);
      m.remove();
    }else body.classList.add('idle');
    return;
  }
  const TRIP=900;
  let cur={x:-IG_M.w-20,y:h*.72};
  m.style.transform=at(cur);
  for(let k=0;k<roots.length;k++){
    if(!alive())return reveal();
    const group=groups[k],pe=mascotDropSpot(roots[k].box);
    // O bloco sai com a mesma distância que o mascote percorre: fica preso à frente dele até o destino
    const v={x:cur.x-pe.x,y:cur.y-pe.y};
    const anims=group.filter(it=>it.node).map(it=>it.node.animate(
      [{opacity:0,transform:`translate(${v.x}px,${v.y}px)`},{opacity:1,transform:`translate(${v.x}px,${v.y}px)`,offset:.15},{opacity:1,transform:'translate(0px,0px)'}],
      {duration:TRIP*speed,easing:'cubic-bezier(.4,0,.2,1)',fill:'both'}));
    body.classList.add('walk');
    const walk=m.animate([{transform:at(cur)},{transform:at(pe)}],{duration:TRIP*speed,easing:'cubic-bezier(.4,0,.2,1)',fill:'forwards'});
    await wait(TRIP); // o tempo da animação, e não o evento "finished", para não travar em aba oculta
    if(!alive())return reveal();
    walk.cancel();m.style.transform=at(pe);
    anims.forEach(a=>a.cancel());
    group.forEach(it=>it.node&&(it.node.style.opacity='1'));
    body.classList.remove('walk');body.classList.add('drop');
    await wait(320);
    if(!alive())return reveal();
    body.classList.remove('drop');
    cur=pe;
    // Pula sobre o maior gráfico do grupo (ou o maior bloco se não houver gráfico) e ele balança
    const charts=group.filter(it=>IG_CHARTS.includes(it.box.type));
    const list=charts.length?charts:group;
    const big=list.reduce((a,b)=>b.box.w*b.box.h>a.box.w*a.box.h?b:a);
    const tgt={x:big.box.x+big.box.w/2-IG_M.w/2,y:big.box.y-IG_M.h+8};
    const mid={x:(cur.x+tgt.x)/2,y:Math.min(cur.y,tgt.y)-60};
    const hop=m.animate([{transform:at(cur)},{transform:at(mid),offset:.5},{transform:at(tgt)}],{duration:620*speed,easing:'ease-in-out',fill:'forwards'});
    body.classList.add('walk');
    await wait(620);
    if(!alive())return reveal();
    hop.cancel();m.style.transform=at(tgt);
    body.classList.remove('walk');body.classList.add('drop');
    cur=tgt;
    if(big.node)big.node.classList.add('mascot-poke');
    await wait(320);
    if(!alive())return reveal();
    body.classList.remove('drop');
    await wait(600);
    if(!alive())return reveal();
    await wait(150);
  }
  if(!alive())return reveal();
  if(exit){
    // Despedida: acena, comemora ou gira antes de sair
    await capsulePlay(body,capPick(['wave','celebrate','spin']));
    if(!alive())return reveal();
    m.classList.add('leaving');
    await wait(600);
    m.remove();
  }else body.classList.add('idle');
}
// Infográfico: os blocos são os .ig-el do palco, na mesma ordem dos elementos da página
function igMascotRun(stage,els,w,h){
  const nodes=[...stage.querySelectorAll('.ig-el')];
  return mascotRun({host:stage,w,h,items:els.map((e,i)=>({node:nodes[i],box:e}))});
}
// Apresentação: em qualquer slide, o mascote leva os blocos até o lugar deles e pula sobre o gráfico.
// Cada tipo de bloco dos slides vira um tipo que a coreografia conhece (gráficos recebem o pulo).
// Listas (barras, legenda, observações) vão como um bloco só, para o slide não demorar.
const PRES_MASCOT_BLOCKS=[
  ['.pres-cover-title','card'],['.pres-kpi','kpi'],['.pres-panel','card'],
  ['.pres-hbars','bar'],['.pres-donut','donut'],['.pres-donut-legend','card'],
  ['.pres-chart','bar'],['.xt-wrap','bar'],['.pres-obs','card'],
  ['.cmp-head','card'],['.cmp-list','card'],['.goal','card'],
];
function presMascotRun(){
  const slide=document.getElementById('pres-slide');
  const hr=slide.getBoundingClientRect();
  const items=[];
  PRES_MASCOT_BLOCKS.forEach(([sel,type])=>slide.querySelectorAll(`#pres-content ${sel}`).forEach(node=>{
    const r=node.getBoundingClientRect();
    if(r.width&&r.height)items.push({node,box:{type,x:r.left-hr.left,y:r.top-hr.top,w:r.width,h:r.height}});
  }));
  // Muitos blocos: passo mais rápido (5 blocos no ritmo normal ≈ 15 s; 8 a 0,55 ≈ 13 s)
  const n=Math.min(items.length,8);
  const style=(presLook&&presLook.mascotStyle)||'carry';
  return mascotRun({host:slide,w:slide.clientWidth,h:slide.clientHeight,exit:true,items,style,pace:n>5?.55:n>3?.75:1});
}
// Para o mascote de um slide antes de trocar de slide ou fechar a apresentação
function presMascotStop(){
  igMascotSeq++;
  document.querySelectorAll('#pres-slide > .ig-mascot').forEach(n=>n.remove());
}

// ── Apresentar: tela cheia, uma página por vez, com as animações ──
const igShowEl=document.getElementById('ig-show');
let igShowDoc=null,igShowI=0,igShowFrom=null,igShowUiT=null,igShowFsToggle=false;
function igShowOpen(doc,start){
  igShowDoc=igWrap(JSON.parse(JSON.stringify(doc))); // cópia: editar depois não muda a apresentação aberta
  igShowI=Math.max(0,Math.min(igShowDoc.pages.length-1,start||0));
  igShowFrom=document.activeElement;
  igShowEl.hidden=false;igShowEl.focus();
  speedBarOn(true);
  igShowUi();
  try{const r=igShowEl.requestFullscreen&&igShowEl.requestFullscreen();if(r&&r.catch)r.catch(()=>{});}catch(e){}
  igShowRender();
}
function igShowClose(){
  if(igShowEl.hidden)return;
  igShowEl.hidden=true;document.getElementById('ig-show-stage').innerHTML='';igShowDoc=null;
  speedBarOn(false);
  if(document.fullscreenElement){igShowFsToggle=true;document.exitFullscreen().catch(()=>{});}
  if(igShowFrom&&igShowFrom.isConnected)igShowFrom.focus();
}
function igShowFit(){
  if(!igShowDoc)return;
  const s=Math.min(innerWidth/igShowDoc.w,innerHeight/igShowDoc.h)*.94;
  const st=document.getElementById('ig-show-stage');st.style.transform=`scale(${s})`;st.style.setProperty('--s',s);
  const wr=document.getElementById('ig-show-wrap');wr.style.width=igShowDoc.w*s+'px';wr.style.height=igShowDoc.h*s+'px';
}
function igShowRender(){
  const d=igShowDoc,p=d.pages[igShowI],st=document.getElementById('ig-show-stage'),n=d.pages.length;
  st.classList.remove('ig-play');
  st.style.width=d.w+'px';st.style.height=d.h+'px';st.style.background=igBgCss(p.bg);
  st.innerHTML=p.els.map((el,i)=>`<div class="ig-el${el.p.pulse?' ig-pulse':''}${igFxClass(el)}" style="left:${el.x}px;top:${el.y}px;width:${el.w}px;height:${el.h}px;--d:${Math.min(i,14)*90}ms">${igInner(el)}</div>`).join('');
  igShowFit();
  void st.offsetWidth;st.classList.add('ig-play');
  st.querySelectorAll('.ig-el').forEach((node,i)=>igCountUp(node,Math.min(i,14)*90,p.els[i]));
  if(d.mascot!==false)igMascotRun(st,p.els,d.w,d.h);
  document.getElementById('ig-show-count').textContent=`${igShowI+1} / ${n}`;
  document.getElementById('ig-show-progress').style.width=(igShowI+1)/n*100+'%';
  igShowEl.querySelector('[data-show="prev"]').disabled=igShowI===0;
  igShowEl.querySelector('[data-show="next"]').disabled=igShowI===n-1;
}
function igShowGo(k){
  if(!igShowDoc||k<0||k>=igShowDoc.pages.length||k===igShowI)return;
  igShowI=k;igShowRender();
}
// Controles aparecem ao mexer o mouse e somem depois de um tempo parado
function igShowUi(){
  igShowEl.classList.add('ui');igShowEl.classList.remove('no-cursor');
  clearTimeout(igShowUiT);igShowUiT=setTimeout(()=>{igShowEl.classList.remove('ui');igShowEl.classList.add('no-cursor');},2500);
}
function igShowFull(){
  igShowFsToggle=true;
  if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
  else if(igShowEl.requestFullscreen)igShowEl.requestFullscreen().catch(()=>{});
}
igShowEl.addEventListener('pointermove',igShowUi);
igShowEl.addEventListener('click',e=>{
  const b=e.target.closest('[data-show]');
  if(b){
    const a=b.dataset.show;
    if(a==='prev')igShowGo(igShowI-1);else if(a==='next')igShowGo(igShowI+1);
    else if(a==='replay')igShowRender();else if(a==='full')igShowFull();else igShowClose();
    return;
  }
  // Clique na tela: lado esquerdo volta, o resto avança
  if(e.clientX<innerWidth*.3)igShowGo(igShowI-1);else igShowGo(igShowI+1);
});
igShowEl.addEventListener('keydown',e=>{
  e.stopPropagation();
  const k=e.key;
  if(['ArrowRight','ArrowDown','PageDown',' ','Enter'].includes(k)){if(k===' '||k==='Enter'){if(e.target.closest('button'))return;}e.preventDefault();igShowGo(igShowI+1);}
  else if(['ArrowLeft','ArrowUp','PageUp','Backspace'].includes(k)){e.preventDefault();igShowGo(igShowI-1);}
  else if(k==='Home'){e.preventDefault();igShowGo(0);}
  else if(k==='End'){e.preventDefault();igShowGo(igShowDoc.pages.length-1);}
  else if(k==='r'||k==='R'){igShowRender();}
  else if(k==='f'||k==='F'){igShowFull();}
  else if(k==='Escape'){e.preventDefault();igShowClose();}
  igShowUi();
});
// Esc em tela cheia só sai da tela cheia (o navegador não manda a tecla): então fecha junto
document.addEventListener('fullscreenchange',()=>{
  if(!document.fullscreenElement&&!igShowEl.hidden&&!igShowFsToggle)igShowClose();
  igShowFsToggle=false;igShowFit();
});
addEventListener('resize',()=>{if(!igShowEl.hidden)igShowFit();});

// ── Exportação ──
async function igSaveBlob(blob,filename,okMsg){
  if(_downloads){
    try{await _downloads.save({filename,data:blob});showToast(okMsg);}
    catch(e){showToast('Exportação cancelada ou indisponível.');}
    return;
  }
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
  showToast(okMsg);
}
async function igExport(kind){
  if(!igDoc)return;
  await document.fonts.ready;
  const base=(igDoc.name||'infografico').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^\w\- ]+/g,'').trim().replace(/\s+/g,'-').toLowerCase()||'infografico';
  const n=igDoc.pages.length;
  if(kind==='pdf'){
    // PDF: todas as páginas, uma por folha
    await loadLib('jspdf');
    const {jsPDF}=window.jspdf;
    const pageW=igDoc.w>=igDoc.h?297:210,pageH=Math.round(igDoc.h/igDoc.w*pageW);
    const pdf=new jsPDF({orientation:pageH>pageW?'portrait':'landscape',unit:'mm',format:[pageW,pageH]});
    igDoc.pages.forEach((_,i)=>{
      if(i)pdf.addPage([pageW,pageH],pageH>pageW?'portrait':'landscape');
      pdf.addImage(igRender(igPageDoc(igDoc,i),1).toDataURL('image/png'),'PNG',0,0,pageW,pageH);
    });
    await igSaveBlob(pdf.output('blob'),base+'.pdf',n>1?`PDF com ${n} páginas exportado!`:'PDF exportado com sucesso!');
  }else{
    // PNG: a página aberta
    const blob=await new Promise(r=>igRender(igDoc,1).toBlob(r,'image/png'));
    await igSaveBlob(blob,base+(n>1?`-pagina-${igDoc.page+1}`:'')+'.png',n>1?`Página ${igDoc.page+1} exportada em PNG!`:'PNG exportado com sucesso!');
  }
}
document.getElementById('ig-png-btn').addEventListener('click',()=>igExport('png'));
document.getElementById('ig-pdf-btn').addEventListener('click',()=>igExport('pdf'));

// ── CRM de planilhas (versão básica: lista, criar do arquivo aberto, tabela e anotações) ──
const CRM_KIND_LABEL={nota:'Nota',ligacao:'Ligação',email:'E-mail',reuniao:'Reunião',tarefa:'Tarefa',status:'Etapa'};
let crmSheet=null,crmRows=[],crmMembers=[],crmToday='',crmRowId=null;
const crmBody=()=>document.getElementById('crm-body');
const crmFmt=d=>d?new Date(d.replace(' ','T')+'Z').toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}):'';
async function openCrmPage(){
  openPage('crm-page');
  await loadTeams();
  crmHome();
}
async function crmHome(){
  crmSheet=null;crmCloseDrawer();
  document.getElementById('crm-title').textContent='CRM de planilhas';
  document.getElementById('crm-head-actions').innerHTML='';
  const body=crmBody();
  const teams=myTeams.filter(t=>t.role!=='viewer');
  const canCreate=allRows.length&&cols.length;
  const teamOpts=`<option value="">Só eu</option>${teams.map(t=>`<option value="${t.id}">${esc(t.name)}</option>`).join('')}`;
  body.innerHTML=`<div class="set-card" id="crm-remind"><div class="set-card-title">Lembretes</div><div class="cm-empty">Carregando…</div></div>
  <div class="set-card">
    <div class="set-card-title">Nova planilha do CRM</div>
    <form class="crm-form" id="crm-blank-form">
      <label><span class="lib-field-lbl">Nome</span><input class="lib-field" id="crm-blank-name" maxlength="120" required placeholder="Ex.: Captação 2026"></label>
      <label><span class="lib-field-lbl">Colunas (separe por vírgula)</span><input class="lib-field" id="crm-blank-cols" maxlength="600" value="Nome, Contato, Observações"></label>
      <label><span class="lib-field-lbl">Compartilhar</span><select class="lib-field" id="crm-blank-team">${teamOpts}</select></label>
      <button class="lib-primary">Criar em branco</button>
    </form>
    <div class="crm-import">
      <button class="sys-btn" type="button" id="crm-ramper-btn">Importar exportação do Ramper</button>
      <span>.xlsx, .xls ou .csv. A coluna de etapa vira o funil do CRM; o resto vira colunas.</span>
      <input type="file" id="crm-ramper-file" accept=".xlsx,.xls,.csv" hidden>
    </div>
    ${canCreate?`<form class="crm-form" id="crm-new-form">
      <label><span class="lib-field-lbl">Nome</span><input class="lib-field" id="crm-new-name" maxlength="120" required value="${esc((document.getElementById('file-lbl')?.textContent||'Planilha').replace(/\.[^.]+$/,''))}"></label>
      <label><span class="lib-field-lbl">Coluna principal</span><select class="lib-field" id="crm-new-title">${cols.map((c,i)=>`<option value="${i}">${esc(c.name)}</option>`).join('')}</select></label>
      <label><span class="lib-field-lbl">Compartilhar</span><select class="lib-field" id="crm-new-team"><option value="">Só eu</option>${teams.map(t=>`<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label>
      <button class="lib-primary">Criar com ${allRows.length.toLocaleString('pt-BR')} linhas</button>
    </form>`:'<div class="cm-empty">Abra uma planilha no painel para importar as linhas dela para o CRM.</div>'}
  </div><div class="cm-empty" id="crm-list">Carregando…</div>`;
  const form=document.getElementById('crm-new-form');
  if(form)form.addEventListener('submit',crmCreate);
  document.getElementById('crm-blank-form').addEventListener('submit',crmCreateBlank);
  document.getElementById('crm-ramper-btn').addEventListener('click',()=>document.getElementById('crm-ramper-file').click());
  document.getElementById('crm-ramper-file').addEventListener('change',e=>{
    const file=e.target.files[0];e.target.value='';
    if(file)crmImportRamper(file);
  });
  crmLoadReminders();
  try{
    const r=await api('crm.php?action=list');
    const list=document.getElementById('crm-list');
    if(!list)return;
    if(!r.sheets.length){list.textContent='Nenhuma planilha no CRM ainda.';return;}
    list.className='crm-grid';
    list.innerHTML=r.sheets.map(s=>`<button class="crm-card" data-crm-open="${s.id}">
      <strong>${esc(s.name)}</strong>
      <small>${s.rows} linhas · ${s.open} em aberto${s.late?` · <span class="crm-late">${s.late} atrasadas</span>`:''}</small>
      <small>${s.teamName?'Equipe '+esc(s.teamName):'Pessoal'} · ${crmFmt(s.updated)}</small></button>`).join('');
  }catch(e){const l=document.getElementById('crm-list');if(l)l.textContent=e.message;}
}
// Lembretes na tela inicial do CRM: contatos de hoje e atrasados, e a opção do e-mail diário
async function crmLoadReminders(){
  const box=document.getElementById('crm-remind');if(!box)return;
  try{
    const r=await api('crm.php?action=reminders');
    if(!document.getElementById('crm-remind'))return;
    const late=r.items.filter(i=>i.late).length;
    box.innerHTML=`<div class="set-card-title">Lembretes</div>
      <div class="crm-remind-head">${r.items.length?`<strong>${r.items.length} ${r.items.length===1?'contato':'contatos'} para hoje${late?` · <span class="crm-late">${late} ${late===1?'atrasado':'atrasados'}</span>`:''}</strong>`:'<span>Nenhum contato para hoje. Tudo em dia.</span>'}
        <label class="crm-remind-mail"><input type="checkbox" id="crm-mail"${r.mail?' checked':''}> Lembrete diário por e-mail</label></div>
      ${r.items.length?`<div class="home-remind-list">${r.items.slice(0,12).map(remindItemHtml).join('')}</div>`:''}
      ${r.items.length>12?`<div class="pe-hint">+${r.items.length-12} lembretes. Use o filtro “Só atrasadas” em cada planilha.</div>`:''}`;
    document.getElementById('crm-mail').addEventListener('change',async e=>{
      try{const res=await api('crm.php?action=mail_pref',{on:e.target.checked});showToast(res.mail?'Você vai receber um e-mail por dia com os contatos do CRM.':'Lembrete por e-mail desligado.');}
      catch(err){showToast(err.message);e.target.checked=!e.target.checked;}
    });
    box.querySelectorAll('[data-remind-row]').forEach(b=>b.addEventListener('click',async()=>{
      await crmOpen(Number(b.dataset.remindSheet));
      crmOpenDrawer(Number(b.dataset.remindRow));
    }));
  }catch(e){box.hidden=true;}
}
async function crmCreate(e){
  e.preventDefault();
  const btn=e.target.querySelector('button');btn.disabled=true;
  try{
    const r=await api('crm.php?action=create',{
      name:document.getElementById('crm-new-name').value.trim(),
      team_id:Number(document.getElementById('crm-new-team').value)||null,
      title_col:Number(document.getElementById('crm-new-title').value),
      columns:cols.map(c=>c.name),
      rows:allRows.map(row=>cols.map((c,i)=>{const v=row[i];return v instanceof Date?v.toLocaleDateString('pt-BR'):String(v??'');})),
    });
    showToast(`Planilha criada com ${r.rows} linhas.`);
    crmOpen(r.id);
  }catch(err){showToast(err.message);btn.disabled=false;}
}
async function crmCreateBlank(e){
  e.preventDefault();
  const btn=e.target.querySelector('button');btn.disabled=true;
  const columns=document.getElementById('crm-blank-cols').value.split(',').map(s=>s.trim()).filter(Boolean);
  try{
    const r=await api('crm.php?action=create',{
      name:document.getElementById('crm-blank-name').value.trim(),
      team_id:Number(document.getElementById('crm-blank-team').value)||null,
      title_col:0,columns,
    });
    showToast('Planilha criada. Adicione as linhas.');
    crmOpen(r.id);
  }catch(err){showToast(err.message);btn.disabled=false;}
}
// Lê a primeira aba de um .xlsx/.xls/.csv como matriz de células
function igReadAoa(file){
  return new Promise((resolve,reject)=>{
    const csv=file.name.toLowerCase().endsWith('.csv');
    const r=new FileReader();
    r.onload=e=>{
      try{
        const wb=XLSX.read(e.target.result,{type:csv?'string':'array',cellNF:true,raw:csv});
        resolve(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{header:1,defval:''}));
      }catch(err){reject(err);}
    };
    r.onerror=()=>reject(new Error('Não consegui ler o arquivo.'));
    csv?r.readAsText(file):r.readAsArrayBuffer(file);
  });
}
// Exportações do Ramper: cabeçalho na primeira linha com pelo menos 2 campos preenchidos
const CRM_STAGE_RE=/etapa|status|fase|funil|stage/i;
const CRM_DONE_RE=/ganh|fechad|conclu|perdid|cancel|won|lost/i;
const CRM_TITLE_RE=/nome|empresa|cliente|lead|contato|t[íi]tulo/i;
function crmParseSheet(aoa){
  const hi=aoa.findIndex(r=>r.filter(c=>sheetCell(c)!=='').length>=2);
  if(hi<0)return null;
  let width=aoa[hi].length;
  while(width>1&&!sheetCell(aoa[hi][width-1]))width--;
  const headers=aoa[hi].slice(0,width).map((c,i)=>sheetCell(c)||`Coluna ${i+1}`);
  const rows=aoa.slice(hi+1).map(r=>headers.map((_,i)=>sheetCell(r[i]))).filter(r=>r.some(c=>c!==''));
  return{headers,rows};
}
async function crmReadRamper(file){
  const parsed=crmParseSheet(await igReadAoa(file));
  if(!parsed||!parsed.rows.length)throw new Error('Não encontrei linhas nessa planilha.');
  const stageCol=parsed.headers.findIndex(h=>CRM_STAGE_RE.test(h));
  let stages=null;
  if(stageCol>=0){
    const names=[...new Set(parsed.rows.map(r=>r[stageCol]).filter(Boolean))];
    if(names.length>=2&&names.length<=12)stages=names.map(name=>({name,done:CRM_DONE_RE.test(name)}));
  }
  return{name:file.name.replace(/\.[^.]+$/,''),...parsed,stageCol,stages};
}
async function crmImportRamper(file){
  try{
    const p=await crmReadRamper(file);
    const r=await api('crm.php?action=create',{
      name:p.name.slice(0,120)||'Exportação do Ramper',
      team_id:Number(document.getElementById('crm-blank-team').value)||null,
      title_col:Math.max(0,p.headers.findIndex(h=>CRM_TITLE_RE.test(h))),
      columns:p.headers,rows:p.rows,
      stages:p.stages,status_col:p.stages?p.stageCol:null,
    });
    showToast(`Planilha importada com ${r.rows} linhas.`);
    crmOpen(r.id);
  }catch(err){showToast(err.message||'Não consegui importar a planilha.');}
}
async function crmOpen(id){
  crmBody().innerHTML='<div class="cm-empty">Carregando…</div>';
  try{
    const r=await api('crm.php?action=get&id='+id);
    crmSheet=r.sheet;crmRows=r.rows;crmMembers=r.members;crmToday=r.today;
  }catch(e){showToast(e.message);crmHome();return;}
  document.getElementById('crm-title').textContent=crmSheet.name;
  document.getElementById('crm-head-actions').innerHTML=`<button class="exp-cancel" id="crm-back" style="width:auto">Todas as planilhas</button>
    <button class="exp-cancel" id="crm-gen-ig" style="width:auto">Gerar infográfico</button>
    <button class="exp-cancel" id="crm-gen-pres" style="width:auto">Gerar apresentação</button>
    ${crmSheet.canEdit?'<button class="exp-cancel" id="crm-new-row" style="width:auto">Nova linha</button><button class="exp-cancel" id="crm-new-col" style="width:auto">Nova coluna</button><button class="exp-cancel" id="crm-cols-btn" style="width:auto">Colunas</button>':''}
    <button class="exp-cancel" id="crm-xlsx-btn" style="width:auto">Baixar Excel</button>
    ${crmSheet.canAdmin?`<select class="set-select" id="crm-share" aria-label="Compartilhar com equipe"><option value="">Só eu</option>${myTeams.filter(t=>t.role!=='viewer').map(t=>`<option value="${t.id}"${crmSheet.team===t.id?' selected':''}>${esc(t.name)}</option>`).join('')}</select>`:''}
    ${crmSheet.canAdmin?'<button class="exp-cancel" id="crm-del" style="width:auto">Excluir</button>':''}`;
  document.getElementById('crm-back').addEventListener('click',crmHome);
  document.getElementById('crm-gen-ig').addEventListener('click',()=>crmGenerate('retrato'));
  document.getElementById('crm-gen-pres').addEventListener('click',()=>crmGenerate('apres'));
  document.getElementById('crm-new-row')?.addEventListener('click',crmNewRow);
  document.getElementById('crm-new-col')?.addEventListener('click',crmNewColumn);
  document.getElementById('crm-cols-btn')?.addEventListener('click',crmToggleCols);
  document.getElementById('crm-xlsx-btn').addEventListener('click',crmExportXlsx);
  document.getElementById('crm-share')?.addEventListener('change',crmShare);
  document.getElementById('crm-del')?.addEventListener('click',crmDeleteSheet);
  crmBody().innerHTML=`<div class="crm-cols" id="crm-cols" hidden></div>
  <div class="crm-tools">
    <select class="lib-field" id="crm-view" aria-label="Visualização"><option value="table">Tabela</option><option value="kanban">Kanban</option><option value="funnel">Funil</option></select>
    <input class="lib-field" id="crm-q" type="search" placeholder="Buscar…" aria-label="Buscar">
    <select class="lib-field" id="crm-f-stage" aria-label="Etapa"><option value="">Todas as etapas</option>${crmSheet.stages.map(s=>`<option>${esc(s.name)}</option>`).join('')}</select>
    <select class="lib-field" id="crm-f-who" aria-label="Responsável"><option value="">Todos</option><option value="none">Sem responsável</option>${crmMembers.map(m=>`<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select>
    <select class="lib-field" id="crm-f-status" aria-label="Situação"><option value="">Todas as situações</option><option value="open">Em aberto</option><option value="done">Concluídas</option></select>
    <label style="display:flex;gap:6px;align-items:center;font-size:13px"><input type="checkbox" id="crm-f-late"> Só atrasadas</label>
  </div><div class="crm-kanban" id="crm-kanban" hidden></div><div class="crm-funnel" id="crm-funnel" hidden></div><div class="crm-table-wrap" id="crm-table-wrap"><table class="crm-table"><thead></thead><tbody id="crm-tbody"></tbody></table></div>
  <div class="cm-empty" id="crm-count"></div>`;
  ['crm-q','crm-f-stage','crm-f-who','crm-f-late','crm-f-status'].forEach(i=>document.getElementById(i).addEventListener('input',crmRenderRows));
  // Visualização escolhida fica salva neste navegador
  const viewSel=document.getElementById('crm-view');
  viewSel.value=crmViewPref();
  viewSel.addEventListener('change',()=>{try{localStorage.setItem('acredite.crmView',viewSel.value);}catch(e){}crmRenderRows();});
  const tb=document.getElementById('crm-tbody');
  tb.addEventListener('change',crmCellChange);
  tb.addEventListener('click',e=>{const b=e.target.closest('[data-crm-row]');if(b)crmOpenDrawer(Number(b.dataset.crmRow));});
  crmRenderRows();
}
function crmExtraCols(){
  return crmSheet.columns.map((c,i)=>i).filter(i=>i!==crmSheet.titleCol).slice(0,2);
}
// Concluída = etapa marcada como concluída (ou perdida) na planilha
function crmIsDone(r){
  return !!crmSheet.stages.find(s=>s.name===r.status)?.done;
}
function crmIsLate(r){
  const done=crmSheet.stages.find(s=>s.name===r.status)?.done;
  return !done&&r.due&&r.due<crmToday;
}
function crmRenderRows(){
  const q=norm(document.getElementById('crm-q').value);
  const stage=document.getElementById('crm-f-stage').value;
  const who=document.getElementById('crm-f-who').value;
  const late=document.getElementById('crm-f-late').checked;
  const status=document.getElementById('crm-f-status').value;
  const rows=crmRows.filter(r=>(!q||norm(r.data.join(' ')+' '+r.tags).includes(q))
    &&(!stage||r.status===stage)
    &&(!who||(who==='none'?r.assignee===null:r.assignee===Number(who)))
    &&(!late||crmIsLate(r))
    &&(!status||(status==='done')===crmIsDone(r)));
  // Kanban e funil: mesmos filtros da tabela
  const view=crmViewPref();
  document.getElementById('crm-table-wrap').hidden=view!=='table';
  document.getElementById('crm-kanban').hidden=view!=='kanban';
  document.getElementById('crm-funnel').hidden=view!=='funnel';
  if(view!=='table'){
    if(view==='kanban')crmRenderKanban(rows);else crmRenderFunnel(rows);
    document.getElementById('crm-count').textContent=`${rows.length.toLocaleString('pt-BR')} de ${crmRows.length.toLocaleString('pt-BR')} linhas`;
    return;
  }
  const extra=crmExtraCols();
  const dis=crmSheet.canEdit?'':' disabled';
  document.querySelector('#crm-page thead').innerHTML=`<tr><th>${esc(crmSheet.columns[crmSheet.titleCol]||'Item')}</th>${extra.map(i=>`<th>${esc(crmSheet.columns[i])}</th>`).join('')}<th>Etapa</th><th>Responsável</th><th>Próximo contato</th><th>Anotações</th></tr>`;
  const shown=rows.slice(0,500);
  document.getElementById('crm-tbody').innerHTML=shown.map(r=>`<tr data-id="${r.id}">
    <td><button class="crm-open" data-crm-row="${r.id}">${esc(r.data[crmSheet.titleCol]||'(sem nome)')}</button></td>
    ${extra.map(i=>`<td>${esc(r.data[i]||'')}</td>`).join('')}
    <td><select data-f="status" aria-label="Etapa"${dis}>${crmSheet.stages.map(s=>`<option${s.name===r.status?' selected':''}>${esc(s.name)}</option>`).join('')}</select></td>
    <td><select data-f="assignee" aria-label="Responsável"${dis}><option value="">—</option>${crmMembers.map(m=>`<option value="${m.id}"${m.id===r.assignee?' selected':''}>${esc(m.name)}</option>`).join('')}</select></td>
    <td><input type="date" data-f="due" value="${r.due||''}" aria-label="Próximo contato"${dis}>${crmIsLate(r)?' <span class="crm-late">atrasado</span>':''}</td>
    <td>${r.notes||''}</td></tr>`).join('')||`<tr><td colspan="${5+extra.length}" class="cm-empty">Nenhuma linha encontrada.</td></tr>`;
  document.getElementById('crm-count').textContent=`${rows.length.toLocaleString('pt-BR')} de ${crmRows.length.toLocaleString('pt-BR')} linhas${rows.length>shown.length?' (mostrando as 500 primeiras; use a busca)':''}`;
}
function crmPutRow(row){
  const i=crmRows.findIndex(r=>r.id===row.id);
  if(i>=0)crmRows[i]=row;
}
function crmViewPref(){
  try{const v=localStorage.getItem('acredite.crmView');return v==='kanban'||v==='funnel'?v:'table';}catch(e){return 'table';}
}
// Funil de vendas: as etapas na ordem da planilha. Quem está numa etapa já passou pelas anteriores,
// então "chegaram" = linhas nesta etapa ou em uma das seguintes. Etapas de perda ficam fora do funil.
const CRM_LOST_RE=/perd|cancel|desist|lost|recus|descart/i;
function crmRenderFunnel(rows){
  const box=document.getElementById('crm-funnel');
  const lost=crmSheet.stages.filter(s=>s.done&&CRM_LOST_RE.test(s.name));
  const flow=crmSheet.stages.filter(s=>!lost.includes(s));
  const pos=new Map(flow.map((s,i)=>[s.name,i]));
  const inFlow=rows.filter(r=>pos.has(r.status));
  const lostN=rows.filter(r=>lost.some(s=>s.name===r.status)).length;
  if(!rows.length){box.innerHTML='<div class="cm-empty">Nenhuma linha com os filtros atuais.</div>';return;}
  if(!flow.length){box.innerHTML='<div class="cm-empty">Todas as etapas são de perda; não há funil para mostrar.</div>';return;}
  const here=flow.map(s=>inFlow.filter(r=>r.status===s.name).length);
  const reached=flow.map((_,i)=>here.slice(i).reduce((a,b)=>a+b,0));
  const top=Math.max(reached[0],1);
  const pct=(a,b)=>b?pctFmt(a/b*100)+'%':'–';
  box.innerHTML=`<div class="crm-fun-list">${flow.map((s,i)=>`
    <div class="crm-fun-row">
      <div class="crm-fun-name"><strong>${esc(s.name)}</strong><small>${here[i].toLocaleString('pt-BR')} nesta etapa</small></div>
      <div class="crm-fun-track"><div class="crm-fun-bar${s.done?' done':''}" style="width:${Math.max(reached[i]/top*100,reached[i]?3:0).toFixed(1)}%"><span>${reached[i].toLocaleString('pt-BR')}</span></div></div>
      <div class="crm-fun-conv">${i?`<span title="Dos que chegaram em ${esc(flow[i-1].name)}, quantos chegaram aqui">${pct(reached[i],reached[i-1])}</span><small>da etapa anterior</small>`:'<span>100%</span><small>entrada</small>'}</div>
    </div>`).join('')}</div>
    <div class="crm-fun-foot">
      <span>Conversão total: <strong>${pct(reached[reached.length-1],reached[0])}</strong> chegaram em <strong>${esc(flow[flow.length-1].name)}</strong></span>
      ${lost.length?`<span>Perdidas: <strong>${lostN.toLocaleString('pt-BR')}</strong> (${pct(lostN,inFlow.length+lostN)} do total)</span>`:''}
    </div>
    <div class="pe-hint">O funil usa a etapa atual de cada linha: quem está numa etapa conta como tendo passado pelas anteriores.${lost.length?` ${lost.map(s=>esc(s.name)).join(', ')} ${lost.length===1?'fica':'ficam'} fora do funil.`:''}</div>`;
}
// Kanban: uma coluna por etapa. Cartão aberto com clique; troca de etapa pelo arrastar (computador) ou pelo seletor do cartão (toque).
function crmRenderKanban(rows){
  const box=document.getElementById('crm-kanban');
  const who=new Map(crmMembers.map(m=>[m.id,m.name]));
  const canMove=crmSheet.canEdit;
  box.innerHTML=crmSheet.stages.map(st=>{
    const items=rows.filter(r=>r.status===st.name);
    return `<section class="crm-kcol${st.done?' done':''}">
      <header class="crm-kcol-head"><strong>${esc(st.name)}</strong><span>${items.length}</span></header>
      <div class="crm-kcol-body" data-stage="${esc(st.name)}">
        ${items.slice(0,100).map(r=>`<article class="crm-kcard${crmIsLate(r)?' late':''}" data-id="${r.id}" draggable="${canMove?'true':'false'}">
          <button class="crm-kcard-title" type="button" data-crm-row="${r.id}">${esc(r.data[crmSheet.titleCol]||'(sem nome)')}</button>
          <div class="crm-kcard-meta">${esc(who.get(r.assignee)||'Sem responsável')}${r.due?` · ${esc(r.due.split('-').reverse().join('/'))}`:''}${crmIsLate(r)?' · <span class="crm-late">atrasado</span>':''}</div>
          <select class="crm-kcard-stage" data-kanban-stage="${r.id}" aria-label="Mudar etapa"${canMove?'':' disabled'}>${crmSheet.stages.map(s=>`<option${s.name===r.status?' selected':''}>${esc(s.name)}</option>`).join('')}</select>
        </article>`).join('')}
        ${items.length>100?`<div class="crm-kcol-more">+${items.length-100} linhas (use a busca)</div>`:''}
        ${items.length?'':'<div class="crm-kcol-empty">Nenhuma linha</div>'}
      </div></section>`;
  }).join('');
  box.querySelectorAll('[data-crm-row]').forEach(b=>b.addEventListener('click',()=>crmOpenDrawer(Number(b.dataset.crmRow))));
  box.querySelectorAll('[data-kanban-stage]').forEach(s=>s.addEventListener('change',()=>crmKanbanMove(Number(s.dataset.kanbanStage),s.value)));
  if(!canMove)return;
  box.querySelectorAll('.crm-kcard').forEach(c=>{
    c.addEventListener('dragstart',e=>{e.dataTransfer.setData('text/plain',c.dataset.id);e.dataTransfer.effectAllowed='move';c.classList.add('dragging');});
    c.addEventListener('dragend',()=>c.classList.remove('dragging'));
  });
  box.querySelectorAll('.crm-kcol-body').forEach(col=>{
    col.addEventListener('dragover',e=>{e.preventDefault();col.classList.add('over');});
    col.addEventListener('dragleave',()=>col.classList.remove('over'));
    col.addEventListener('drop',e=>{e.preventDefault();col.classList.remove('over');crmKanbanMove(Number(e.dataTransfer.getData('text/plain')),col.dataset.stage);});
  });
}
// Muda a etapa de uma linha (mesma regra da tabela: a API grava o histórico da etapa)
async function crmKanbanMove(id,stage){
  const row=crmRows.find(r=>r.id===id);
  if(!row||row.status===stage)return;
  if(await crmSaveRow(id,{status:stage}))crmRenderRows();
}
async function crmSaveRow(id,patch){
  try{const r=await api('crm.php?action=update_row',{id,...patch});crmPutRow(r.row);return r.row;}
  catch(e){showToast(e.message);return null;}
}
async function crmCellChange(e){
  const el=e.target.closest('[data-f]');if(!el)return;
  const id=Number(el.closest('tr').dataset.id);
  const f=el.dataset.f;
  const val=f==='assignee'?(Number(el.value)||null):el.value;
  await crmSaveRow(id,{[f]:val});
  crmRenderRows();
  if(crmRowId===id)crmOpenDrawer(id);
}
async function crmNewRow(){
  try{
    const r=await api('crm.php?action=add_row',{sheet_id:crmSheet.id,data:[]});
    crmRows.push(r.row);crmRenderRows();crmOpenDrawer(r.row.id);
  }catch(e){showToast(e.message);}
}
async function crmNewColumn(){
  const name=prompt('Nome da nova coluna:');
  if(!name||!name.trim())return;
  try{
    const r=await api('crm.php?action=add_column',{id:crmSheet.id,name:name.trim()});
    crmSheet.columns=r.sheet.columns;
    crmRows.forEach(x=>x.data.push(''));
    crmRenderRows();showToast('Coluna adicionada.');
  }catch(e){showToast(e.message);}
}
// Infográfico ou apresentação com os dados da planilha: etapas, responsáveis, atrasos e conclusão
async function crmGenerate(sizeId){
  const who=new Map(crmMembers.map(m=>[m.id,m.name]));
  const done=new Set(crmSheet.stages.filter(s=>s.done).map(s=>s.name));
  const total=crmRows.length,open=crmRows.filter(r=>!done.has(r.status)).length;
  const late=crmRows.filter(r=>crmIsLate(r)).length;
  const spec={
    title:crmSheet.name,kicker:'CRM',source:'CRM de planilhas',
    headers:[...crmSheet.columns,'Etapa','Responsável','Próximo contato'],
    rows:crmRows.map(r=>[...crmSheet.columns.map((_,i)=>r.data[i]||''),r.status,who.get(r.assignee)||'Sem responsável',r.due||'']),
    kpis:[{value:open,prefix:'',suffix:'',label:'Em aberto'},{value:late,prefix:'',suffix:'',label:'Atrasadas'}],
    progress:total?[{label:'Concluídas',value:Math.round((total-open)/total*100)}]:[],
  };
  closePage(document.getElementById('crm-page'));
  await igShowSheet(spec,sizeId);
}
// Painel de colunas: renomear e excluir (quem pode editar a planilha)
function crmToggleCols(){
  const box=document.getElementById('crm-cols');
  box.hidden=!box.hidden;
  if(!box.hidden)crmRenderCols();
}
function crmRenderCols(){
  const box=document.getElementById('crm-cols');
  box.innerHTML=`<div class="crm-cols-title">Colunas da planilha</div>`+crmSheet.columns.map((c,i)=>`
    <div class="crm-col-row"><span>${esc(c)}${i===crmSheet.titleCol?' <small>(principal)</small>':''}</span>
      <button class="exp-cancel" type="button" data-crm-col-rename="${i}" style="width:auto">Renomear</button>
      <button class="exp-cancel" type="button" data-crm-col-del="${i}" style="width:auto"${crmSheet.columns.length<=1?' disabled':''}>Excluir</button></div>`).join('');
  box.querySelectorAll('[data-crm-col-rename]').forEach(b=>b.addEventListener('click',()=>crmRenameColumn(Number(b.dataset.crmColRename))));
  box.querySelectorAll('[data-crm-col-del]').forEach(b=>b.addEventListener('click',()=>crmDeleteColumn(Number(b.dataset.crmColDel))));
}
async function crmRenameColumn(i){
  const name=prompt('Novo nome da coluna:',crmSheet.columns[i]);
  if(!name||!name.trim()||name.trim()===crmSheet.columns[i])return;
  try{
    const r=await api('crm.php?action=rename_column',{id:crmSheet.id,index:i,name:name.trim()});
    crmSheet.columns=r.sheet.columns;
    crmRenderRows();crmRenderCols();
  }catch(e){showToast(e.message);}
}
async function crmDeleteColumn(i){
  if(!confirm(`Excluir a coluna "${crmSheet.columns[i]}" e os dados dela de todas as linhas? Não dá para desfazer.`))return;
  try{
    const r=await api('crm.php?action=delete_column',{id:crmSheet.id,index:i});
    crmSheet.columns=r.sheet.columns;
    crmSheet.titleCol=r.sheet.titleCol;
    crmRows.forEach(x=>x.data.splice(i,1));
    crmRenderRows();crmRenderCols();
    showToast('Coluna excluída.');
  }catch(e){showToast(e.message);}
}
// Excel com as colunas, a etapa, o responsável e o próximo contato (mesmos dados das apresentações)
function crmExportXlsx(){
  const who=new Map(crmMembers.map(m=>[m.id,m.name]));
  const head=[...crmSheet.columns,'Etapa','Responsável','Próximo contato'];
  const rows=crmRows.map(r=>[...crmSheet.columns.map((_,i)=>r.data[i]||''),r.status,who.get(r.assignee)||'',r.due||'']);
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([head,...rows]),'CRM');
  XLSX.writeFile(book,`${crmSheet.name.replace(/[\\/:*?"<>|]+/g,'-')}.xlsx`);
}
// Compartilha a planilha com uma equipe (só o dono ou administrador da planilha pode trocar)
async function crmShare(e){
  const team=Number(e.target.value)||0;
  try{
    const r=await api('crm.php?action=update_sheet',{id:crmSheet.id,team_id:team});
    crmSheet=r.sheet;crmMembers=r.members;
    crmRenderRows();
    showToast(team?'Planilha compartilhada com a equipe.':'Planilha só sua.');
  }catch(err){showToast(err.message);e.target.value=crmSheet.team||'';}
}
async function crmDeleteSheet(){
  if(!confirm(`Excluir "${crmSheet.name}" e todas as anotações? Não dá para desfazer.`))return;
  try{await api('crm.php?action=delete_sheet',{id:crmSheet.id});showToast('Planilha excluída.');crmHome();}
  catch(e){showToast(e.message);}
}
function crmCloseDrawer(){
  crmRowId=null;
  const d=document.getElementById('crm-drawer');d.hidden=true;d.innerHTML='';
}
async function crmOpenDrawer(id){
  const r=crmRows.find(x=>x.id===id);if(!r)return;
  crmRowId=id;
  const d=document.getElementById('crm-drawer');
  d.hidden=false;
  d.innerHTML=`<div class="crm-dhead"><h2 tabindex="-1">${esc(r.data[crmSheet.titleCol]||'(sem nome)')}</h2><button class="crm-x" id="crm-dclose" aria-label="Fechar">×</button></div>
    <form class="crm-fields-form" id="crm-data-form">${crmSheet.columns.map((c,i)=>`<label><span class="lib-field-lbl">${esc(c)}</span><input class="lib-field" data-col="${i}" value="${esc(r.data[i]||'')}"${crmSheet.canEdit?'':' disabled'}></label>`).join('')}${crmSheet.canEdit?'<button class="lib-primary" type="submit">Salvar dados</button>':''}</form>
    <label><span class="lib-field-lbl">Etiquetas (separe com vírgula)</span><input class="lib-field" id="crm-tags" value="${esc(r.tags)}"${crmSheet.canEdit?'':' disabled'}></label>
    <form id="crm-note-form" style="display:flex;flex-direction:column;gap:8px">
      <span class="lib-field-lbl">Nova anotação</span>
      <select class="lib-field" id="crm-note-kind">${['nota','ligacao','email','reuniao','tarefa'].map(k=>`<option value="${k}">${CRM_KIND_LABEL[k]}</option>`).join('')}</select>
      <textarea class="lib-field" id="crm-note-body" rows="3" maxlength="4000" required placeholder="O que aconteceu?"></textarea>
      <button class="lib-primary">Salvar anotação</button>
    </form>
    <div id="crm-notes" class="cm-empty">Carregando…</div>`;
  d.querySelector('h2').focus();
  document.getElementById('crm-dclose').addEventListener('click',crmCloseDrawer);
  document.getElementById('crm-data-form').addEventListener('submit',async e=>{
    e.preventDefault();
    const data=[...e.target.querySelectorAll('[data-col]')].map(i=>i.value);
    try{const res=await api('crm.php?action=update_row',{id,data});crmPutRow(res.row);crmRenderRows();crmOpenDrawer(id);showToast('Dados salvos.');}
    catch(err){showToast(err.message);}
  });
  document.getElementById('crm-tags').addEventListener('change',async e=>{if(await crmSaveRow(id,{tags:e.target.value}))crmRenderRows();});
  document.getElementById('crm-note-form').addEventListener('submit',async e=>{
    e.preventDefault();
    const btn=e.target.querySelector('button');btn.disabled=true;
    try{
      const res=await api('crm.php?action=add_note',{row_id:id,kind:document.getElementById('crm-note-kind').value,body:document.getElementById('crm-note-body').value});
      crmPutRow(res.row);crmRenderRows();document.getElementById('crm-note-body').value='';crmLoadNotes(id);
    }catch(err){showToast(err.message);}
    btn.disabled=false;
  });
  crmLoadNotes(id);
}
async function crmLoadNotes(id){
  const box=document.getElementById('crm-notes');
  try{
    const r=await api('crm.php?action=notes&row_id='+id);
    if(crmRowId!==id)return;
    box.className='';box.style.cssText='display:flex;flex-direction:column;gap:8px';
    box.innerHTML=r.notes.length?r.notes.map(n=>`<div class="crm-note${n.kind==='status'?' status':''}">
      <small><span>${CRM_KIND_LABEL[n.kind]||esc(n.kind)} · ${esc(n.author)} · ${crmFmt(n.date)}</span>${n.canDelete?`<button data-crm-del-note="${n.id}">Excluir</button>`:''}</small>
      <div style="white-space:pre-wrap">${esc(n.body)}</div></div>`).join(''):'<div class="cm-empty">Sem anotações ainda.</div>';
    box.querySelectorAll('[data-crm-del-note]').forEach(b=>b.addEventListener('click',async()=>{
      if(!confirm('Excluir esta anotação?'))return;
      try{const res=await api('crm.php?action=delete_note',{id:Number(b.dataset.crmDelNote)});crmPutRow(res.row);crmRenderRows();crmLoadNotes(id);}
      catch(e){showToast(e.message);}
    }));
  }catch(e){box.textContent=e.message;}
}
document.getElementById('crm-body').addEventListener('click',e=>{const b=e.target.closest('[data-crm-open]');if(b)crmOpen(Number(b.dataset.crmOpen));});
document.getElementById('crm-page').addEventListener('keydown',e=>{if(e.key==='Escape'&&crmRowId){e.stopPropagation();crmCloseDrawer();}},true);
document.querySelector('#crm-page [data-close-page]').addEventListener('click',crmCloseDrawer);
document.getElementById('sidebar-crm-btn').addEventListener('click',openCrmPage);
document.getElementById('menu-crm-btn').addEventListener('click',openCrmPage);

// ── Menu lateral global ───────────────────────────────────────────
// O menu da tela de Modelos virou o menu de todas as telas. Cada item fecha o que
// estiver aberto (telas sobrepostas e telas cheias) e abre o módulo pedido.
(function(){
  const rail=document.getElementById('app-rail');
  if(!rail)return;
  const ITEM_ACTION={
    'sidebar-home-btn':'home','sidebar-models-btn':'models','sidebar-ig-btn':'ig',
    'sidebar-crm-btn':'crm','sidebar-library-btn':'library','sidebar-teams-btn':'teams',
    'sidebar-admin-btn':'admin','sidebar-settings-btn':'settings','sidebar-capsule-btn':'capsule'
  };
  const SCREENS=['upload-screen','dashboard-screen','create-screen','library-screen','settings-screen'];
  // Tela visível → item do menu marcado
  const VIEW_ITEM={
    'home-page':'sidebar-home-btn','ig-page':'sidebar-ig-btn','crm-page':'sidebar-crm-btn',
    'teams-page':'sidebar-teams-btn','admin-page':'sidebar-admin-btn','avatar-page':'sidebar-capsule-btn',
    'upload-screen':'sidebar-models-btn','dashboard-screen':'sidebar-models-btn','create-screen':'sidebar-models-btn',
    'library-screen':'sidebar-library-btn','settings-screen':'sidebar-settings-btn'
  };
  function railGo(action){
    if(typeof igFlushSave==='function')igFlushSave();
    homeOpening=true;
    document.querySelectorAll('.page-overlay:not([hidden])').forEach(p=>closePage(p));
    homeOpening=false;
    if(action==='home'){SCREENS.forEach(id=>{document.getElementById(id).style.display='none';});openHome();return;}
    // A análise aberta continua em memória: "Nova análise" volta para a lista de modelos
    SCREENS.forEach(id=>{document.getElementById(id).style.display='none';});
    HOME_ACTIONS[action]();
  }
  window.appGo=railGo; // usado pela Cápsula (ex.: montar planilha na Nova análise)
  // Fase de captura: roda antes dos cliques antigos de cada botão e os substitui
  rail.addEventListener('click',e=>{
    const item=e.target.closest('.sidebar-nav-item');
    if(!item||!ITEM_ACTION[item.id])return;
    e.stopPropagation();e.preventDefault();
    railGo(ITEM_ACTION[item.id]);
  },true);

  function currentView(){
    const ov=[...document.querySelectorAll('.page-overlay:not([hidden])')].pop();
    if(ov)return ov.id;
    return SCREENS.find(id=>document.getElementById(id).style.display==='flex')||'';
  }
  const authShown=()=>['login-screen','register-screen','forgot-screen'].some(id=>{
    const el=document.getElementById(id);return el&&el.classList.contains('show');
  });
  let lastUser=null;
  function railSync(){
    const on=!!currentUser&&!authShown();
    document.body.classList.toggle('rail-on',on);
    if(!on)return;
    if(lastUser!==currentUser){
      lastUser=currentUser;
      const name=currentUser.name||'Usuário';
      document.getElementById('sidebar-user-name').textContent=name;
      document.getElementById('sidebar-user-email').textContent=currentUser.email||'';
      document.getElementById('sidebar-avatar').textContent=name.split(/\s+/).filter(Boolean).map(w=>w[0]).join('').toUpperCase().slice(0,2)||'U';
      document.getElementById('sidebar-admin-btn').hidden=!currentUser.isAdmin;
    }
    const active=VIEW_ITEM[currentView()];
    rail.querySelectorAll('.sidebar-nav-item').forEach(b=>{
      const on=b.id===active;
      b.classList.toggle('active',on);
      if(on)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
    });
    const n=(typeof loadLibraryEntries==='function')?loadLibraryEntries().length:0;
    document.getElementById('rail-lib-count').textContent=n?String(n):'';
  }
  let queued=false;
  const schedule=()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;railSync();});};
  // Observa só as telas (não a página inteira), para não pesar no editor de infográficos
  const mo=new MutationObserver(schedule);
  [...document.querySelectorAll('.page-overlay'),...SCREENS.map(id=>document.getElementById(id)),
   ...['login-screen','register-screen','forgot-screen'].map(id=>document.getElementById(id))]
    .filter(Boolean).forEach(el=>mo.observe(el,{attributes:true,attributeFilter:['hidden','style','class']}));
  schedule();
})();
// ── Montar com a IA (Nova análise) ────────────────────────────────
// A IA propõe as colunas da planilha e os campos do modelo. A pessoa escolhe os campos e:
// cria o modelo, abre uma análise com dados de exemplo ou baixa a planilha (vazia ou com exemplos).
let abPlan=null;
const AB_KIND={id:'Código',date:'Data',category:'Categoria',number:'Número',text:'Texto'};
function abPick(opts){
  const total=opts.reduce((s,o)=>s+o.weight,0);
  let r=Math.random()*total;
  for(const o of opts){r-=o.weight;if(r<=0)return o.label;}
  return opts[opts.length-1].label;
}
function abValue(c,i,date){
  switch(c.kind){
    case 'id':return `${c.prefix||''}${String(i+1).padStart(4,'0')}`;
    case 'date':return date;
    case 'category':return abPick(c.options);
    case 'number':{
      // Média de dois sorteios: mais valores no meio da faixa, como em dados reais
      const t=(Math.random()+Math.random())/2;
      return +(c.min+(c.max-c.min)*t).toFixed(c.decimals);
    }
    default:return c.examples[Math.floor(Math.random()*c.examples.length)];
  }
}
function abRows(plan,n){
  const now=new Date();
  return Array.from({length:n},(_,i)=>{
    const d=new Date(now.getFullYear(),now.getMonth(),now.getDate()-Math.floor(Math.random()*365));
    // A primeira coluna de data é o registro; as outras (prazo, conclusão…) caem de 7 a 60 dias depois
    let nDate=0;
    return plan.columns.map(c=>{
      if(c.kind!=='date')return abValue(c,i,d);
      return nDate++===0?d:new Date(d.getFullYear(),d.getMonth(),d.getDate()+7+Math.floor(Math.random()*54));
    });
  }).sort((a,b)=>{
    // Ordena pela data, quando houver, e refaz os códigos em ordem
    const di=plan.columns.findIndex(c=>c.kind==='date');
    return di<0?0:a[di]-b[di];
  }).map((r,i)=>plan.columns.map((c,j)=>c.kind==='id'?abValue(c,i):r[j]));
}
function abBook(plan,withRows,withHelp=true){
  const head=plan.columns.map(c=>c.name);
  const book=XLSX.utils.book_new();
  const ws=XLSX.utils.aoa_to_sheet([head,...(withRows?abRows(plan,150):[])]);
  ws['!cols']=plan.columns.map(c=>({wch:Math.max(12,c.name.length+2,c.kind==='text'?28:0)}));
  // Datas com formato brasileiro, para o Excel não mostrar o número de série
  const range=XLSX.utils.decode_range(ws['!ref']);
  plan.columns.forEach((c,j)=>{
    if(c.kind!=='date')return;
    for(let r=1;r<=range.e.r;r++){const cell=ws[XLSX.utils.encode_cell({r,c:j})];if(cell){cell.t='n';cell.z='dd/mm/yyyy';delete cell.w;}}
  });
  XLSX.utils.book_append_sheet(book,ws,'Dados');
  if(!withHelp)return book;
  // Aba de instruções: o que preencher em cada coluna e os valores aceitos nas categorias
  const ins=[['Coluna','Tipo','O que preencher','Valores aceitos']];
  plan.columns.forEach(c=>ins.push([c.name,AB_KIND[c.kind]||c.kind,c.hint||'',
    c.kind==='category'?c.options.map(o=>o.label).join(' | '):c.kind==='number'?`${c.prefix||''}${c.min} a ${c.prefix||''}${c.max}`:c.kind==='date'?'dd/mm/aaaa':'']));
  if(plan.tips.length){ins.push([]);ins.push(['Dicas']);plan.tips.forEach(t=>ins.push([t]));}
  const wi=XLSX.utils.aoa_to_sheet(ins);
  wi['!cols']=[{wch:24},{wch:12},{wch:48},{wch:60}];
  XLSX.utils.book_append_sheet(book,wi,'Instruções');
  return book;
}
function abFileName(plan,suffix){
  return `${(plan.name||'planilha').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^\w\- ]+/g,'').trim().replace(/\s+/g,'-').toLowerCase()||'planilha'}${suffix}.xlsx`;
}
function abCreateModel(plan){
  const fields=plan.columns.filter(c=>c.kind==='category'&&c.field)
    .map((c,i)=>({key:norm(c.name),label:c.name.slice(0,24),color:SWATCH_COLORS[i%SWATCH_COLORS.length]}));
  if(!fields.length)throw new Error('Marque pelo menos uma coluna como campo do modelo.');
  // Mesmo nome de um modelo que já existe: atualiza em vez de duplicar
  const same=MODELS.find(m=>m.id.startsWith('custom_')&&norm(m.name)===norm(plan.name));
  const model=same||{id:'custom_'+Date.now(),available:true,sample:null};
  Object.assign(model,{name:plan.name.slice(0,40),desc:fields.map(f=>f.label).join(', '),fields});
  if(!same){
    ['m2','m3'].forEach(pid=>{const i=MODELS.findIndex(m=>m.id===pid);if(i>=0)MODELS.splice(i,1);});
    MODELS.push(model);
  }
  activeModel=model;
  saveCustomModels();
  buildModelGrid();
  return model;
}
function abRender(){
  const box=document.getElementById('ab-result');
  if(!abPlan){box.hidden=true;box.innerHTML='';return;}
  const p=abPlan;
  const nFields=p.columns.filter(c=>c.kind==='category'&&c.field).length;
  const detail=c=>c.kind==='category'?c.options.map(o=>esc(o.label)).join(' · ')
    :c.kind==='number'?`${esc(c.prefix||'')}${c.min.toLocaleString('pt-BR')} a ${esc(c.prefix||'')}${c.max.toLocaleString('pt-BR')}`
    :c.kind==='id'?`${esc(c.prefix||'')}0001, ${esc(c.prefix||'')}0002…`
    :c.kind==='date'?'dd/mm/aaaa':c.examples.slice(0,2).map(esc).join(' · ');
  box.innerHTML=`
    <div class="ab-res-head">
      <div>
        <label class="ab-name-lbl" for="ab-name">Nome do modelo</label>
        <input class="ab-name" id="ab-name" maxlength="40" value="${esc(p.name)}">
      </div>
      <p class="ab-summary">${esc(p.summary)}</p>
    </div>
    <table class="ab-table">
      <thead><tr><th scope="col">Coluna</th><th scope="col">Tipo</th><th scope="col">Valores</th><th scope="col">Campo do modelo</th></tr></thead>
      <tbody>${p.columns.map((c,i)=>`<tr>
        <td><strong>${esc(c.name)}</strong>${c.hint?`<small>${esc(c.hint)}</small>`:''}</td>
        <td><span class="ab-kind k-${c.kind}">${AB_KIND[c.kind]}</span></td>
        <td class="ab-vals">${detail(c)}</td>
        <td>${c.kind==='category'?`<label class="ab-check"><input type="checkbox" data-ab-field="${i}" ${c.field?'checked':''}><span>${c.field?'Sim':'Não'}</span></label>`:'<span class="ab-na">—</span>'}</td>
      </tr>`).join('')}</tbody>
    </table>
    ${p.tips.length?`<ul class="ab-tips">${p.tips.map(t=>`<li>${esc(t)}</li>`).join('')}</ul>`:''}
    <div class="ab-actions">
      <button type="button" class="ab-btn primary" data-ab-act="open">Criar modelo e abrir com dados de exemplo</button>
      <button type="button" class="ab-btn" data-ab-act="model">Só criar o modelo</button>
      <button type="button" class="ab-btn" data-ab-act="blank">Baixar planilha vazia</button>
      <button type="button" class="ab-btn" data-ab-act="sample">Baixar com exemplos</button>
      <span class="ab-count">${nFields} ${nFields===1?'campo':'campos'} no modelo · ${p.columns.length} colunas</span>
    </div>`;
  box.hidden=false;
}
async function abGenerate(text){
  const prompt=(text??document.getElementById('ab-prompt').value).trim();
  const go=document.getElementById('ab-go'),box=document.getElementById('ab-result');
  if(prompt.length<5){showToast('Descreva o que você quer acompanhar.');return;}
  abSetOpen(true,false); // a Cápsula pode chamar com o quadro recolhido
  document.getElementById('ab-prompt').value=prompt;
  go.disabled=true;go.textContent='Montando…';
  box.hidden=false;box.innerHTML='<div class="ab-wait">A IA está desenhando a planilha e o modelo…</div>';
  document.getElementById('ab-box').scrollIntoView({block:'start',behavior:'smooth'});
  try{
    abPlan=(await api('ai.php?action=plan_sheet',{prompt})).plan;
    abRender();
  }catch(e){
    abPlan=null;
    box.innerHTML=`<div class="ab-wait err">${esc(e.message||'Não foi possível montar agora. Tente de novo.')}</div>`;
  }finally{
    go.disabled=false;go.textContent='Montar planilha e modelo';
  }
}
// Recolher/abrir o quadro (fica lembrado neste navegador; começa recolhido)
function abSetOpen(open,remember=true){
  const box=document.getElementById('ab-box'),btn=document.getElementById('ab-toggle');
  box.classList.toggle('collapsed',!open);
  btn.setAttribute('aria-expanded',String(open));
  btn.querySelector('span').textContent=open?'Recolher':'Abrir';
  if(remember)try{localStorage.setItem('ab-open',open?'1':'0');}catch(e){}
}
abSetOpen((()=>{try{return localStorage.getItem('ab-open')==='1';}catch(e){return false;}})(),false);
document.getElementById('ab-toggle').addEventListener('click',()=>{
  const open=document.getElementById('ab-box').classList.contains('collapsed');
  abSetOpen(open);
  if(open)document.getElementById('ab-prompt').focus();
});
// Clicar na faixa recolhida também abre
document.querySelector('#ab-box .ab-head').addEventListener('click',e=>{
  if(e.target.closest('#ab-toggle'))return;
  if(document.getElementById('ab-box').classList.contains('collapsed')){abSetOpen(true);document.getElementById('ab-prompt').focus();}
});
document.getElementById('ab-form').addEventListener('submit',e=>{e.preventDefault();abGenerate();});
document.getElementById('ab-prompt').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();abGenerate();}
});
document.getElementById('ab-ideas').addEventListener('click',e=>{
  const b=e.target.closest('[data-ab-idea]');
  if(b){document.getElementById('ab-prompt').value=b.dataset.abIdea;document.getElementById('ab-prompt').focus();}
});
document.getElementById('ab-result').addEventListener('change',e=>{
  const cb=e.target.closest('[data-ab-field]');
  if(cb&&abPlan){abPlan.columns[+cb.dataset.abField].field=cb.checked;abRender();}
});
document.getElementById('ab-result').addEventListener('input',e=>{
  if(e.target.id==='ab-name'&&abPlan)abPlan.name=e.target.value.trim()||'Novo modelo';
});
document.getElementById('ab-result').addEventListener('click',e=>{
  const b=e.target.closest('[data-ab-act]');
  if(!b||!abPlan)return;
  try{
    switch(b.dataset.abAct){
      case 'model':{
        const m=abCreateModel(abPlan);
        showToast(`Modelo "${m.name}" criado. Agora envie a planilha.`);
        document.getElementById('drop-zone').scrollIntoView({block:'center',behavior:'smooth'});
        break;
      }
      case 'open':{
        const m=abCreateModel(abPlan);
        wb=abBook(abPlan,true,false);
        sheetSource=null;updateSourceUi();
        document.getElementById('file-lbl').textContent=abFileName(abPlan,'-exemplo');
        document.getElementById('upload-screen').style.display='none';
        document.getElementById('dashboard-screen').style.display='flex';
        document.getElementById('dash-model-tag').textContent=m.name;
        activeSheetIdx=0;buildSheetList();loadSheet(0);
        showToast('Dados de exemplo gerados. Troque pela sua planilha quando quiser.');
        break;
      }
      case 'blank':XLSX.writeFile(abBook(abPlan,false),abFileName(abPlan,''));break;
      case 'sample':XLSX.writeFile(abBook(abPlan,true),abFileName(abPlan,'-exemplo'));break;
    }
  }catch(err){showToast(err.message||'Não deu certo. Tente de novo.');}
});
// ── Primeiro modelo: pop-up na primeira visita à Nova análise de quem não tem modelos ──
function firstModelKey(){return 'first-model-popup:'+(currentUser?currentUser.id:'');}
function firstModelAct(kind){
  firstModelClose();
  if(kind==='ai'){
    abSetOpen(true);
    document.getElementById('ab-box').scrollIntoView({block:'start',behavior:'smooth'});
    setTimeout(()=>document.getElementById('ab-prompt').focus(),250);
  }else if(kind==='sheet'){
    showCreateScreen();
  }
}
let fmLastFocus=null;
function firstModelOpen(){
  const m=document.getElementById('fm-modal');
  fmLastFocus=document.activeElement;
  m.hidden=false;
  try{localStorage.setItem(firstModelKey(),'1');}catch(e){}
  m.querySelector('.fm-opt').focus();
}
function firstModelClose(){
  const m=document.getElementById('fm-modal');
  if(m.hidden)return;
  m.hidden=true;
  if(fmLastFocus&&fmLastFocus.focus)try{fmLastFocus.focus();}catch(e){}
}
function firstModelCheck(){
  if(!currentUser||!modelsLoaded||MODELS.length)return;
  if(document.getElementById('upload-screen').style.display!=='flex')return;
  if(document.querySelector('.page-overlay:not([hidden])'))return; // outra tela por cima (ex.: Início)
  try{if(localStorage.getItem(firstModelKey()))return;}catch(e){}
  firstModelOpen();
}
document.getElementById('fm-modal').addEventListener('click',e=>{
  const b=e.target.closest('[data-fm]');
  if(b){firstModelAct(b.dataset.fm);return;}
  if(e.target.id==='fm-modal')firstModelClose(); // clique fora da caixa
});
document.getElementById('fm-modal').addEventListener('keydown',e=>{
  if(e.key==='Escape'){e.stopPropagation();firstModelClose();return;}
  if(e.key!=='Tab')return;
  // Mantém o foco dentro do pop-up
  const f=[...e.currentTarget.querySelectorAll('button')];
  const i=f.indexOf(document.activeElement);
  if(e.shiftKey&&i<=0){e.preventDefault();f[f.length-1].focus();}
  else if(!e.shiftKey&&i===f.length-1){e.preventDefault();f[0].focus();}
});
// Botões da grade vazia de modelos
document.getElementById('model-grid').addEventListener('click',e=>{
  const b=e.target.closest('[data-first-model]');
  if(b)firstModelAct(b.dataset.firstModel);
});
// ── Personalizar: painel lateral com as abas Painel e Apresentação ─────────────
// As mudanças do painel aparecem na hora atrás da gaveta; tudo fica guardado por modelo.
let lookTab='disp';
function lookDrawer(){
  let d=document.getElementById('look-drawer');
  if(d)return d;
  d=document.createElement('aside');
  d.id='look-drawer';d.className='look-drawer';d.hidden=true;
  d.setAttribute('role','dialog');d.setAttribute('aria-modal','false');d.setAttribute('aria-labelledby','lk-title');
  document.body.appendChild(d);
  d.addEventListener('click',lookClick);
  d.addEventListener('change',lookChange);
  d.addEventListener('input',e=>{if(e.target.matches('input[type=text][data-lk]'))lookChange(e);});
  d.addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();lookClose();}});
  return d;
}
function openLook(tab){
  if(!activeModel)return;
  ensureLook();
  lookTab=tab||lookTab;
  const d=lookDrawer();
  lookRender();
  d.hidden=false;
  document.body.classList.add('look-open');
  d.querySelector(`[data-lk-tab="${lookTab}"]`).focus();
}
function lookClose(){
  const d=document.getElementById('look-drawer');
  if(!d||d.hidden)return;
  d.hidden=true;
  document.body.classList.remove('look-open');
}
const lkSeg=(name,cur,opts)=>`<div class="seg lk-seg" role="group">${opts.map(([v,l])=>`<button type="button" class="seg-btn${String(cur)===String(v)?' on':''}" data-lk="${name}" data-v="${v}" aria-pressed="${String(cur)===String(v)}">${l}</button>`).join('')}</div>`;
const lkChk=(name,on,label,extra='')=>`<label class="lk-check"><input type="checkbox" data-lk="${name}"${extra}${on?' checked':''}><span>${label}</span></label>`;
function lookRender(){
  const d=lookDrawer();
  const vis=panelCfg.filter(p=>!p.hidden);
  const D=dispCfg,P=presCfg;
  const dispHtml=`
    <div class="lk-sec"><div class="lk-lbl">Seções do painel</div>
      <p class="lk-help">Marque o que aparece e use as setas para mudar a ordem.</p>
      <ol class="lk-order">${D.sections.map((s,i)=>`<li>
        ${lkChk('section',!D.hidden.includes(s),SECTION_NAMES[s],` data-s="${s}"`)}
        <span class="lk-move"><button type="button" data-lk-move="${i}" data-dir="-1" ${i===0?'disabled':''} aria-label="Subir ${SECTION_NAMES[s]}">↑</button><button type="button" data-lk-move="${i}" data-dir="1" ${i===D.sections.length-1?'disabled':''} aria-label="Descer ${SECTION_NAMES[s]}">↓</button></span>
      </li>`).join('')}</ol></div>
    <div class="lk-sec"><div class="lk-lbl">Quadros por linha</div>${lkSeg('cols',D.cols,[['auto','Auto'],[1,'1'],[2,'2'],[3,'3'],[4,'4']])}</div>
    <div class="lk-sec"><div class="lk-lbl">Densidade</div>${lkSeg('density',D.density,[['normal','Confortável'],['compact','Compacta']])}</div>
    <div class="lk-sec"><div class="lk-lbl">Valores nos quadros</div>${lkSeg('values',D.values,[['both','% e quantidade'],['pct','Só %'],['n','Só quantidade']])}</div>
    <div class="lk-sec"><div class="lk-lbl">Gráfico padrão dos quadros</div>${lkSeg('view',viewMode,Object.entries(VIEW_LABELS))}</div>
    <div class="lk-sec"><div class="lk-lbl">Animações</div>
      ${lkChk('dmascot',D.mascot!==false,'A Cápsula monta o painel ao abrir a planilha')}
      ${lkChk('danim',D.anim!==false,'Gráficos crescem ao aparecer')}
      <button type="button" class="ab-btn lk-replay" data-lk-replay>Ver a Cápsula montar agora</button></div>
    ${vis.length?`<div class="lk-sec"><div class="lk-lbl">Gráfico de cada quadro</div>
      <div class="lk-charts">${vis.map(p=>`<label class="lk-chart-row"><span class="cat-dot" style="background:${p.color}"></span><span class="lk-chart-name">${esc(p.title)}</span>
        <select class="tb-select" data-lk="chart" data-k="${esc(panelChartKey(p))}"><option value="">Padrão</option>${Object.entries(CHART_LABELS).map(([v,l])=>`<option value="${v}"${D.charts[panelChartKey(p)]===v?' selected':''}>${l}</option>`).join('')}</select></label>`).join('')}</div></div>`:''}`;
  const presHtml=`
    <div class="lk-sec"><label class="lk-lbl" for="lk-ptitle">Título da apresentação</label>
      <input type="text" class="lib-field" id="lk-ptitle" data-lk="ptitle" maxlength="80" placeholder="Ex.: Resultados do 3º trimestre" value="${esc(P.title)}">
      <label class="lk-lbl" for="lk-psub" style="margin-top:10px">Subtítulo</label>
      <input type="text" class="lib-field" id="lk-psub" data-lk="psub" maxlength="160" placeholder="Opcional" value="${esc(P.subtitle)}"></div>
    <div class="lk-sec"><div class="lk-lbl">Slides</div>
      ${lkChk('slide',P.slides.cover,'Abertura (visão geral)',' data-s="cover"')}
      ${lkChk('slide',P.slides.fields,'Um slide por quadro',' data-s="fields"')}
      ${lkChk('slide',P.slides.time,'Evolução no tempo',' data-s="time"')}
      ${lkChk('slide',P.slides.cross,'Cruzamento',' data-s="cross"')}
      ${lkChk('slide',P.slides.obs,'Análise automática',' data-s="obs"')}</div>
    ${vis.length&&P.slides.fields?`<div class="lk-sec"><div class="lk-lbl">Quadros na apresentação</div>${vis.map(p=>lkChk('pfield',!P.hiddenFields.includes(p.key||p.title),`<span class="cat-dot" style="background:${p.color}"></span>${esc(p.title)}`,` data-k="${esc(p.key||p.title)}"`)).join('')}</div>`:''}
    <div class="lk-sec"><div class="lk-lbl">Gráfico nos slides dos quadros</div>${lkSeg('pchart',P.chart,[['cards','Cards'],['bars','Barras'],['donut','Rosca']])}</div>
    <div class="lk-sec"><div class="lk-lbl">Categorias por slide</div>${lkSeg('per',P.perSlide,[[5,'5'],[8,'8'],[12,'12']])}</div>
    <div class="lk-sec"><div class="lk-lbl">Valores</div>${lkSeg('pvalues',P.values,[['both','% e quantidade'],['pct','Só %'],['n','Só quantidade']])}</div>
    <div class="lk-sec"><div class="lk-lbl">Tema</div>${lkSeg('theme',P.theme,[['','Como estiver'],['light','Claro'],['dark','Escuro']])}</div>
    <div class="lk-sec"><div class="lk-lbl">Cor de destaque</div>
      <div class="pe-swatches lk-sw"><button type="button" class="pe-sw lk-sw-none${P.accent?'':' on'}" data-lk="accent" data-v="" aria-label="Cor padrão">A</button>${SWATCH_COLORS.map(c=>`<button type="button" class="pe-sw${P.accent.toUpperCase()===c.toUpperCase()?' on':''}" data-lk="accent" data-v="${c}" style="background:${c}" aria-label="Cor ${c}"></button>`).join('')}</div></div>
    <div class="lk-sec"><div class="lk-lbl">Avanço automático</div>${lkSeg('auto',P.auto,[[0,'Desligado'],[5,'5 s'],[10,'10 s'],[20,'20 s']])}</div>
    <div class="lk-sec">${lkChk('logo',P.logo,'Mostrar o logotipo acredite.se')}${lkChk('mascot',P.mascot,'Mostrar a Cápsula (mascote)')}</div>
    ${P.mascot?`<div class="lk-sec"><div class="lk-lbl">Como a Cápsula apresenta</div>
      <div class="lk-styles">${Object.entries(MASCOT_STYLE_NAMES).map(([k,l])=>`<button type="button" class="lk-style${(P.mascotStyle||'carry')===k?' on':''}" data-lk="mstyle" data-v="${k}" aria-pressed="${(P.mascotStyle||'carry')===k}"><strong>${l}</strong><small>${MASCOT_STYLE_HELP[k]}</small></button>`).join('')}</div></div>`:''}`;
  d.innerHTML=`
    <div class="lk-head"><h2 id="lk-title">Personalizar</h2><span class="lk-model">Modelo ${esc(activeModel.name)}</span>
      <button type="button" class="lk-x" data-lk-close aria-label="Fechar">×</button></div>
    <div class="lk-tabs" role="tablist">
      <button type="button" role="tab" data-lk-tab="disp" aria-selected="${lookTab==='disp'}">Painel</button>
      <button type="button" role="tab" data-lk-tab="pres" aria-selected="${lookTab==='pres'}">Apresentação</button>
    </div>
    <div class="lk-body">${lookTab==='disp'?dispHtml:presHtml}</div>
    <div class="lk-foot">
      <button type="button" class="exp-cancel" data-lk-reset>Voltar ao padrão</button>
      <button type="button" class="lib-primary" data-lk-present>Apresentar agora</button>
    </div>`;
}
function lookApply(){saveLook();render();}
function lookClick(e){
  const t=e.target;
  if(t.closest('[data-lk-close]')){lookClose();return;}
  const tab=t.closest('[data-lk-tab]');
  if(tab){lookTab=tab.dataset.lkTab;lookRender();lookDrawer().querySelector(`[data-lk-tab="${lookTab}"]`).focus();return;}
  if(t.closest('[data-lk-present]')){lookClose();startPresentation();return;}
  if(t.closest('[data-lk-replay]')){
    if(dispCfg.mascot===false){showToast('Ligue “A Cápsula monta o painel” primeiro.');return;}
    lookClose();window.scrollTo({top:0});render();dashMascotRun();return;
  }
  if(t.closest('[data-lk-reset]')){
    if(lookTab==='disp')dispCfg=structuredClone(DISP_DEFAULT);else presCfg=structuredClone(PRES_DEFAULT);
    lookApply();lookRender();showToast(lookTab==='disp'?'Painel voltou ao padrão.':'Apresentação voltou ao padrão.');return;
  }
  const mv=t.closest('[data-lk-move]');
  if(mv){
    const i=+mv.dataset.lkMove,j=i+(+mv.dataset.dir),s=dispCfg.sections;
    [s[i],s[j]]=[s[j],s[i]];
    lookApply();lookRender();lookDrawer().querySelector(`[data-lk-move="${j}"][data-dir="${mv.dataset.dir}"]`)?.focus();return;
  }
  const b=t.closest('button[data-lk]');
  if(!b)return;
  const v=b.dataset.v,k=b.dataset.lk;
  if(k==='cols')dispCfg.cols=v==='auto'?'auto':+v;
  else if(k==='density')dispCfg.density=v;
  else if(k==='values')dispCfg.values=v;
  else if(k==='view'){viewMode=v;try{localStorage.setItem('acredite.view',v);}catch(er){}}
  else if(k==='pchart')presCfg.chart=v;
  else if(k==='per')presCfg.perSlide=+v;
  else if(k==='pvalues')presCfg.values=v;
  else if(k==='theme')presCfg.theme=v;
  else if(k==='accent')presCfg.accent=v;
  else if(k==='auto')presCfg.auto=+v;
  else if(k==='mstyle')presCfg.mascotStyle=v;
  lookApply();lookRender();
  lookDrawer().querySelector(`button[data-lk="${k}"][data-v="${v}"]`)?.focus();
}
function lookChange(e){
  const t=e.target,k=t.dataset.lk;
  if(!k)return;
  if(k==='section'){
    const s=t.dataset.s;
    dispCfg.hidden=t.checked?dispCfg.hidden.filter(x=>x!==s):[...dispCfg.hidden,s];
  }else if(k==='chart'){
    if(t.value)dispCfg.charts[t.dataset.k]=t.value;else delete dispCfg.charts[t.dataset.k];
  }else if(k==='slide'){presCfg.slides[t.dataset.s]=t.checked;}
  else if(k==='pfield'){
    const f=t.dataset.k;
    presCfg.hiddenFields=t.checked?presCfg.hiddenFields.filter(x=>x!==f):[...presCfg.hiddenFields,f];
  }
  else if(k==='dmascot')dispCfg.mascot=t.checked;
  else if(k==='danim')dispCfg.anim=t.checked;
  else if(k==='logo')presCfg.logo=t.checked;
  else if(k==='mascot'){presCfg.mascot=t.checked;saveLook();lookRender();return;} // mostra/esconde os estilos
  else if(k==='ptitle')presCfg.title=t.value.slice(0,80);
  else if(k==='psub')presCfg.subtitle=t.value.slice(0,160);
  saveLook();
  // Texto digitado não redesenha a gaveta (perderia o cursor)
  if(k==='ptitle'||k==='psub')return;
  if(lookTab==='disp')render();
  if(k==='slide')lookRender(); // mostra ou esconde a lista de quadros
}
// Fecha a gaveta quando a análise some (outra tela abriu)
new MutationObserver(()=>{if(document.getElementById('dashboard-screen').style.display!=='flex')lookClose();})
  .observe(document.getElementById('dashboard-screen'),{attributes:true,attributeFilter:['style']});
// ── Animações da Cápsula ──────────────────────────────────────────
// capsulePlay(el, nome) toca uma animação no corpo da Cápsula (el) e devolve uma promessa que
// termina junto com ela. Comemorar solta confete; cochilar solta "z". Respeita "reduzir movimento".
const CAP_ANIMS={
  wave:{label:'Acenar',ms:1300},dance:{label:'Dançar',ms:1700},spin:{label:'Girar',ms:900},
  celebrate:{label:'Comemorar',ms:1300},jump:{label:'Pular',ms:700},sleep:{label:'Cochilar',ms:3600},
  nod:{label:'Concordar',ms:900},shake:{label:'Discordar',ms:700},
};
const CAP_CONFETTI=['#7C3AED','#2563EB','#059669','#F59E0B','#EC4899','#06B6D4','#DC2626'];
const capReduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
function capsulePlay(el,name){
  const a=CAP_ANIMS[name];
  if(!el||!a||capReduced())return Promise.resolve();
  Object.keys(CAP_ANIMS).forEach(k=>el.classList.remove('cap-'+k));
  void el.offsetWidth; // reinicia a animação se a mesma for pedida de novo
  el.classList.add('cap-'+name);
  const host=el.parentElement;
  if(host&&getComputedStyle(host).position==='static')host.style.position='relative';
  if(name==='celebrate'&&host)capBurst(host,el,'confetti',16);
  if(name==='sleep'&&host)capBurst(host,el,'zzz',3);
  return new Promise(res=>setTimeout(()=>{el.classList.remove('cap-'+name);res();},a.ms/(typeof mascotSpeed==='function'?Math.max(.5,mascotSpeed()):1)));
}
// Partículas em volta da Cápsula: confete colorido ou "z" de sono subindo
function capBurst(host,el,kind,n){
  // Ponto de partida: topo da própria Cápsula (centro para confete, canto direito para o sono)
  const hr=host.getBoundingClientRect(),er=el.getBoundingClientRect();
  const ox=er.left-hr.left+host.scrollLeft+(kind==='zzz'?er.width*.85:er.width/2);
  const oy=er.top-hr.top+host.scrollTop+er.height*(kind==='zzz'?.12:.3);
  for(let i=0;i<n;i++){
    const p=document.createElement('span');
    p.className=kind==='zzz'?'cap-z':'cap-confetti';
    p.setAttribute('aria-hidden','true');
    if(kind==='zzz'){
      p.textContent='z';
      p.style.animationDelay=(i*.9)+'s';
      p.style.fontSize=(10+i*3)+'px';
    }else{
      const ang=-Math.PI/2+(Math.random()-.5)*Math.PI*1.3,dist=40+Math.random()*50;
      p.style.setProperty('--dx',(Math.cos(ang)*dist).toFixed(0)+'px');
      p.style.setProperty('--dy',(Math.sin(ang)*dist).toFixed(0)+'px');
      p.style.setProperty('--r',(Math.random()*720-360).toFixed(0)+'deg');
      p.style.background=CAP_CONFETTI[i%CAP_CONFETTI.length];
      p.style.animationDelay=(Math.random()*.12).toFixed(2)+'s';
    }
    p.style.left=ox+'px';p.style.top=oy+'px';
    host.appendChild(p);
    setTimeout(()=>p.remove(),kind==='zzz'?3600:1400);
  }
}
const capPick=list=>list[Math.floor(Math.random()*list.length)];

// Cápsula do Início cochila depois de 40 s sem ninguém mexer na tela (acorda com qualquer toque)
(function homeNap(){
  let t=null;
  const body=()=>document.getElementById('home-pill-body');
  const arm=()=>{
    clearTimeout(t);
    const b=body();
    if(b)b.classList.remove('cap-sleep');
    t=setTimeout(function nap(){
      const home=document.getElementById('home-page');
      if(home&&!home.hidden&&!document.hidden)capsulePlay(body(),'sleep');
      t=setTimeout(nap,40000);
    },40000);
  };
  ['pointerdown','keydown','wheel'].forEach(ev=>addEventListener(ev,arm,{passive:true}));
  arm();
})();
// ── Jeitos de a Cápsula apresentar um slide ───────────────────────
// Cada estilo recebe os blocos (roots, na ordem de leitura) e os grupos de cada um, já invisíveis,
// e devolve true quando termina. Se algo interromper (slide trocou), devolve false e tudo aparece.
const MASCOT_STYLE_NAMES={carry:'Carregar',point:'Apresentadora',draw:'Desenhar',drop:'Chuva',spotlight:'Holofote',mix:'Misturar'};
const MASCOT_STYLE_HELP={
  carry:'Leva cada bloco até o lugar e pula no gráfico.',
  point:'Para ao lado de cada bloco e comenta o número num balão.',
  draw:'Anda por cima do bloco e ele surge atrás dela.',
  drop:'Os blocos caem do alto e quicam no lugar.',
  spotlight:'A tela escurece e um foco de luz segue a Cápsula.',
  mix:'Um estilo diferente a cada slide.',
};
// Anda até um ponto (o tempo depende da distância, entre 450 e 1000 ms)
async function mascotWalk(c,from,to){
  const d=Math.hypot(to.x-from.x,to.y-from.y),ms=Math.max(450,Math.min(1000,d*1.6));
  c.body.classList.add('walk');
  const a=c.m.animate([{transform:c.at(from)},{transform:c.at(to)}],{duration:ms*c.speed,easing:'cubic-bezier(.4,0,.2,1)',fill:'forwards'});
  await c.wait(ms);
  a.cancel();c.m.style.transform=c.at(to);c.body.classList.remove('walk');
  return to;
}
const mascotShow=(group)=>group.forEach(it=>{if(it.node){it.node.style.opacity='1';}});
// Texto curto de um bloco para o balão da apresentadora ("36,9% · Produção")
function mascotLabel(node){
  const lines=(node.innerText||'').split('\n').map(s=>s.trim()).filter(Boolean);
  const num=lines.find(s=>/\d/.test(s)&&s.length<=14);
  // A linha logo depois do número é a categoria ("Produção"); senão, o primeiro texto curto
  const after=num?lines[lines.indexOf(num)+1]:'';
  const word=after&&!/^\d/.test(after)&&after.length<=28?after:lines.find(s=>s!==num&&!/^\d/.test(s)&&s.length<=28);
  return [num,word].filter(Boolean).join(' · ').slice(0,40)||'Olha isso!';
}
function mascotSay(c,text){
  const b=document.createElement('div');
  b.className='mascot-say';b.textContent=text;
  c.m.appendChild(b);
  return ()=>b.remove();
}
const MASCOT_STYLES={
  // Apresentadora: para ao lado de cada bloco, ele aparece com destaque e ela comenta num balão
  async point(c){
    let cur={x:-IG_M.w-20,y:c.h*.72};c.m.style.transform=c.at(cur);
    for(let k=0;k<c.roots.length;k++){
      if(!c.alive())return false;
      cur=await mascotWalk(c,cur,mascotDropSpot(c.roots[k].box));
      if(!c.alive())return false;
      capsulePlay(c.body,'nod');
      c.groups[k].forEach(it=>{if(!it.node)return;it.node.style.opacity='1';
        it.node.animate([{opacity:0,transform:'scale(.9)'},{opacity:1,transform:'scale(1.04)',offset:.7},{opacity:1,transform:'none'}],{duration:480*c.speed,easing:'ease-out'});});
      const root=c.roots[k].node;
      if(root){root.classList.add('mascot-spot');setTimeout(()=>root.classList.remove('mascot-spot'),1300*c.speed);}
      const hide=mascotSay(c,root?mascotLabel(root):'');
      await c.wait(1400);
      hide();
    }
    return true;
  },
  // Desenhar: anda por cima do bloco, da esquerda para a direita, e ele vai surgindo atrás dela
  async draw(c){
    let cur={x:-IG_M.w-20,y:c.h*.72};c.m.style.transform=c.at(cur);
    for(let k=0;k<c.roots.length;k++){
      if(!c.alive())return false;
      const b=c.roots[k].box,y=Math.max(0,b.y-IG_M.h+10);
      cur=await mascotWalk(c,cur,{x:b.x-IG_M.w/2,y});
      if(!c.alive())return false;
      const end={x:b.x+b.w-IG_M.w/2,y},ms=Math.max(700,Math.min(1600,b.w*2));
      c.groups[k].forEach(it=>{if(!it.node)return;it.node.style.opacity='1';
        it.node.animate([{clipPath:'inset(0 100% 0 0)'},{clipPath:'inset(0 0 0 0)'}],{duration:ms*c.speed,easing:'linear',fill:'backwards'});});
      c.body.classList.add('walk');
      const a=c.m.animate([{transform:c.at(cur)},{transform:c.at(end)}],{duration:ms*c.speed,easing:'linear',fill:'forwards'});
      await c.wait(ms);
      a.cancel();c.m.style.transform=c.at(end);c.body.classList.remove('walk');cur=end;
      if(!c.alive())return false;
      await capsulePlay(c.body,'jump');
    }
    return true;
  },
  // Chuva: cada bloco cai do alto e quica no lugar; a Cápsula espera ao lado e reage
  async drop(c){
    let cur={x:-IG_M.w-20,y:c.h*.72};c.m.style.transform=c.at(cur);
    for(let k=0;k<c.roots.length;k++){
      if(!c.alive())return false;
      const b=c.roots[k].box;
      cur=await mascotWalk(c,cur,mascotDropSpot(b));
      if(!c.alive())return false;
      const fall=-(b.y+b.h+40);
      c.groups[k].forEach(it=>{if(!it.node)return;it.node.style.opacity='1';
        it.node.animate([{transform:`translateY(${fall}px)`},{transform:'translateY(0)',offset:.6},{transform:'translateY(-14px)',offset:.75},{transform:'translateY(0)',offset:.88},{transform:'translateY(-4px)',offset:.94},{transform:'translateY(0)'}],{duration:900*c.speed,easing:'ease-in',fill:'backwards'});});
      await c.wait(560);
      if(!c.alive())return false;
      await capsulePlay(c.body,k===c.roots.length-1?'celebrate':'jump');
    }
    return true;
  },
  // Holofote: a tela escurece e um foco de luz segue a Cápsula de bloco em bloco
  async spotlight(c){
    c.groups.forEach(mascotShow);
    const dark=document.createElement('div');
    dark.className='mascot-dark';
    c.host.appendChild(dark);
    const setSpot=(x,y,r)=>{dark.style.setProperty('--sx',x+'px');dark.style.setProperty('--sy',y+'px');dark.style.setProperty('--sr',r+'px');};
    let spot={x:-80,y:c.h*.72,r:40};setSpot(spot.x,spot.y,spot.r);
    // Move o foco suavemente (sem @property: interpola no JavaScript)
    const tween=(to,ms)=>new Promise(res=>{
      const from={...spot},t0=performance.now(),dur=ms*c.speed;
      const step=now=>{
        if(!c.alive()){res();return;}
        const t=Math.min(1,(now-t0)/dur),e=t<.5?2*t*t:1-Math.pow(-2*t+2,2)/2;
        spot={x:from.x+(to.x-from.x)*e,y:from.y+(to.y-from.y)*e,r:from.r+(to.r-from.r)*e};
        setSpot(spot.x,spot.y,spot.r);
        t<1?requestAnimationFrame(step):res();
      };
      requestAnimationFrame(step);
    });
    let cur={x:-IG_M.w-20,y:c.h*.72};c.m.style.transform=c.at(cur);
    try{
      for(let k=0;k<c.roots.length;k++){
        if(!c.alive())return false;
        const b=c.roots[k].box,pe=mascotDropSpot(b);
        const target={x:b.x+b.w/2,y:b.y+b.h/2,r:Math.max(b.w,b.h)/2+26};
        await Promise.all([mascotWalk(c,cur,pe),tween(target,800)]);
        cur=pe;
        if(!c.alive())return false;
        capsulePlay(c.body,'nod');
        await c.wait(1100);
      }
      // Acende a luz de novo
      await tween({x:c.w/2,y:c.h/2,r:Math.hypot(c.w,c.h)},700);
      return true;
    }finally{dark.remove();}
  },
};