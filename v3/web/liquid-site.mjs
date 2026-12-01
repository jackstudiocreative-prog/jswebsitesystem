// Storefront pages built from the Shopify theme (header, page sections, footer; see src/liquid.mjs).
// The HTML comes from the server (or, in a staff preview tab, from the admin); the theme's stylesheet,
// the small runtime and the section scripts load as same-site files.
import {previewPages,previewInfo} from './theme-behaviour.mjs';
import './cart-bridge.mjs';
import {unsupportedLink} from '../shared/routes.mjs';
import './image-fallback.mjs';
import {updateBadges} from './bag.mjs';
export async function siteData(slug){
 const preview=previewPages();if(preview){previewInfo();return preview[slug]??null;}
 const r=await fetch('/api/v3/storefront/theme/pages/'+slug).catch(()=>null);return r?.ok?r.json():null;
}
const load=(tag,attrs)=>new Promise(ok=>{const n=document.createElement(tag);Object.assign(n,attrs);n.onload=n.onerror=()=>ok();(tag==='link'?document.head:document.body).append(n);});
// Stylesheets already linked by the page shell (they start downloading with the HTML) are not loaded twice.
const style=href=>{const n=document.head.querySelector(`link[rel="stylesheet"][href="${href}"]`);return n?(n.sheet?Promise.resolve():new Promise(ok=>{n.addEventListener('load',ok,{once:true});n.addEventListener('error',ok,{once:true});})):load('link',{rel:'stylesheet',href});};
// Scripts download in parallel but run in order (async=false), as the theme scripts depend on each other.
const scripts=srcs=>Promise.all(srcs.map(src=>load('script',{src,async:false})));
// Replaces the page with header + main + footer. `main` (optional) is an element to show instead of the
// page sections (pages that are not built from the theme).
// Links to features this store does not have (blog, customer accounts) are removed with their menu item,
// so visitors never meet a dead end. Staff see the list in the theme editor ("Links to check").
function hideMissingLinks(root){
 for(const a of root.querySelectorAll('a[href]')){if(!unsupportedLink(a.getAttribute('href')))continue;
  const item=a.closest('li');const wrap=item&&item.querySelectorAll('a[href]').length===1?item:a;wrap.remove();}
}
export async function mountSite(data,main){
 // Only the Shopify theme's own styles apply (the V3 home styles use the same class names).
 for(const href of main?['/theme.css']:['/theme.css','/styles.css','/page-sections.css'])document.head.querySelector(`link[href="${href}"]`)?.remove();
 await Promise.all([style('/theme-assets/shopify/base.css'),style('/theme-assets/shopify/jack-studio-1to1.css')]);
 // Keep the brand stylesheet after dynamically loaded theme CSS.
 const brand=document.querySelector('link[href="/brand-2026.css"]');if(brand)document.head.append(brand);
 const bar=document.querySelector('.jt-preview-bar');
 const head=document.createElement('div');head.className='lq-header';head.innerHTML=data.header??'';
 const body=document.createElement('main');body.id='MainContent';body.className='lq-page';if(main)body.append(main);else body.innerHTML=data.html??'';
 const foot=document.createElement('div');foot.className='lq-footer';foot.innerHTML=data.footer??'';
 for(const n of [...document.body.children])if(n!==bar&&n.tagName!=='SCRIPT')n.remove();
 document.body.className='lq-body';document.body.append(head,body,foot);if(bar)document.body.prepend(bar);
 hideMissingLinks(document.body);
 await scripts(['/theme-assets/shopify/runtime.js','/theme-assets/shopify/jack-studio.js',...(data.scripts?.length?['/api/v3/storefront/theme/scripts.js?s='+encodeURIComponent(data.scripts.join(','))+(!previewPages()&&data.slug?'&p='+encodeURIComponent(data.slug):'')]:[])]);
 updateBadges();
 // Header/menu scripts are attached: tests and tooling can wait for this.
 document.body.dataset.siteReady='1';
}
