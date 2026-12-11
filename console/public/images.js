import {IMAGE_LIMITS} from './message-content.js';
let database;
function db(){database??=new Promise((resolve,reject)=>{const r=indexedDB.open('ticket-agent-images',1);r.onupgradeneeded=()=>r.result.createObjectStore('images',{keyPath:'id'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>{database=null;reject(new Error('无法保存图片，请允许本站使用浏览器存储'));};});return database;}
async function transaction(mode,action){const database=await db();return new Promise((resolve,reject)=>{const tx=database.transaction('images',mode),request=action(tx.objectStore('images'));tx.oncomplete=()=>resolve(request.result);tx.onerror=()=>reject(new Error('图片存储失败，请清理本站存储或减少图片'));tx.onabort=()=>reject(new Error('图片存储失败'));});}
const cache=new Map();
export const getImage=id=>{if(!cache.has(id)){if(cache.size>=24)cache.delete(cache.keys().next().value);cache.set(id,transaction('readonly',store=>store.get(id)).catch(error=>{cache.delete(id);throw error;}));}return cache.get(id);};
export function imageRefs(images){return images.map(({id,name,mime,size,width,height})=>({id,name,mime,size,width,height}));}
export async function loadImages(refs=[]){const images=await Promise.all(refs.map(r=>getImage(r.id)));if(images.some(i=>!i))throw new Error('部分图片已从浏览器存储中丢失，请重新上传后再发送');return images;}
export async function collectImages(value){const ids=new Set();const visit=v=>{if(!v||typeof v!=='object')return;if(Array.isArray(v.images))for(const image of v.images)if(typeof image.id==='string')ids.add(image.id);for(const [k,item]of Object.entries(v))if(k!=='images')visit(item);};visit(value);return loadImages([...ids].map(id=>({id})));}
async function optimize(file){
  if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('仅支持 PNG、JPEG、WebP 图片；其他文件请先转为图片');
  if(file.size>IMAGE_LIMITS.sourceBytes)throw new Error('单张原图最多10MB，请选择更小的图片');
  let image;try{image=await createImageBitmap(file);}catch{throw new Error('图片损坏或无法读取，请换一张图片');}
  try{
    if(image.width*image.height>40000000)throw new Error('图片分辨率过大，请先裁剪后上传');
    let scale=Math.min(1,IMAGE_LIMITS.maxEdge/Math.max(image.width,image.height));
    const canvas=document.createElement('canvas');let blob;
    for(let pass=0;pass<5;pass++){
      canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
      const mime=pass===0&&file.type==='image/png'?'image/png':'image/jpeg';blob=await new Promise(resolve=>canvas.toBlob(resolve,mime,.9));if(blob&&blob.size<=IMAGE_LIMITS.perImageBytes)break;scale*=.75;
    }
    if(!blob||blob.size>IMAGE_LIMITS.perImageBytes)throw new Error('图片过大，压缩后仍无法发送，请先裁剪');
    const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('读取图片失败'));reader.readAsDataURL(blob);});
    return {id:crypto.randomUUID(),name:(file.name||'粘贴图片').slice(0,120),mime:blob.type,size:blob.size,width:canvas.width,height:canvas.height,dataUrl};
  }finally{image.close();}
}
function element(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;}
export function createImageComposer(root,textarea,notify,changed,{maxImages=IMAGE_LIMITS.perMessage}={}){
  if(!Number.isInteger(maxImages)||maxImages<1||maxImages>IMAGE_LIMITS.perMessage)throw new Error('图片数量配置无效');
  let refs=[],pending=0,disabled=false,queue=Promise.resolve(),generation=0;
  root.classList.add('image-target');
  const bar=element('div','image-bar'),upload=element('button','image-upload','＋ 图片'),hint=element('span','',`支持粘贴 / 拖拽 · 最多${maxImages}张`),input=element('input'),previews=element('div','image-previews');upload.type='button';upload.setAttribute('aria-label','上传图片');input.type='file';input.accept='image/png,image/jpeg,image/webp';input.multiple=maxImages>1;input.hidden=true;previews.hidden=true;bar.append(upload,hint,input);const bottom=root.querySelector('.composer-bottom');root.insertBefore(previews,bottom);root.insertBefore(bar,bottom);
  function update(){upload.disabled=disabled||pending>0;input.disabled=disabled||pending>0;hint.textContent=pending?'正在处理图片…':`支持粘贴 / 拖拽 · 最多${maxImages}张`;previews.hidden=!refs.length;previews.replaceChildren();const current=++generation;
    for(const ref of refs){const card=element('div','image-card'),img=element('img'),remove=element('button','image-remove','×'),caption=element('span','',ref.name);img.alt=ref.name;remove.type='button';remove.disabled=disabled||pending>0;remove.setAttribute('aria-label','删除图片 '+ref.name);remove.onclick=()=>{refs=refs.filter(r=>r.id!==ref.id);update();changed();};card.append(img,caption,remove);previews.append(card);getImage(ref.id).then(record=>{if(current===generation){if(record)img.src=record.dataUrl;else img.alt='图片已丢失，请重新上传';}}).catch(()=>{img.alt='无法读取图片';});}
  }
  async function addFiles(files){if(disabled)return;const list=Array.from(files);if(!list.length)return;pending++;update();changed();queue=queue.then(async()=>{for(const file of list){if(refs.length>=maxImages){notify(`每条消息最多${maxImages}张图片，请先删除多余图片`);break;}try{const record=await optimize(file);await transaction('readwrite',store=>store.put(record));refs.push(imageRefs([record])[0]);}catch(error){notify(error.message);}}}).finally(()=>{pending--;update();changed();});return queue;}
  upload.onclick=()=>input.click();input.onchange=()=>{addFiles(input.files);input.value='';};
  root.addEventListener('paste',event=>{if(disabled)return;const files=Array.from(event.clipboardData?.items||[]).filter(i=>i.kind==='file').map(i=>i.getAsFile()).filter(Boolean);if(!files.length)return;event.preventDefault();const text=event.clipboardData.getData('text/plain');if(text)textarea.setRangeText(text,textarea.selectionStart,textarea.selectionEnd,'end');addFiles(files);});
  const hasFiles=e=>Array.from(e.dataTransfer?.types||[]).includes('Files');
  root.addEventListener('dragover',event=>{if(!hasFiles(event))return;event.preventDefault();if(!disabled){root.classList.add('image-dragover');event.dataTransfer.dropEffect='copy';}});
  root.addEventListener('dragleave',event=>{if(!root.contains(event.relatedTarget))root.classList.remove('image-dragover');});
  root.addEventListener('drop',event=>{if(!hasFiles(event))return;event.preventDefault();event.stopPropagation();root.classList.remove('image-dragover');if(!disabled)addFiles(event.dataTransfer.files);});update();
  return {get refs(){return refs;},get pending(){return pending>0;},getRecords:()=>loadImages(refs),setImages(images=[]){refs=imageRefs(images).slice(0,maxImages);update();},clear(){refs=[];update();},setDisabled(value){if(disabled!==value){disabled=value;update();}}};
}
