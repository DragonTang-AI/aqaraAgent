import * as THREE from 'three';
import type { HouseSpec, Wall, Room } from './types';
import { loadSpec } from './types';
import { CATALOG, type CatalogItem } from './catalog';

const spec = loadSpec();
const stage = document.getElementById('stage')!;
const c2d = document.getElementById('c2d') as HTMLCanvasElement;
const info = document.getElementById('info')!;
const roomsEl = document.getElementById('rooms')!;
const furnsEl = document.getElementById('furns')!;
let view: '2d' | '3d' = '2d';
let selected: string | null = null;

const catMap = new Map<string, CatalogItem>();
CATALOG.forEach(g => g.items.forEach(it => catMap.set(it.key, it)));

if (!spec) {
  info.textContent = '未找到 HouseSpec：请在页面注入 window.__PRESET__ 或 window.__AQARA_SPEC__';
}

const nameEl = document.getElementById('specName')!;
if (spec) nameEl.textContent = `${spec.name || '未命名'} · ${spec.walls?.length || 0} 墙 · ${spec.rooms?.length || 0} 房间`;

// ---------- 2D ----------
function bounds(): { minX:number; minY:number; maxX:number; maxY:number } {
  let minX=1e9,minY=1e9,maxX=-1e9,maxY=-1e9;
  (spec?.walls||[]).forEach(w=>{
    [w.a,w.b].forEach(p=>{ minX=Math.min(minX,p[0]); maxX=Math.max(maxX,p[0]); minY=Math.min(minY,p[1]); maxY=Math.max(maxY,p[1]); });
  });
  if (minX>maxX) { minX=0;minY=0;maxX=1000;maxY=1000; }
  return {minX,minY,maxX,maxY};
}

function draw2D() {
  if (!spec) return;
  const dpr = window.devicePixelRatio||1;
  const W = stage.clientWidth, H = stage.clientHeight;
  c2d.width = W*dpr; c2d.height = H*dpr;
  c2d.style.width = W+'px'; c2d.style.height = H+'px';
  const ctx = c2d.getContext('2d')!;
  ctx.scale(dpr,dpr);
  ctx.clearRect(0,0,W,H);
  const b = bounds();
  const pad = 40;
  const sx = (W-pad*2)/Math.max(1,(b.maxX-b.minX));
  const sy = (H-pad*2)/Math.max(1,(b.maxY-b.minY));
  const s = Math.min(sx,sy);
  const tx = (x:number)=>pad+(x-b.minX)*s;
  const ty = (y:number)=>pad+(y-b.minY)*s;

  // 房间色块 + 标签
  (spec.rooms||[]).forEach((r,i)=>{
    ctx.fillStyle = i%2? '#faf7f0':'#f4f7fa';
    ctx.fillRect(tx(r.at[0]-600),ty(r.at[1]-600),1200*s,1200*s);
    ctx.fillStyle = selected===('room-'+i)? '#1a73e8':'#555';
    ctx.font='12px sans-serif';
    ctx.fillText(r.name, tx(r.at[0])-20, ty(r.at[1]));
  });
  // 墙
  spec.walls.forEach((w,wi)=>{
    const x1=tx(w.a[0]),y1=ty(w.a[1]),x2=tx(w.b[0]),y2=ty(w.b[1]);
    ctx.strokeStyle = selected===('wall-'+wi)? '#1a73e8' : (w.bearing? '#333':'#666');
    ctx.lineWidth = Math.max(3, w.t*s);
    ctx.lineCap='square';
    ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.stroke();
    // 洞口标记
    (w.openings||[]).forEach(o=>{
      const t=(o.from+o.to)/2;
      const len=Math.max(6,(o.to-o.from)*s);
      const dx=x2-x1,dy=y2-y1, L=Math.hypot(dx,dy)||1;
      const mx=x1+dx*(t/ (Math.hypot(w.b[0]-w.a[0],w.b[1]-w.a[1])||1));
      const my=y1+dy*(t/ (Math.hypot(w.b[0]-w.a[0],w.b[1]-w.a[1])||1));
      ctx.strokeStyle='#fff'; ctx.lineWidth=Math.max(2,w.t*s*0.5);
      ctx.beginPath();
      ctx.moveTo(mx-dy/L*len/2,my+dx/L*len/2);
      ctx.lineTo(mx+dy/L*len/2,my-dx/L*len/2);
      ctx.stroke();
    });
  });
  // 家具矩形
  (spec.furniture||[]).forEach((f,i)=>{
    const item=catMap.get(f.key);
    if(!item) return;
    const w=item.w*s, h=item.d*s;
    ctx.fillStyle = selected===('furn-'+i)? '#1a73e8' : (item.color||'#ccc');
    ctx.globalAlpha = selected===('furn-'+i)? 0.9:0.65;
    ctx.fillRect(tx(f.at[0])-w/2,ty(f.at[1])-h/2,w,h);
    ctx.globalAlpha=1;
  });
}

// ---------- 3D ----------
let renderer: THREE.WebGLRenderer|null=null, scene: THREE.Scene|null=null, camera: THREE.PerspectiveCamera|null=null;
let threeReady=false;
const meshes: THREE.Object3D[]=[];
function init3D() {
  if (threeReady) return;
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf7f7f7);
  camera = new THREE.PerspectiveCamera(50, stage.clientWidth/stage.clientHeight, 1, 100000);
  const b=bounds();
  const cx=(b.minX+b.maxX)/2/1000, cz=(b.minY+b.maxY)/2/1000;
  camera.position.set(cx+8, 9, cz+9);
  camera.lookAt(cx,0,cz);
  renderer = new THREE.WebGLRenderer({antialias:true});
  renderer.setPixelRatio(window.devicePixelRatio||1);
  renderer.setSize(stage.clientWidth,stage.clientHeight);
  renderer.domElement.style.display='none';
  stage.appendChild(renderer.domElement);
  scene.add(new THREE.HemisphereLight(0xffffff,0xcccccc,2));
  const dir=new THREE.DirectionalLight(0xffffff,1.2); dir.position.set(5,10,7); scene.add(dir);
  // floor
  const fl=new THREE.Mesh(new THREE.PlaneGeometry((b.maxX-b.minX)/1000+2,(b.maxY-b.minY)/1000+2),new THREE.MeshBasicMaterial({color:0xeeeeee}));
  fl.rotation.x=-Math.PI/2; fl.position.set(cx,-0.01,cz); scene.add(fl);
  // walls
  (spec?.walls||[]).forEach((w,wi)=>{
    const len=Math.hypot(w.b[0]-w.a[0],w.b[1]-w.a[1])/1000;
    const h=(spec?.height||2800)/1000;
    const box=new THREE.Mesh(new THREE.BoxGeometry(len,h,w.t/1000),new THREE.MeshStandardMaterial({color:w.bearing?0x777777:0xaaaaaa}));
    box.position.set((w.a[0]+w.b[0])/2/1000,h/2,(w.a[1]+w.b[1])/2/1000);
    box.rotation.y=-Math.atan2(w.b[1]-w.a[1],w.b[0]-w.a[0]);
    box.userData.sel='wall-'+wi;
    scene!.add(box); meshes.push(box);
  });
  // furniture from catalog
  (spec?.furniture||[]).forEach((f,i)=>{
    const item=catMap.get(f.key); if(!item) return;
    const h=item.h/1000, hh=item.z?item.z/1000:h/2;
    const box=new THREE.Mesh(new THREE.BoxGeometry(item.w/1000,h,item.d/1000),new THREE.MeshStandardMaterial({color:item.color||'#ccc'}));
    box.position.set(f.at[0]/1000,hh,f.at[1]/1000);
    box.rotation.y=(f.rot||0)*Math.PI/180;
    box.userData.sel='furn-'+i;
    scene!.add(box); meshes.push(box);
  });
  threeReady=true;
}

function render3D() {
  init3D();
  if(!renderer||!scene||!camera) return;
  c2d.style.display='none';
  renderer.domElement.style.display='block';
  renderer.setSize(stage.clientWidth,stage.clientHeight);
  camera.aspect=stage.clientWidth/stage.clientHeight; camera.updateProjectionMatrix();
  renderer.render(scene,camera);
}

function draw(){ if(view==='2d'){ if(renderer)renderer.domElement.style.display='none'; c2d.style.display='block'; draw2D(); } else render3D(); }

// ---------- selection ----------
function select(key:string, label:string) {
  selected=key;
  info.textContent=label;
  meshes.forEach(m=>{
    const mat=m as THREE.Mesh;
    if((mat.material as THREE.MeshStandardMaterial).emissive){
      (mat.material as THREE.MeshStandardMaterial).emissive.setHex(m.userData.sel===key?0x224466:0x000000);
    }
  });
  document.querySelectorAll('.room,.furn').forEach(e=>e.classList.toggle('sel',(e as HTMLElement).dataset.key===key));
  draw();
}

function buildLists(){
  if(!spec) return;
  roomsEl.innerHTML=(spec.rooms||[]).map((r,i)=>`<div class="room" data-key="room-${i}">${r.name}${r.area?' · '+r.area+'㎡':''}</div>`).join('')||'<div class="muted">无</div>';
  furnsEl.innerHTML=(spec.furniture||[]).map((f,i)=>{const it=catMap.get(f.key);return `<div class="furn" data-key="furn-${i}">${it?.name||f.key}</div>`;}).join('')||'<div class="muted">无</div>';
  document.querySelectorAll('.room,.furn').forEach(e=>e.addEventListener('click',()=>{
    const k=(e as HTMLElement).dataset.key!;
    const i=Number(k.split('-')[1]);
    if(k.startsWith('room-')){const r=spec!.rooms![i];select(k,`房间：${r.name}${r.area?' · '+r.area+'㎡':''}`);}
    else {const f=spec!.furniture![i];const it=catMap.get(f.key);select(k,`家具：${it?.name||f.key} (${it?.w||'?'}×${it?.d||'?'}mm)`);}
  }));
}

document.getElementById('v2d')!.addEventListener('click',e=>{view='2d';(e.target as HTMLElement).classList.add('on');document.getElementById('v3d')!.classList.remove('on');draw();});
document.getElementById('v3d')!.addEventListener('click',e=>{view='3d';(e.target as HTMLElement).classList.add('on');document.getElementById('v2d')!.classList.remove('on');draw();});
window.addEventListener('resize',draw);
buildLists();
draw();
