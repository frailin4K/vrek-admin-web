/* VREK Admin — Anuncios: toggle 1 click por anuncio/proveedor/ubicación
   en web, PC y Android + añadir/editar proveedores. Backend RPC:
   admin_ads_list / admin_ads_toggle / admin_ads_save / admin_ads_delete.
   Nunca Niños/detalle/player (validado también en servidor). */
(function(){
"use strict";
if(window.VrekAnunciosAdmin)return;
var URL_="https://awkmefvkzsaencazhpyt.supabase.co";
var KEY="sb_publishable_sqCjpLESYpINPiy6aQOkDg_3I-dgRCl";
var sb=null,rows=null,editing=null,formOpen=false,msg="";
function client(){if(!sb)sb=window.supabase.createClient(URL_,KEY,{auth:{persistSession:true,autoRefreshToken:true,storageKey:"vrek-admin-web-auth"}});return sb}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
var PLAT={web:"🌐 Web · vorek.lat",pc:"🖥️ App PC",android:"📱 App Android"};
var KIND={native_script:"Nativo (script + contenedor)",iframe:"Iframe (URL)",image_link:"Imagen + enlace (afiliado)"};
async function rpc(n,a){var r=await client().rpc(n,a||{});if(r.error)throw r.error;return r.data}
async function load(el){try{rows=await rpc("admin_ads_list")}catch(e){msg="No se pudo cargar: "+(e.message||e);rows=[]}paint(el)}
function field(label,id,val,ph,type){return '<label style="display:block;font-size:12px;margin:8px 0">'+label+'<br><input id="ad-'+id+'" type="'+(type||"text")+'" value="'+esc(val||"")+'" placeholder="'+esc(ph||"")+'" style="width:100%;margin-top:4px"></label>'}
function formHtml(){
 var r=editing||{provider:"",platform:"web",placement:"inicio",kind:"native_script",enabled:true,max_per_day:0,max_per_session:0,sort:9};
 return '<div class="card" style="margin-bottom:16px;border:1px solid rgba(229,9,20,.45)"><h3>'+(editing&&editing.id?"Editar proveedor":"➕ Nuevo proveedor / anuncio")+'</h3>'
 +'<div class="hint">Tipos seguros: script nativo https + ID de contenedor, iframe https, o imagen + enlace de afiliado. Nada de HTML suelto. Nunca Niños, detalle ni reproductor.</div>'
 +'<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:0 14px">'
 +field("Proveedor (ej. Adsterra, Zapia)","provider",r.provider,"Nombre del proveedor")
 +'<label style="display:block;font-size:12px;margin:8px 0">Plataforma<br><select id="ad-platform" style="width:100%;margin-top:4px">'
 +Object.keys(PLAT).map(function(p){return '<option value="'+p+'"'+(r.platform===p?" selected":"")+'>'+PLAT[p]+'</option>'}).join("")+'</select></label>'
 +field("Ubicación (inicio, inicio-2, buscar…)","placement",r.placement,"inicio")
 +'<label style="display:block;font-size:12px;margin:8px 0">Tipo<br><select id="ad-kind" style="width:100%;margin-top:4px">'
 +Object.keys(KIND).map(function(k){return '<option value="'+k+'"'+(r.kind===k?" selected":"")+'>'+KIND[k]+'</option>'}).join("")+'</select></label>'
 +field("URL del script (https, tipo nativo)","script_url",r.script_url,"https://…/invoke.js")
 +field("ID de contenedor (tipo nativo)","container_id",r.container_id,"container-…")
 +field("URL iframe (https)","iframe_url",r.iframe_url,"https://…")
 +field("URL imagen (https, afiliado)","image_url",r.image_url,"https://…/banner.jpg")
 +field("URL destino (https, afiliado)","link_url",r.link_url,"https://…")
 +field("Título visible (afiliado)","title",r.title,"Texto de la tarjeta")
 +field("Máx. por día (0 = sin límite)","max_per_day",r.max_per_day,"0","number")
 +field("Máx. por sesión (0 = sin límite)","max_per_session",r.max_per_session,"0","number")
 +field("Orden","sort",r.sort,"9","number")
 +field("Nota interna","notes",r.notes,"Opcional")
 +'</div><label style="font-size:13px"><input id="ad-enabled" type="checkbox"'+(r.enabled?" checked":"")+'> Activo al guardar</label>'
 +'<div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap"><button class="btn" data-ad-save>Guardar proveedor</button>'
 +'<button class="btn ghost" data-ad-cancel>Cancelar</button></div></div>';
}
function paint(el){
 if(!el)return;
 if(rows===null){el.innerHTML='<div class="card empty">Cargando anuncios…</div>';return}
 var h='<div class="card" style="margin-bottom:16px"><h3>📣 Anuncios, en simple</h3><div class="hint">Cada anuncio se activa o desactiva con <b>un click</b> en su interruptor. La web lo respeta en vivo; PC y Android al abrir la app con la próxima beta acumulada. Nunca salen en Niños, detalle ni reproductor, ni a Plus/Fan/Pro ni admins. Invitados: solo “Patrocinado”, sin referencias a pagar.</div>'
 +'<button class="btn" data-ad-new style="margin-top:10px">➕ Añadir proveedor</button>'
 +(msg?'<div class="hint" style="margin-top:8px">'+esc(msg)+'</div>':"")+'</div>';
 if(formOpen)h+=formHtml();
 ["web","pc","android"].forEach(function(p){
  var list=rows.filter(function(r){return r.platform===p});
  h+='<div class="card" style="margin-bottom:16px"><h3>'+PLAT[p]+' <span class="chip">'+list.filter(function(r){return r.enabled}).length+'/'+list.length+' activos</span></h3>';
  h+=list.length?list.map(function(r){
   return '<div class="row"><div class="grow"><div class="t">'+esc(r.provider)+' · '+esc(r.placement)+' '
   +(r.enabled?'<span class="chip green">activo</span>':'<span class="chip">apagado</span>')+'</div>'
   +'<div class="s">'+esc(KIND[r.kind]||r.kind)+(r.max_per_day?' · máx '+r.max_per_day+'/día':'')+(r.max_per_session?' · máx '+r.max_per_session+'/sesión':'')+(r.notes?' · '+esc(r.notes):'')+'</div></div>'
   +'<button class="btn '+(r.enabled?"":"ghost")+' small" data-ad-toggle="'+esc(r.id)+'" data-on="'+(r.enabled?"0":"1")+'" title="Un click: '+(r.enabled?"apagar":"encender")+'" style="min-width:92px">'+(r.enabled?"🟢 ON":"⚪ OFF")+'</button>'
   +'<button class="btn ghost small" data-ad-edit="'+esc(r.id)+'">Editar</button>'
   +'<button class="btn ghost small" data-ad-del="'+esc(r.id)+'">Borrar</button></div>';
  }).join(""):'<div class="empty">Sin anuncios en esta plataforma. Añade un proveedor arriba.</div>';
  h+='</div>';
 });
 el.innerHTML=h;
 el.querySelectorAll("[data-ad-toggle]").forEach(function(b){b.onclick=async function(){
   b.disabled=true;var on=b.dataset.on==="1";
   try{await rpc("admin_ads_toggle",{p_id:b.dataset.adToggle,p_enabled:on});
     msg=(on?"🟢 Anuncio encendido: ":"⚪ Anuncio apagado: ")+b.dataset.adToggle+" — la web lo aplica en vivo.";
     rows=await rpc("admin_ads_list");
   }catch(e){msg="No se pudo: "+(e.message||e)}
   paint(el);};});
 var nb=el.querySelector("[data-ad-new]");if(nb)nb.onclick=function(){editing=null;formOpen=true;paint(el);el.scrollIntoView({behavior:"smooth"})};
 el.querySelectorAll("[data-ad-edit]").forEach(function(b){b.onclick=function(){
   editing=rows.find(function(r){return r.id===b.dataset.adEdit})||null;formOpen=true;paint(el);el.scrollIntoView({behavior:"smooth"})};});
 el.querySelectorAll("[data-ad-del]").forEach(function(b){b.onclick=async function(){
   if(!confirm("¿Borrar este anuncio/proveedor? "+b.dataset.adDel))return;
   try{await rpc("admin_ads_delete",{p_id:b.dataset.adDel});msg="Borrado: "+b.dataset.adDel;rows=await rpc("admin_ads_list")}catch(e){msg="No se pudo: "+(e.message||e)}
   paint(el);};});
 var sv=el.querySelector("[data-ad-save]");
 if(sv)sv.onclick=async function(){
   var g=function(id){var x=el.querySelector("#ad-"+id);return x?x.value.trim():""};
   var p={id:editing&&editing.id?editing.id:null,provider:g("provider"),platform:g("platform"),placement:g("placement"),kind:g("kind"),
     script_url:g("script_url"),container_id:g("container_id"),iframe_url:g("iframe_url"),image_url:g("image_url"),link_url:g("link_url"),
     title:g("title"),notes:g("notes"),max_per_day:parseInt(g("max_per_day"))||0,max_per_session:parseInt(g("max_per_session"))||0,
     sort:parseInt(g("sort"))||0,enabled:el.querySelector("#ad-enabled").checked};
   sv.disabled=true;
   try{var r=await rpc("admin_ads_save",{p:p});msg="💛 Guardado: "+r.provider+" · "+r.platform+" · "+r.placement+(r.enabled?" (activo)":" (apagado)");
     formOpen=false;editing=null;rows=await rpc("admin_ads_list");
   }catch(e){msg="No se pudo guardar: "+(e.message||e)}
   paint(el);};
 var cx=el.querySelector("[data-ad-cancel]");if(cx)cx.onclick=function(){formOpen=false;editing=null;paint(el)};
}
window.VrekAnunciosAdmin={render:function(el){paint(el);if(rows===null)load(el)},formSafe:true,
 refresh:function(el){if(!formOpen)load(el)}};
})();
