import {normalizeTheme,themeReferences,PRESETS} from '../shared/theme-schema.mjs';
import {SECTION_TYPES} from '../shared/page-schema.mjs';
import {resolvePageSections} from './pages.mjs';
import {HttpError} from './auth.mjs';
import {autofillThemeImages} from './shopify-import.mjs';
import {renderPage,scriptBundle} from './liquid.mjs';
import {PUBLIC_CLOUD} from './media-urls.mjs';
import {unsupportedLink} from '../shared/routes.mjs';
import {LISTED as LISTED_RULE} from './storefront.mjs';
import {templateFor,SITE_PAGES,SECTION_SCHEMAS} from '../shared/page-templates.mjs';
// Online Store themes. One theme can be live; the rest are the theme library. As in Shopify, saving
// the live theme changes the storefront immediately; staff duplicate it to work on a private copy.
// Writes lock the row and check an integer revision so two editors cannot overwrite each other.
const bad=message=>{throw new HttpError(400,message);};
const key=value=>{const s=String(value);if(!/^[1-9]\d{0,17}$/.test(s))bad('Invalid ID');return s;};
const MAX_THEMES=20;
const shape=t=>({...t,id:String(t.id)});
const audit=(db,actor,action,id)=>db.query("INSERT INTO audit_events(actor,action,entity,entity_id) VALUES ($1,$2,'themes',$3)",[actor,action,id]);
const liveLock=db=>db.query('SELECT pg_advisory_xact_lock(7348305)');
function content(value){try{return normalizeTheme(value);}catch(e){if(e.validation)bad(e.message);throw e;}}
function name(value){const n=String(value??'').trim();if(!n||n.length>60)bad('Theme name must be 1–60 characters');return n;}
function object(input,allowed){if(!input||typeof input!=='object'||Array.isArray(input))bad('Object required');if(Object.keys(input).some(k=>!allowed.includes(k)))bad('Unknown field');}
// References live inside JSON, so check them explicitly: ready media and existing collections/products.
async function checkReferences(db,theme){
 const refs=themeReferences(theme);
 const missing=async(sql,ids)=>ids.size?ids.size-(await db.query(sql,[[...ids]])).rows.length:0;
 if(await missing("SELECT id FROM media WHERE state='ready' AND id = ANY($1::bigint[])",refs.media))bad('Choose verified ready images for every section');
 if(await missing('SELECT id FROM collections WHERE id = ANY($1::bigint[])',refs.collections))bad('A section uses a collection that does not exist');
 if(await missing('SELECT id FROM products WHERE id = ANY($1::bigint[])',refs.products))bad('A section uses a product that does not exist');
}
async function locked(db,id,revision){
 const theme=(await db.query('SELECT * FROM themes WHERE id=$1 AND NOT archived FOR UPDATE',[key(id)])).rows[0];if(!theme)throw new HttpError(404,'Theme not found');
 if(revision!==theme.revision)throw new HttpError(409,'Changed by another staff member. Reload before saving.');
 return theme;
}
const columns='id,name,preset,is_live,revision,published_at,created_at,updated_at';
export async function listThemes(db){
 const rows=(await db.query(`SELECT ${columns} FROM themes WHERE NOT archived ORDER BY is_live DESC,updated_at DESC,id DESC`)).rows.map(shape);
 return {items:rows,presets:Object.entries(PRESETS).map(([id,p])=>({id,label:p.label,description:p.description})),max:MAX_THEMES};
}
export async function themeDetail(db,id){
 const theme=(await db.query('SELECT * FROM themes WHERE id=$1 AND NOT archived',[key(id)])).rows[0];if(!theme)throw new HttpError(404,'Theme not found');
 return shape(theme);
}
// New theme from a preset ({name, preset}) or a copy of an existing theme ({name, from}).
export async function createTheme(db,input,actor){
 object(input,['name','preset','from']);
 if((input.preset==null)===(input.from==null))bad('Choose a preset or a theme to copy');
 if(Number((await db.query('SELECT count(*) AS n FROM themes WHERE NOT archived')).rows[0].n)>=MAX_THEMES)bad(`Keep up to ${MAX_THEMES} themes. Remove one first.`);
 let preset,body,fallback;
 if(input.from!=null){const source=await themeDetail(db,input.from);preset=source.preset;body=source.content;fallback=`Copy of ${source.name}`.slice(0,60);}
 else{const p=PRESETS[input.preset];if(!p)bad('Unknown theme preset');preset=input.preset;body=p.build();fallback=p.label;}
 // New preset themes pick up the matching Shopify images automatically once they are imported.
 const clean=content(body);if(input.from==null)await autofillThemeImages(db,clean);await checkReferences(db,clean);
 const theme=(await db.query('INSERT INTO themes(name,preset,content,updated_by) VALUES ($1,$2,$3,$4) RETURNING *',[name(input.name??fallback),preset,JSON.stringify(clean),actor])).rows[0];
 await audit(db,actor,input.from!=null?'duplicate':'create',theme.id);return shape(theme);
}
export async function saveTheme(db,id,input,actor){
 object(input,['revision','name','content']);const theme=await locked(db,id,input.revision);
 const next=input.content!==undefined?content(input.content):theme.content;if(input.content!==undefined)await checkReferences(db,next);
 const saved=(await db.query('UPDATE themes SET name=$1,content=$2,revision=revision+1,updated_at=now(),updated_by=$3 WHERE id=$4 RETURNING *',[input.name!==undefined?name(input.name):theme.name,JSON.stringify(next),actor,theme.id])).rows[0];
 await audit(db,actor,'update',theme.id);return shape(saved);
}
// "Auto-fill images": puts imported Shopify images into empty image slots of a saved theme.
export async function autofillTheme(db,id,input,actor){
 object(input,['revision']);const theme=await locked(db,id,input.revision);
 const next=content(theme.content),filled=await autofillThemeImages(db,next);
 if(!filled)return {...shape(theme),filled};
 await checkReferences(db,next);
 const saved=(await db.query('UPDATE themes SET content=$1,revision=revision+1,updated_at=now(),updated_by=$2 WHERE id=$3 RETURNING *',[JSON.stringify(next),actor,theme.id])).rows[0];
 await audit(db,actor,'autofill',theme.id);return {...shape(saved),filled};
}
// Makes this theme the storefront; the previous live theme returns to the library unchanged.
export async function publishTheme(db,id,input,actor){
 object(input,['revision']);await liveLock(db);const theme=await locked(db,id,input.revision);
 const clean=content(theme.content);await checkReferences(db,clean);
 await db.query('UPDATE themes SET is_live=false,revision=revision+1,updated_at=now(),updated_by=$1 WHERE is_live AND id<>$2',[actor,theme.id]);
 const saved=(await db.query('UPDATE themes SET is_live=true,published_at=now(),revision=revision+1,updated_at=now(),updated_by=$1 WHERE id=$2 RETURNING *',[actor,theme.id])).rows[0];
 await audit(db,actor,'publish',theme.id);return shape(saved);
}
// "Remove" archives a library theme; the live theme must be replaced first.
export async function archiveTheme(db,id,input,actor){
 object(input,['revision']);await liveLock(db);const theme=await locked(db,id,input.revision);
 if(theme.is_live)bad('Publish another theme before removing the live theme');
 await db.query('UPDATE themes SET archived=true,revision=revision+1,updated_at=now(),updated_by=$1 WHERE id=$2',[actor,theme.id]);
 await audit(db,actor,'archive',theme.id);return {id:String(theme.id),archived:true};
}

// Rendering data: visible sections only, product lists resolved with the public storefront rule
// (active product in an active collection), so previews show exactly what visitors will see.
const STOREFRONT_PRODUCTS=`SELECT p.id,p.title,p.handle,p.description,p.price_minor,p.featured_media_id,p.option_names,
 (SELECT count(*)::int FROM product_variants v WHERE v.product_id=p.id AND v.active) AS variant_count
 FROM products p WHERE p.status='active' AND EXISTS(SELECT 1 FROM product_collections pc JOIN collections c ON c.id=pc.collection_id WHERE pc.product_id=p.id AND c.status='active')`;
async function tabProducts(db,collectionId,limit){
 if(!collectionId)return [];
 const rows=(await db.query(STOREFRONT_PRODUCTS+" AND p.id IN (SELECT pc.product_id FROM product_collections pc JOIN collections c ON c.id=pc.collection_id WHERE c.id=$1 AND c.status='active') ORDER BY p.title,p.id LIMIT $2",[collectionId,limit])).rows;
 const out=[];
 for(const p of rows){
  const i=(p.option_names??[]).findIndex(n=>/colou?r/i.test(n));
  const colours=i<0?[]:(await db.query('SELECT DISTINCT option_values[$2::int] AS v FROM product_variants WHERE product_id=$1 AND active ORDER BY 1 LIMIT 8',[p.id,i+1])).rows.map(r=>r.v).filter(Boolean);
  out.push({id:String(p.id),title:p.title,handle:p.handle,price_minor:p.price_minor,variant_count:p.variant_count,featured_media_id:p.featured_media_id==null?null:String(p.featured_media_id),colours,excerpt:String(p.description??'').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,70)});
 }
 return out;
}
async function resolveTheme(db,theme){
 const visible=list=>list.filter(s=>!s.hidden);
 const sections=[];
 for(const s of visible(theme.sections)){
  if(SECTION_TYPES[s.type]){sections.push(...await resolvePageSections(db,[s]));continue;}
  if(s.type==='product_tabs'){sections.push({...s,tabs:await Promise.all(s.settings.tabs.map(t=>tabProducts(db,t.collection_id,s.settings.limit)))});continue;}
  sections.push(s);
 }
 return {settings:theme.settings,header:visible(theme.header),sections,footer:visible(theme.footer)};
}
async function mediaFor(db,resolved,cloud){
 const ids=themeReferences(resolved).media;
 for(const s of resolved.sections){for(const p of s.products??[])if(p.featured_media_id)ids.add(p.featured_media_id);for(const tab of s.tabs??[])for(const p of tab)if(p.featured_media_id)ids.add(p.featured_media_id);}
 const media={};
 if(ids.size&&cloud){const rows=(await db.query("SELECT * FROM media WHERE state='ready' AND id = ANY($1::bigint[])",[[...ids]])).rows;for(const m of rows)media[String(m.id)]=cloud.preview(m);}
 return media;
}
// Saved theme preview for any staff role (viewers included).
export async function previewTheme(db,id,cloud,page='home'){
 const theme=await themeDetail(db,id);const clean=content(theme.content),resolved=await resolveTheme(db,clean);
 if(page!=null&&!SITE_PAGES.includes(page))bad('Unknown page');
 return {theme:resolved,name:theme.name,media:await mediaFor(db,resolved,cloud),page:page==null?null:await pageHtml(db,clean,page,cloud),expiresIn:300};
}
// Unsaved editor state: validated and resolved like a save, but nothing is written.
export async function previewThemeDraft(db,input,cloud){
 object(input,['content']);const clean=content(input.content);await checkReferences(db,clean);
 const resolved=await resolveTheme(db,clean);
 return {theme:resolved,media:await mediaFor(db,resolved,cloud),expiresIn:300};
}
// Other storefront pages (/pages/<slug>) are rendered from the theme's Shopify Liquid sections.
// Whole page as on Shopify: header, the page's sections, footer ('_frame': header and footer only, for
// pages that are not built from the theme).
async function pageHtml(db,content,slug,cloud){
 const page=slug==='_frame'?{title:'',order:[],sections:{}}:templateFor(content,slug);if(!page)return null;
 const opts={mediaUrl:cloud?m=>cloud.preview(m):null,publicImages:!!cloud?.public},out={},scripts=[];
 for(const [part,t] of [['header',templateFor(content,'header')],['main',page],['footer',templateFor(content,'footer')]]){
  const r=await renderPage(db,slug==='_frame'?'home':slug,{...t,title:page.title,content:page.content},opts);out[part]=r.html;
  const ids=new Set(r.scripts.map(s=>s.id));scripts.push(...t.order.filter(id=>ids.has(id)).map(id=>`${t.sections[id].type}:${id}`));
 }
 const st=content.settings??{};
 return {slug,title:page.title,header:out.header,html:out.main,footer:out.footer,scripts,
  store:{mode:st.store_mode??'shop',buy_label:st.buy_label||'Buy at Jack Studio Club',buy_link:st.buy_link||'https://club.jackstudio.com.my/'}};
}
export async function publicThemePage(db,slug){
 if(!SITE_PAGES.includes(slug)&&slug!=='_frame')throw new HttpError(404,'Page not found');
 const theme=(await db.query('SELECT content FROM themes WHERE is_live AND NOT archived')).rows[0];if(!theme)throw new HttpError(404,'No live theme');
 return pageHtml(db,content(theme.content),slug,PUBLIC_CLOUD);
}
// Links to check: every link in the theme's pages, header and footer that leads nowhere in this store
// (missing or inactive collection/product/page, a feature the store does not have, or no address).
export async function themeLinkCheck(db,input){
 object(input,['content']);const clean=content(input.content);
 const found=new Map();
 for(const slug of SITE_PAGES){const r=await pageHtml(db,clean,slug,null);if(!r)continue;
  for(const [part,html] of [['header',r.header],['page',r.html],['footer',r.footer]])
   for(const m of String(html??'').matchAll(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)){
    const href=m[1].replace(/&amp;/g,'&').trim(),label=m[2].replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,60);
    const where=part==='page'?(r.title||slug):part==='header'?'Header':'Footer';
    const e=found.get(href)??{href,labels:new Set(),where:new Set()};e.labels.add(label||'(image or icon)');e.where.add(where);found.set(href,e);
   }}
 const pages=new Set((await db.query("SELECT slug FROM pages WHERE published_revision_id IS NOT NULL")).rows.map(r=>r.slug));
 const collections=new Set((await db.query("SELECT slug FROM collections WHERE status='active'")).rows.map(r=>r.slug));
 const problems=[];
 for(const e of found.values()){
  let reason=null;const href=e.href;
  if(href===''||href==='#')reason='No address';
  else if(/^(https?:|mailto:|tel:|#)/i.test(href))continue;
  else{
   reason=unsupportedLink(href);
   let path;try{path=decodeURI(new URL(href,'https://store.invalid').pathname).replace(/\/+$/,'')||'/';}catch{path=href;}
   const coll=path.match(/^\/collections\/([^/]+)$/)?.[1],prod=path.match(/^\/products\/([^/]+)$/)?.[1],pg=path.match(/^\/pages\/([^/]+)$/)?.[1];
   if(!reason&&coll&&coll!=='all'&&!collections.has(coll))reason='Collection not found or not active';
   if(!reason&&prod&&!(await db.query(`SELECT 1 FROM products p WHERE p.handle=$1 AND ${LISTED_RULE}`,[prod])).rows.length)reason='Product not shown in the store';
   if(!reason&&pg&&!SITE_PAGES.includes(pg)&&!pages.has(pg)&&pg!=='wishlist')reason='Page not found';
  }
  if(reason)problems.push({href,reason,labels:[...e.labels],where:[...e.where]});
 }
 return {checked:found.size,problems};
}
// Staff preview of unsaved pages (all pages, or one with {page}); images use signed private previews.
export async function previewThemePages(db,input,cloud){
 object(input,['content','page']);const clean=content(input.content);await checkReferences(db,clean);
 const slugs=input.page!=null?[String(input.page)]:SITE_PAGES;if(slugs.some(s=>!SITE_PAGES.includes(s)))bad('Unknown page');
 const pages={};for(const slug of input.page!=null?slugs:[...slugs,'_frame'])pages[slug]=await pageHtml(db,clean,slug,cloud);
 return {pages,expiresIn:300};
}
// Section scripts for a page (?s=type:id,…). A script can depend on the section's settings and blocks
// (the hero's slider script is only output with 2+ slides and reads the autoplay setting), so with
// ?p=<page> the live theme's own sections are used; otherwise (unsaved previews) empty settings.
export async function themeScripts(spec,db=null,slug=null){
 const list=String(spec??'').split(',').filter(Boolean);
 if(list.length>40||list.some(x=>!/^[a-z0-9_-]{1,80}:[A-Za-z0-9_-]{1,80}$/.test(x)||!SECTION_SCHEMAS[x.split(':')[0]]))throw new HttpError(400,'Invalid sections');
 const live={};
 if(db&&slug&&(SITE_PAGES.includes(slug)||slug==='_frame')){
  const theme=(await db.query('SELECT content FROM themes WHERE is_live AND NOT archived')).rows[0];
  if(theme){const c=content(theme.content);for(const t of [templateFor(c,'header'),slug==='_frame'?null:templateFor(c,slug),templateFor(c,'footer')])if(t)Object.assign(live,t.sections);}
 }
 const none={query:async()=>({rows:[]})},scripts=[];
 for(const x of list){const [type,id]=x.split(':');const section=live[id]?.type===type?live[id]:{type,settings:{},blocks:{},block_order:[]};
  scripts.push(...(await renderPage(none,'scripts',{order:[id],sections:{[id]:section}})).scripts);}
 return scriptBundle(scripts);
}
// Public, unauthenticated: the live theme only. Images use checked public derivatives
// (src/public-media.mjs); originals stay private.
export async function publicTheme(db){
 const theme=(await db.query('SELECT content FROM themes WHERE is_live AND NOT archived')).rows[0];
 if(!theme)throw new HttpError(404,'No live theme');
 const resolved=await resolveTheme(db,content(theme.content));
 return {theme:resolved,media:await mediaFor(db,resolved,PUBLIC_CLOUD),checkoutAvailable:false};
}
