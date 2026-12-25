// Google Analytics with nothing kept on the visitor's device. GA4 has no setting
// for that: `client_storage: 'none'` was Universal Analytics only, and consent
// mode's `analytics_storage: 'denied'` keeps the hits out of the reports unless
// about a thousand visitors a day accept cookies. So this script, which runs in
// the <head> before gtag.js, answers GA's own cookies from memory: gtag.js reads
// back what it wrote, and the browser never stores it. The memory lasts as long
// as the page, so a full reload counts as a new visitor.
//
// It fails closed. GA's own off switch (`ga-disable-<id>`) is on until the
// cookies are caught, so if they can't be, nothing is sent and nothing is set.
//
// It also deletes the GA cookies an earlier visit left behind, and turns off the
// advertising storage gtag.js would otherwise use.

/** GA's and Google Ads' first-party cookies: _ga, _ga_<id>, _gid, _gat, _gcl_*. */
const GA_COOKIE = String.raw`/^_(?:ga|gid|gat|gcl)(?:_|$)/`;

export function gaNoCookiesScript(gaId: string): string {
  const off = JSON.stringify(`ga-disable-${gaId}`).replace(/</g, '\\u003c');
  return `(function(){
var off=${off};
window[off]=true;
try{
var ga=${GA_COOKIE},real=Object.getOwnPropertyDescriptor(Document.prototype,'cookie'),mem={};
var name=function(c){return c.split('=')[0].trim()};
var stored=function(){return real.get.call(document).split('; ').filter(Boolean)};
stored().forEach(function(c){
var n=name(c),h=location.hostname.split('.');
if(!ga.test(n))return;
var end=n+'=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
real.set.call(document,end);
for(var i=0;i<h.length;i++)real.set.call(document,end+'; domain='+h.slice(i).join('.'));
});
Object.defineProperty(document,'cookie',{configurable:true,enumerable:true,
get:function(){
return stored().filter(function(c){return!ga.test(name(c))}).concat(Object.keys(mem).map(function(n){return n+'='+mem[n]})).join('; ');
},
set:function(v){
v=String(v);
var n=name(v);
if(!ga.test(n)){real.set.call(document,v);return}
var age=/;\\s*max-age=(-?\\d+)/i.exec(v),exp=/;\\s*expires=([^;]+)/i.exec(v);
if(age?+age[1]<=0:exp&&Date.parse(exp[1])<=Date.now())delete mem[n];
else mem[n]=v.split(';')[0].slice(v.indexOf('=')+1);
}});
window.dataLayer=window.dataLayer||[];
var gtag=function(){window.dataLayer.push(arguments)};
gtag('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'granted'});
gtag('set',{allow_google_signals:false,allow_ad_personalization_signals:false});
window[off]=false;
}catch(e){}
})();`;
}
