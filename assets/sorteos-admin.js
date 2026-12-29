/* ============================================================
   VREK Admin — Sorteos (módulo separado)
   Se monta con window.VrekSorteosAdmin.render(el) o solo si
   encuentra un contenedor [data-sorteos-admin] en la página.
   CSS inyectado por JS. No depende de variables del monolito
   (sb/esc/toast son const/funciones internas no garantizadas):
   crea su propio cliente Supabase con la MISMA sesión guardada
   (storageKey "vrek-admin-web-auth"), así usa el login del Admin.
   Backend (RPC):
     raffle_admin_list()                       -> [sorteo+conteos]
     raffle_admin_get(p_id)                    -> {raffle,prizes,entries,winners,finalists,audit,excluded_recent_winners}
     raffle_admin_save(p jsonb)                -> id
     raffle_admin_action(p_id,p_action)        -> publish|close|start_countdown|start_live|finish|cancel|duplicate|remind
     raffle_admin_entry(p_entry_id,p_status,p_reason)
   ============================================================ */
(function () {
  "use strict";
  if (window.VrekSorteosAdmin) return;

  var SUPABASE_URL = "https://awkmefvkzsaencazhpyt.supabase.co";
  var SUPABASE_KEY = "sb_publishable_sqCjpLESYpINPiy6aQOkDg_3I-dgRCl";
  var PREVIEW_BASE = "https://vorek.lat/app/sorteos?preview=";

  /* ---------- utilidades ---------- */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function num(v) { return Number(v || 0).toLocaleString("es-DO"); }
  function fmtD(v) {
    if (!v) return "—";
    var d = new Date(v);
    if (isNaN(d)) return "—";
    return d.toLocaleString("es-DO", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function fmtShort(v) {
    if (!v) return "—";
    var d = new Date(v);
    if (isNaN(d)) return "—";
    return d.toLocaleString("es-DO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  }
  /* ISO -> valor de <input type=datetime-local> en hora local */
  function toLocalInput(v) {
    if (!v) return "";
    var d = new Date(v);
    if (isNaN(d)) return "";
    function p(n) { return String(n).padStart(2, "0"); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  /* datetime-local (hora local del Admin) -> ISO UTC para Supabase */
  function fromLocalInput(v) {
    if (!v) return null;
    var d = new Date(v);
    return isNaN(d) ? null : d.toISOString();
  }
  function firstOf(obj, keys) {
    for (var i = 0; i < keys.length; i++) {
      if (obj && obj[keys[i]] != null && obj[keys[i]] !== "") return obj[keys[i]];
    }
    return null;
  }

  var STATUS = {
    draft:      ["Borrador · privado", "amber"],
    borrador:   ["Borrador · privado", "amber"],
    published:  ["Publicado", "green"],
    open:       ["Cupos abiertos", "green"],
    abierto:    ["Cupos abiertos", "green"],
    closed:     ["Cupos cerrados", "blue"],
    cerrado:    ["Cupos cerrados", "blue"],
    countdown:  ["Cuenta regresiva", "violet"],
    live:       ["EN VIVO", "red"],
    en_vivo:    ["EN VIVO", "red"],
    finished:   ["Finalizado", ""],
    finalizado: ["Finalizado", ""],
    cancelled:  ["Cancelado", "red"],
    canceled:   ["Cancelado", "red"],
    cancelado:  ["Cancelado", "red"]
  };
  function statusChip(s) {
    var m = STATUS[String(s || "draft").toLowerCase()] || [String(s || "—"), ""];
    return '<span class="vsa-chip ' + m[1] + '">' + esc(m[0]) + "</span>";
  }
  function normStatus(s) {
    s = String(s || "draft").toLowerCase();
    if (s === "borrador") return "draft";
    if (s === "published" || s === "abierto") return "open";
    if (s === "cerrado") return "closed";
    if (s === "en_vivo") return "live";
    if (s === "finalizado") return "finished";
    if (s === "canceled" || s === "cancelado") return "cancelled";
    return s;
  }
  var TIER_LABEL = { plus: "VREK+ (Plus)", fan: "VREK Fan", pro: "VREK Pro" };
  function tierLabel(t) { return TIER_LABEL[String(t || "").toLowerCase()] || (t ? String(t) : "—"); }
  function tierChip(t) {
    var c = { plus: "red", fan: "blue", pro: "amber" }[String(t || "").toLowerCase()] || "";
    return '<span class="vsa-chip ' + c + '">' + esc(tierLabel(t)) + "</span>";
  }
  /* duración en días -> texto humano (mes = 30 días) */
  function durLabel(days) {
    days = Number(days || 0);
    if (!days) return "—";
    if (days % 30 === 0) { var m = days / 30; return m + (m === 1 ? " mes" : " meses") + " (" + days + " días)"; }
    if (days % 7 === 0) { var w = days / 7; return w + (w === 1 ? " semana" : " semanas") + " (" + days + " días)"; }
    return days + (days === 1 ? " día" : " días");
  }
  /* días guardados -> {cantidad, unidad} para el selector */
  function splitDuration(days) {
    days = Number(days || 30);
    if (days % 30 === 0) return { amount: days / 30, unit: "months" };
    if (days % 7 === 0) return { amount: days / 7, unit: "weeks" };
    if (days <= 31) return { amount: days, unit: "days" };
    return { amount: days, unit: "custom" };
  }
  function joinDuration(amount, unit) {
    amount = Math.max(1, Math.round(Number(amount) || 0));
    if (unit === "weeks") return amount * 7;
    if (unit === "months") return amount * 30;
    return amount; /* days y custom guardan días tal cual */
  }

  /* ---------- cliente Supabase propio, misma sesión ---------- */
  var _sb = null;
  function sb() {
    if (_sb) return _sb;
    if (!window.supabase || !window.supabase.createClient) {
      throw new Error("No cargó /assets/supabase.js antes que sorteos-admin.js");
    }
    _sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: "vrek-admin-web-auth" }
    });
    return _sb;
  }
  function rpc(name, args) {
    return sb().rpc(name, args || {}).then(function (r) {
      if (r.error) throw new Error(r.error.message || ("Error en " + name));
      return r.data;
    });
  }

  /* ---------- estado ---------- */
  var S = {
    root: null,
    view: "list",          /* list | detail | form */
    list: [],
    listLoaded: false,
    detail: null,          /* respuesta cruda de raffle_admin_get */
    form: null,            /* borrador del formulario */
    entryQ: "",
    entryFilter: "todos",
    busy: false,
    error: "",
    lastHtml: "",          /* último HTML pintado: si no cambia, no se repinta */
    formDirty: false,      /* hay cambios sin guardar en el formulario */
    formSnapshot: "",      /* foto del formulario al abrirlo, para detectar cambios */
    formBaseSig: "",       /* firma del sorteo en el servidor al abrir el editor */
    serverChanged: false,  /* el servidor cambió mientras editabas (aviso, sin pisar) */
    lastServerCheck: 0
  };

  /* ---------- CSS inyectado (oscuro, consistente con el Admin) ---------- */
  function injectCss() {
    if (document.getElementById("vsa-css")) return;
    var st = document.createElement("style");
    st.id = "vsa-css";
    st.textContent = [
      ".vsa{--bg:#070709;--card:#15151b;--card2:#1b1b23;--line:rgba(255,255,255,.08);--txt:#f5f5f7;--mut:#a7a7b3;--faint:#6f6f7c;--red:#e50914;--red2:#ff2e3e;--violet:#7c5cff;--green:#2fd67a;--amber:#ffb020;--blue:#3ea6ff;color:var(--txt);font-family:Manrope,system-ui,sans-serif}",
      ".vsa *{box-sizing:border-box}",
      ".vsa-card{background:linear-gradient(160deg,rgba(255,255,255,.045),rgba(255,255,255,.015));border:1px solid var(--line);border-radius:20px;padding:20px;margin-bottom:16px}",
      ".vsa-card h3{font-size:15px;font-weight:900;margin:0 0 4px}",
      ".vsa-hint{color:var(--faint);font-size:12.5px;margin-bottom:14px;line-height:1.5}",
      ".vsa-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}",
      ".vsa-head h3{font-size:20px;font-weight:900;letter-spacing:-.02em;margin:0}",
      ".vsa-spacer{flex:1}",
      ".vsa-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;background:linear-gradient(135deg,var(--red2),var(--red));color:#fff;font-weight:800;border:0;border-radius:13px;padding:11px 17px;font-size:13.5px;cursor:pointer;transition:.16s;box-shadow:0 10px 24px rgba(229,9,20,.28);text-decoration:none;font-family:inherit}",
      ".vsa-btn:hover{transform:translateY(-1px);filter:brightness(1.08)}",
      ".vsa-btn:disabled{opacity:.5;transform:none;cursor:wait}",
      ".vsa-btn.ghost{background:var(--card2);box-shadow:none;border:1px solid var(--line);color:var(--txt)}",
      ".vsa-btn.green{background:linear-gradient(135deg,#35e08a,#1db866);box-shadow:0 10px 22px rgba(47,214,122,.22)}",
      ".vsa-btn.violet{background:linear-gradient(135deg,#8b6fff,#6a4ae0);box-shadow:0 10px 22px rgba(124,92,255,.25)}",
      ".vsa-btn.danger{background:rgba(229,9,20,.12);color:#ff7a84;box-shadow:none;border:1px solid rgba(229,9,20,.32)}",
      ".vsa-btn.small{padding:8px 13px;border-radius:11px;font-size:12.5px}",
      ".vsa-chip{font-size:11px;font-weight:900;letter-spacing:.03em;padding:4px 10px;border-radius:99px;background:var(--card2);color:var(--mut);border:1px solid var(--line);white-space:nowrap;display:inline-block}",
      ".vsa-chip.red{background:rgba(229,9,20,.15);color:#ff8b94;border-color:rgba(229,9,20,.32)}",
      ".vsa-chip.green{background:rgba(47,214,122,.13);color:#6fe8a8;border-color:rgba(47,214,122,.3)}",
      ".vsa-chip.amber{background:rgba(255,176,32,.13);color:#ffcf7a;border-color:rgba(255,176,32,.32)}",
      ".vsa-chip.violet{background:rgba(124,92,255,.16);color:#b7a6ff;border-color:rgba(124,92,255,.34)}",
      ".vsa-chip.blue{background:rgba(62,166,255,.13);color:#8cc9ff;border-color:rgba(62,166,255,.3)}",
      ".vsa-dirty{font-size:12px;font-weight:850;padding:6px 12px;border-radius:99px;border:1px solid var(--line);color:var(--mut);background:var(--card2);white-space:nowrap}",
      ".vsa-dirty.on{color:#ffcf7a;border-color:rgba(255,176,32,.45);background:rgba(255,176,32,.1)}",
      ".vsa-err{background:rgba(229,9,20,.12);border:1px solid rgba(229,9,20,.35);color:#ffb3b9;border-radius:13px;padding:13px 15px;font-size:13.5px;margin-bottom:16px;line-height:1.5}",
      ".vsa-note{background:rgba(255,176,32,.09);border:1px solid rgba(255,176,32,.3);color:#ffd98a;border-radius:13px;padding:12px 15px;font-size:13px;margin-bottom:16px;line-height:1.55}",
      ".vsa-note.blue{background:rgba(62,166,255,.08);border-color:rgba(62,166,255,.3);color:#a8d6ff}",
      ".vsa-empty{text-align:center;color:var(--faint);padding:36px 16px;font-weight:650;font-size:14px;line-height:1.6}",
      ".vsa-grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fill,minmax(min(380px,100%),1fr));align-items:stretch}",
      ".vsa-raffle{background:linear-gradient(160deg,rgba(255,255,255,.045),rgba(255,255,255,.015));border:1px solid var(--line);border-radius:20px;overflow:hidden;display:flex;flex-direction:column}",
      ".vsa-raffle .thumb{aspect-ratio:16/6;background:radial-gradient(420px 200px at 80% 0%,rgba(229,9,20,.35),transparent 65%),radial-gradient(380px 200px at 0% 110%,rgba(124,92,255,.3),transparent 65%),#121218;position:relative}",
      ".vsa-raffle .thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}",
      ".vsa-raffle .thumb .badges{position:absolute;top:12px;left:12px;display:flex;gap:7px;flex-wrap:wrap;z-index:2}",
      ".vsa-raffle .thumb::after{content:'SORTEO VREK';position:absolute;right:16px;bottom:10px;font-size:22px;font-weight:900;letter-spacing:.04em;color:rgba(255,255,255,.16)}",
      ".vsa-raffle .thumb:has(img)::after{display:none}",
      ".vsa-btn:focus-visible,.vsa-tab:focus-visible{outline:2px solid #fff;outline-offset:2px}",
      ".vsa-tablewrap{scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.25) transparent}",
      ".vsa-raffle .body{padding:16px 18px;display:flex;flex-direction:column;gap:8px;flex:1}",
      ".vsa-raffle .title{font-size:17px;font-weight:900;letter-spacing:-.01em;line-height:1.25}",
      ".vsa-meta{color:var(--mut);font-size:12.5px;line-height:1.65}",
      ".vsa-meta b{color:var(--txt)}",
      ".vsa-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;padding-top:10px}",
      ".vsa-kpis{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin-bottom:16px}",
      ".vsa-kpi{background:linear-gradient(160deg,rgba(255,255,255,.045),rgba(255,255,255,.015));border:1px solid var(--line);border-radius:18px;padding:16px}",
      ".vsa-kpi .label{font-size:10.5px;font-weight:900;letter-spacing:.14em;text-transform:uppercase;color:var(--faint)}",
      ".vsa-kpi .num{font-size:30px;font-weight:900;letter-spacing:-.03em;margin-top:6px}",
      ".vsa-kpi .sub{color:var(--mut);font-size:12px;font-weight:650;margin-top:2px}",
      ".vsa-tablewrap{overflow-x:auto;border:1px solid var(--line);border-radius:16px}",
      ".vsa table{width:100%;border-collapse:collapse;font-size:13.5px;min-width:560px}",
      ".vsa th{text-align:left;font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--faint);padding:11px 13px;border-bottom:1px solid var(--line);background:rgba(255,255,255,.02)}",
      ".vsa td{padding:11px 13px;border-bottom:1px solid rgba(255,255,255,.05);vertical-align:middle}",
      ".vsa tr:last-child td{border-bottom:0}",
      ".vsa-search{display:flex;align-items:center;gap:9px;background:var(--card);border:1px solid var(--line);border-radius:13px;padding:0 14px;flex:1;min-width:min(300px,100%)}",
      ".vsa-search input{background:none;border:0;outline:none;padding:12px 0;width:100%;font-size:14px;color:var(--txt);font-family:inherit}",
      ".vsa-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}",
      ".vsa-field{display:flex;flex-direction:column;gap:7px}",
      ".vsa-field.full{grid-column:1/-1}",
      ".vsa-field label{font-size:11px;font-weight:900;letter-spacing:.09em;text-transform:uppercase;color:var(--faint)}",
      ".vsa-field .help{font-size:12px;color:var(--faint);line-height:1.45;font-weight:600}",
      ".vsa-field input,.vsa-field textarea,.vsa-field select{background:rgba(0,0,0,.35);border:1px solid var(--line);border-radius:13px;padding:12px 14px;font-size:14.5px;outline:none;color:var(--txt);font-family:inherit;width:100%;color-scheme:dark}",
      ".vsa-field select option{background:#17171f}",
      ".vsa-field input:focus,.vsa-field textarea:focus,.vsa-field select:focus{border-color:rgba(229,9,20,.65);box-shadow:0 0 0 4px rgba(229,9,20,.13)}",
      ".vsa-inline{display:flex;gap:9px}.vsa-inline>*{flex:1;min-width:0}",
      ".vsa-check{display:flex;align-items:center;gap:11px;background:rgba(0,0,0,.3);border:1px solid var(--line);border-radius:13px;padding:12px 14px;cursor:pointer;font-weight:750;font-size:13.5px}",
      ".vsa-check input{width:19px;height:19px;accent-color:var(--red);flex:none}",
      ".vsa-prize{border:1px solid var(--line);border-radius:16px;padding:16px;margin-bottom:12px;background:rgba(255,255,255,.02)}",
      ".vsa-prize .phead{display:flex;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap}",
      ".vsa-prize .phead b{font-size:14px;font-weight:900}",
      ".vsa-row{display:flex;align-items:center;gap:12px;padding:11px 0;border-bottom:1px solid rgba(255,255,255,.05);flex-wrap:wrap}",
      ".vsa-row:last-child{border-bottom:0}",
      ".vsa-row .grow{flex:1;min-width:180px}",
      ".vsa-row .t{font-weight:800;font-size:14px;word-break:break-all}",
      ".vsa-row .s{color:var(--faint);font-size:12.5px;margin-top:2px;line-height:1.5}",
      ".vsa-tabs{display:flex;gap:8px;flex-wrap:wrap}",
      ".vsa-tab{padding:8px 15px;border-radius:99px;background:var(--card);border:1px solid var(--line);font-weight:800;font-size:13px;color:var(--mut);cursor:pointer;font-family:inherit}",
      ".vsa-tab.on{background:var(--red);color:#fff;border-color:transparent}",
      ".vsa-modal{position:fixed;inset:0;background:rgba(0,0,0,.68);backdrop-filter:blur(8px);z-index:200;display:grid;place-items:center;padding:20px}",
      ".vsa-modal .box{width:min(520px,100%);background:#14141a;border:1px solid var(--line);border-radius:24px;padding:26px;box-shadow:0 40px 90px rgba(0,0,0,.6)}",
      ".vsa-modal h3{font-size:18px;font-weight:900;margin:0 0 9px}",
      ".vsa-modal p{color:var(--mut);font-size:14px;line-height:1.6;margin:0 0 14px}",
      ".vsa-modal textarea{width:100%;background:rgba(0,0,0,.35);border:1px solid var(--line);border-radius:13px;padding:12px 14px;font-size:14px;color:var(--txt);font-family:inherit;outline:none;resize:vertical;margin-bottom:14px}",
      ".vsa-modal .macts{display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap}",
      ".vsa-toast{position:fixed;left:50%;bottom:26px;transform:translate(-50%,80px);background:#1d1d26;border:1px solid rgba(255,255,255,.1);color:#fff;font-weight:750;font-size:14px;padding:14px 20px;border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.55);z-index:210;transition:.35s cubic-bezier(.2,.8,.2,1);max-width:min(560px,92vw);text-align:center;font-family:Manrope,system-ui,sans-serif}",
      ".vsa-toast.show{transform:translate(-50%,0)}",
      ".vsa-actions{display:grid;grid-template-columns:1fr 1fr}",
      ".vsa-actions .vsa-btn{width:100%;white-space:nowrap}",
      "@media(max-width:700px){.vsa-grid{grid-template-columns:1fr}.vsa-card{padding:16px}}",
      "@media(max-width:420px){.vsa-actions{grid-template-columns:1fr}}"
    ].join("\n");
    document.head.appendChild(st);
  }

  /* ---------- toast + confirmación propios ---------- */
  var toastEl = null, toastTimer = null;
  function toast(msg) {
    if (!toastEl) { toastEl = document.createElement("div"); toastEl.className = "vsa-toast"; document.body.appendChild(toastEl); }
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 4400);
  }
  /* confirmBox({title, body, okLabel, danger, promptLabel, promptPlaceholder}) -> Promise<string|null>
     Sin prompt: resuelve "" si confirma, null si cancela. Con prompt: el texto (puede ser ""). */
  function confirmBox(opts) {
    return new Promise(function (resolve) {
      var wrap = document.createElement("div");
      wrap.className = "vsa vsa-modal";
      wrap.innerHTML =
        '<div class="box" role="dialog" aria-modal="true"><h3>' + esc(opts.title) + "</h3><p>" + esc(opts.body) + "</p>" +
        (opts.promptLabel
          ? '<label style="display:block;font-size:11px;font-weight:900;letter-spacing:.09em;text-transform:uppercase;color:var(--faint);margin-bottom:7px">' + esc(opts.promptLabel) + "</label>" +
            '<textarea rows="2" placeholder="' + esc(opts.promptPlaceholder || "") + '"></textarea>'
          : "") +
        '<div class="macts"><button class="vsa-btn ghost" data-m="cancel">Cancelar</button>' +
        '<button class="vsa-btn ' + (opts.danger ? "" : "green") + '" data-m="ok">' + esc(opts.okLabel || "Confirmar") + "</button></div></div>";
      document.body.appendChild(wrap);
      var ta = wrap.querySelector("textarea");
      if (ta) ta.focus();
      function done(val) { wrap.remove(); resolve(val); }
      wrap.addEventListener("click", function (e) {
        if (e.target === wrap) return done(null);
        var b = e.target.closest("[data-m]");
        if (!b) return;
        if (b.dataset.m === "cancel") return done(null);
        done(ta ? ta.value.trim() : "");
      });
      wrap.addEventListener("keydown", function (e) { if (e.key === "Escape") done(null); });
    });
  }

  /* ---------- lectura defensiva de filas del backend ---------- */
  function entriesCount(r) {
    var v = firstOf(r, ["entries_count", "entry_count", "apuntados", "total_entries", "participants_count", "count"]);
    return v == null ? null : Number(v);
  }
  function prizesSummary(r) {
    if (Array.isArray(r.prizes) && r.prizes.length) {
      return r.prizes.map(function (p) {
        return num(p.winners_count || 1) + "× " + tierLabel(p.tier) + " · " + durLabel(p.duration_days);
      }).join("  ·  ");
    }
    var txt = firstOf(r, ["prizes_summary", "prize_summary", "premios"]);
    if (txt) return String(txt);
    var pc = firstOf(r, ["prizes_count", "prize_count"]);
    var wc = firstOf(r, ["winners_count", "total_winners"]);
    if (pc != null || wc != null) return num(pc || 0) + " premio(s) · " + num(wc || 0) + " ganador(es)";
    return "Sin premios definidos";
  }
  function previewUrl(id) { return PREVIEW_BASE + encodeURIComponent(id); }

  var ACTIONS = {
    publish:         { label: "Publicar / abrir cupos", cls: "green",  title: "Publicar y abrir cupos",
                       body: "El sorteo se vuelve público en vorek.lat/app/sorteos y la gente podrá apuntarse. ¿Seguro?" },
    close:           { label: "Cerrar cupos", cls: "ghost", title: "Cerrar cupos",
                       body: "Nadie más podrá apuntarse. Los ya apuntados quedan dentro. ¿Seguro?" },
    start_countdown: { label: "Iniciar cuenta regresiva", cls: "violet", title: "Iniciar cuenta regresiva",
                       body: "Arranca la cuenta regresiva pública con la duración configurada y luego el sorteo en vivo. ¿Seguro?" },
    start_live:      { label: "Iniciar sorteo en vivo ahora", cls: "", title: "Iniciar el sorteo EN VIVO ahora",
                       body: "Se cierra la entrada y empieza la revelación de finalistas/ganadores en vivo, sin esperar la fecha programada. Esto no se puede deshacer. ¿Seguro?" },
    finish:          { label: "Finalizar sorteo", cls: "green", title: "Finalizar sorteo",
                       body: "Se cierra el sorteo, quedan los ganadores definitivos y se activan sus membresías. ¿Seguro?" },
    cancel:          { label: "Cancelar sorteo", cls: "danger", danger: true, title: "Cancelar sorteo",
                       body: "El sorteo se cancela y deja de mostrarse. Los apuntados no ganan nada. ¿Seguro?" },
    duplicate:       { label: "Duplicar", cls: "ghost", title: "Duplicar sorteo",
                       body: "Se crea una copia nueva en BORRADOR privado (sin apuntados ni ganadores) para editarla tranquila. ¿Seguro?" },
    remind:          { label: "Avisar a apuntados", cls: "ghost", title: "Enviar aviso in-app a los apuntados",
                       body: "Cada apuntado recibe una notificación dentro de VREK sobre este sorteo. ¿Enviar ahora?" }
  };
  /* acciones visibles según estado */
  function actionsFor(status) {
    switch (normStatus(status)) {
      case "draft":     return ["publish", "duplicate", "cancel"];
      case "open":      return ["close", "start_countdown", "start_live", "remind", "duplicate", "cancel"];
      case "closed":    return ["publish", "start_countdown", "start_live", "remind", "duplicate", "cancel"];
      case "countdown": return ["start_live", "remind", "cancel"];
      case "live":      return ["finish", "cancel"];
      case "finished":  return ["duplicate"];
      case "cancelled": return ["duplicate"];
      default:          return ["duplicate"];
    }
  }
  function actionButtons(r, small) {
    return actionsFor(r.status).map(function (a) {
      var m = ACTIONS[a];
      return '<button class="vsa-btn ' + m.cls + (small ? " small" : "") + '" data-act="raffle-action" data-action="' + a +
        '" data-id="' + esc(r.id) + '" data-title="' + esc(r.title || "") + '"' + (S.busy ? " disabled" : "") + ">" + esc(m.label) + "</button>";
    }).join("");
  }

  /* ---------- vista: lista ---------- */
  function listHtml() {
    var head =
      '<div class="vsa-head"><h3>Sorteos VREK</h3>' +
      '<span class="vsa-chip amber">Nuevo = borrador privado</span><div class="vsa-spacer"></div>' +
      '<button class="vsa-btn ghost small" data-act="reload"' + (S.busy ? " disabled" : "") + ">Actualizar</button>" +
      '<button class="vsa-btn violet small" data-act="new-template">Usar plantilla 1 semana</button>' +
      '<button class="vsa-btn small" data-act="new">+ Nuevo sorteo</button></div>' +
      '<div class="vsa-note blue">Regla de la casa: <b>los admins nunca participan</b> y <b>quien ganó en alguno de los últimos 3 sorteos queda fuera</b> del siguiente. ' +
      "Nada se publica solo: cada sorteo nace en borrador y solo tú lo abres.</div>";
    if (!S.listLoaded) return head + '<div class="vsa-card vsa-empty">Cargando sorteos…</div>';
    if (!S.list.length) {
      return head + '<div class="vsa-card vsa-empty">Todavía no hay sorteos.<br>Crea el primero: nace en <b>borrador privado</b>, lo revisas con la vista previa y lo publicas cuando quieras.</div>';
    }
    var cards = S.list.map(function (r) {
      var st = normStatus(r.status);
      var count = entriesCount(r);
      var max = r.max_entries ? " / " + num(r.max_entries) : "";
      return '<article class="vsa-raffle">' +
        '<div class="thumb">' + (r.image_url ? '<img src="' + esc(r.image_url) + '" alt="" loading="lazy" onerror="this.remove()">' : "") +
        '<div class="badges">' + statusChip(r.status) +
        (st === "draft" ? '<span class="vsa-chip amber">Solo tú lo ves</span>' : "") + "</div></div>" +
        '<div class="body"><div class="title">' + esc(r.title || "Sorteo sin título") + "</div>" +
        '<div class="vsa-meta">Apuntados: <b>' + (count == null ? "—" : num(count)) + max + "</b>" +
        (r.allow_repeat_winners ? " · puede repetir ganadores" : " · sin repetir ganadores") + "<br>" +
        "Premios: " + esc(prizesSummary(r)) + "<br>" +
        "Cupos: <b>" + fmtShort(r.opens_at) + "</b> → <b>" + fmtShort(r.closes_at) + "</b><br>" +
        "Sorteo en vivo: <b>" + fmtD(r.starts_at) + "</b></div>" +
        '<div class="vsa-actions">' +
        (String(r.title || "").indexOf("Plantilla —") === 0 ? '<button class="vsa-btn violet small" data-act="new-template">Usar plantilla</button>' : "") +
        '<button class="vsa-btn small" data-act="open" data-id="' + esc(r.id) + '">Ver detalle</button>' +
        '<button class="vsa-btn ghost small" data-act="edit" data-id="' + esc(r.id) + '">Editar</button>' +
        '<a class="vsa-btn ghost small" href="' + esc(previewUrl(r.id)) + '" target="_blank" rel="noopener">Vista previa ↗</a>' +
        "</div>" +
        '<div class="vsa-actions" style="padding-top:2px">' + actionButtons(r, true) + "</div>" +
        "</div></article>";
    }).join("");
    return head + '<div class="vsa-grid">' + cards + "</div>";
  }

  /* ---------- vista: detalle ---------- */
  function entryStatusChip(s) {
    s = String(s || "").toLowerCase();
    if (s === "disqualified" || s === "descalificado" || s === "excluded" || s === "excluido")
      return '<span class="vsa-chip red">Descalificado</span>';
    if (s === "winner" || s === "ganador") return '<span class="vsa-chip amber">Ganador</span>';
    if (s === "finalist" || s === "finalista") return '<span class="vsa-chip violet">Finalista</span>';
    return '<span class="vsa-chip green">Apuntado</span>';
  }
  function isDisqualified(e) {
    var s = String(e.status || "").toLowerCase();
    return s === "disqualified" || s === "descalificado" || s === "excluded" || s === "excluido";
  }
  function filteredEntries() {
    var entries = (S.detail && S.detail.entries) || [];
    var q = S.entryQ.trim().toLowerCase();
    return entries.filter(function (e) {
      if (S.entryFilter === "activos" && isDisqualified(e)) return false;
      if (S.entryFilter === "descalificados" && !isDisqualified(e)) return false;
      if (q && String(e.email || "").toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
  }
  function entriesTableHtml() {
    var list = filteredEntries();
    if (!list.length) return '<div class="vsa-empty">Nadie coincide con ese filtro todavía.</div>';
    var rows = list.map(function (e) {
      var dq = isDisqualified(e);
      var reason = firstOf(e, ["disqualify_reason", "reason", "motivo"]);
      return "<tr><td><b>" + esc(e.email || "—") + "</b>" +
        (reason ? '<div style="color:var(--faint);font-size:12px;margin-top:2px">Motivo: ' + esc(reason) + "</div>" : "") + "</td>" +
        "<td>" + entryStatusChip(e.status) + "</td>" +
        "<td>" + fmtD(e.entered_at || e.created_at) + "</td>" +
        "<td>" + (e.tier_at_entry ? tierChip(e.tier_at_entry) : '<span class="vsa-chip">Sin membresía</span>') + "</td>" +
        '<td style="text-align:right;white-space:nowrap">' +
        (dq
          ? '<button class="vsa-btn green small" data-act="entry-restore" data-id="' + esc(e.id) + '" data-email="' + esc(e.email || "") + '"' + (S.busy ? " disabled" : "") + ">Reinstaurar</button>"
          : '<button class="vsa-btn danger small" data-act="entry-disqualify" data-id="' + esc(e.id) + '" data-email="' + esc(e.email || "") + '"' + (S.busy ? " disabled" : "") + ">Descalificar</button>") +
        "</td></tr>";
    }).join("");
    return '<div class="vsa-tablewrap"><table><thead><tr><th>Correo (completo, solo Admin)</th><th>Estado</th><th>Se apuntó</th><th>Nivel al apuntarse</th><th></th></tr></thead><tbody>' + rows + "</tbody></table></div>";
  }

  function peopleRows(list, kind) {
    if (!list || !list.length) {
      return '<div class="vsa-empty">' + (kind === "winners" ? "Aún no hay ganadores: aparecen cuando el sorteo se revela." : "Aún no hay finalistas.") + "</div>";
    }
    return list.map(function (w, i) {
      var prizeTitle = firstOf(w, ["prize_title", "title", "premio"]);
      var tier = firstOf(w, ["tier", "prize_tier"]);
      var days = firstOf(w, ["duration_days", "prize_duration_days", "days"]);
      var until = firstOf(w, ["activated_until", "membership_until", "expires_at", "active_until", "until"]);
      var pos = firstOf(w, ["position", "rank", "place"]);
      return '<div class="vsa-row"><span class="vsa-chip ' + (kind === "winners" ? "amber" : "violet") + '">' +
        (kind === "winners" ? "🏆 " : "") + "#" + esc(pos != null ? pos : i + 1) + "</span>" +
        '<div class="grow"><div class="t">' + esc(w.email || "—") + "</div>" +
        '<div class="s">' + esc(prizeTitle || "Premio") + (tier ? " · " + esc(tierLabel(tier)) : "") +
        (days ? " · " + esc(durLabel(days)) : "") +
        (until ? " · activado hasta <b>" + fmtD(until) + "</b>" : " · activación pendiente") + "</div></div>" +
        (tier ? tierChip(tier) : "") + "</div>";
    }).join("");
  }

  function excludedHtml(detail) {
    var ex = detail.excluded_recent_winners || [];
    var r = detail.raffle || {};
    /* ventana exacta: de los sorteos fuente que devuelve el backend */
    var byRaffle = {};
    ex.forEach(function (x) {
      var key = String(x.raffle_title || "Sorteo anterior") + "|" + String(x.finished_at || "");
      if (!byRaffle[key]) byRaffle[key] = { title: x.raffle_title || "Sorteo anterior", finished_at: x.finished_at, emails: [] };
      byRaffle[key].emails.push(x.email);
    });
    var sources = Object.keys(byRaffle).map(function (k) { return byRaffle[k]; })
      .sort(function (a, b) { return new Date(b.finished_at || 0) - new Date(a.finished_at || 0); });
    var winFrom = firstOf(r, ["excluded_from", "exclusion_from"]);
    var winTo = firstOf(r, ["excluded_to", "exclusion_to"]);
    var windowTxt;
    if (winFrom || winTo) {
      windowTxt = "Ventana de exclusión: <b>" + fmtD(winFrom) + "</b> → <b>" + fmtD(winTo) + "</b> (últimos 3 sorteos finalizados).";
    } else if (sources.length) {
      var newest = sources[0], oldest = sources[sources.length - 1];
      windowTxt = "Ventana exacta: ganadores de los <b>" + sources.length + " sorteo(s)</b> finalizados entre <b>" +
        fmtD(oldest.finished_at) + "</b> («" + esc(oldest.title) + "») y <b>" + fmtD(newest.finished_at) +
        "</b> («" + esc(newest.title) + "») — los últimos 3 sorteos. Quedan fuera de este.";
    } else {
      windowTxt = "Ventana: últimos 3 sorteos finalizados. Todavía no hay ganadores anteriores que excluir (o no hay 3 sorteos finalizados aún).";
    }
    var body = sources.length
      ? sources.map(function (src) {
          return '<div class="vsa-row"><div class="grow"><div class="t">«' + esc(src.title) + "»</div>" +
            '<div class="s">Finalizó ' + fmtD(src.finished_at) + " · " + num(src.emails.length) + " ganador(es) excluido(s) de este sorteo</div>" +
            '<div class="s" style="word-break:break-all">' + src.emails.map(esc).join(" · ") + "</div></div>" +
            '<span class="vsa-chip red">fuera</span></div>';
        }).join("")
      : '<div class="vsa-empty">Nadie excluido por sorteos anteriores en este momento.</div>';
    return '<div class="vsa-note">' + windowTxt + "<br>Además, <b>las cuentas admin nunca participan</b>, ganen o no antes.</div>" + body;
  }

  function auditHtml(detail) {
    var audit = detail.audit || [];
    if (!audit.length) return '<div class="vsa-empty">Sin movimientos registrados todavía.</div>';
    return audit.map(function (a) {
      var action = firstOf(a, ["action", "event", "tipo"]) || "movimiento";
      var actor = firstOf(a, ["actor_email", "actor", "by_email", "email"]);
      var when = firstOf(a, ["created_at", "at", "fecha"]);
      var det = firstOf(a, ["detail", "details", "description", "note", "meta"]);
      if (det && typeof det === "object") { try { det = JSON.stringify(det); } catch (e) { det = ""; } }
      return '<div class="vsa-row"><span class="vsa-chip">' + esc(action) + "</span>" +
        '<div class="grow"><div class="t" style="font-size:13px">' + esc(actor || "Sistema") + "</div>" +
        (det ? '<div class="s" style="word-break:break-word">' + esc(String(det).slice(0, 300)) + "</div>" : "") + "</div>" +
        '<span style="color:var(--faint);font-size:12.5px;white-space:nowrap">' + fmtD(when) + "</span></div>";
    }).join("");
  }

  function detailHtml() {
    var d = S.detail || {};
    var r = d.raffle || {};
    var entries = d.entries || [];
    var active = entries.filter(function (e) { return !isDisqualified(e); }).length;
    var dq = entries.length - active;
    var st = normStatus(r.status);
    var prizes = (d.prizes || []).map(function (p) {
      return '<div class="vsa-row"><div class="grow"><div class="t">' + esc(p.title || "Premio") + "</div>" +
        '<div class="s">' + esc(p.description || "") + "</div></div>" +
        tierChip(p.tier) + '<span class="vsa-chip">' + num(p.winners_count || 1) + " ganador(es)</span>" +
        '<span class="vsa-chip green">' + esc(durLabel(p.duration_days)) + "</span></div>";
    }).join("") || '<div class="vsa-empty">Sin premios definidos. Edita el sorteo y añade al menos uno.</div>';

    return '<div class="vsa-head"><button class="vsa-btn ghost small" data-act="back">← Sorteos</button>' +
      "<h3>" + esc(r.title || "Sorteo") + "</h3>" + statusChip(r.status) +
      (st === "draft" ? '<span class="vsa-chip amber">Borrador · nada público</span>' : "") +
      '<div class="vsa-spacer"></div>' +
      '<a class="vsa-btn ghost small" href="' + esc(previewUrl(r.id)) + '" target="_blank" rel="noopener">Vista previa privada ↗</a>' +
      '<button class="vsa-btn ghost small" data-act="edit" data-id="' + esc(r.id) + '">Editar</button>' +
      '<button class="vsa-btn ghost small" data-act="reload-detail" data-id="' + esc(r.id) + '"' + (S.busy ? " disabled" : "") + ">Actualizar</button></div>" +

      (st === "draft"
        ? '<div class="vsa-note">Este sorteo está en <b>borrador</b>: no aparece en la web ni en las apps. La vista previa solo la ves tú como admin; ' +
          "cuando esté listo, pulsa <b>Publicar / abrir cupos</b>.</div>"
        : "") +

      '<div class="vsa-kpis">' +
      '<div class="vsa-kpi"><div class="label">Apuntados</div><div class="num">' + num(active) + "</div>" +
      '<div class="sub">' + (r.max_entries ? "de " + num(r.max_entries) + " cupos" : "sin límite de cupos") + (dq ? " · " + num(dq) + " descalificado(s)" : "") + "</div></div>" +
      '<div class="vsa-kpi"><div class="label">Cupos</div><div class="num" style="font-size:19px;line-height:1.35">' + fmtShort(r.opens_at) + "<br>→ " + fmtShort(r.closes_at) + "</div></div>" +
      '<div class="vsa-kpi"><div class="label">Sorteo en vivo</div><div class="num" style="font-size:19px;line-height:1.35">' + fmtD(r.starts_at) + "</div>" +
      '<div class="sub">cuenta regresiva ' + num(r.countdown_seconds || 0) + " s · revelación " + num(r.reveal_seconds || 0) + " s</div></div>" +
      '<div class="vsa-kpi"><div class="label">Ganadores</div><div class="num">' + num((d.winners || []).length) + "</div>" +
      '<div class="sub">' + num((d.finalists || []).length) + " finalista(s) · repetir ganadores: " + (r.allow_repeat_winners ? "sí" : "no") + "</div></div>" +
      "</div>" +

      '<div class="vsa-card"><h3>Acciones del sorteo</h3><div class="vsa-hint">Cada acción pide confirmación. Publicar lo hace visible; iniciar en vivo cierra la entrada al instante.</div>' +
      '<div class="vsa-actions" style="margin:0;padding:0">' + actionButtons(r, false) + "</div></div>" +

      '<div class="vsa-card"><h3>Premios</h3><div class="vsa-hint">Membresía que se activa sola al ganar, por la duración indicada.</div>' + prizes + "</div>" +

      '<div class="vsa-card"><h3>Ganadores</h3><div class="vsa-hint">Correo completo visible solo aquí, en el Admin. Nunca se publica entero.</div>' +
      peopleRows(d.winners, "winners") + "</div>" +

      '<div class="vsa-card"><h3>Finalistas</h3><div class="vsa-hint">Los que llegaron a la ronda final de la revelación en vivo.</div>' +
      peopleRows(d.finalists, "finalists") + "</div>" +

      '<div class="vsa-card"><h3>Apuntados (' + num(entries.length) + ')</h3>' +
      '<div class="vsa-hint">Busca por correo, descalifica o reinstaura con motivo. El CSV sale con correo completo: guárdalo como dato privado.</div>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:13px">' +
      '<label class="vsa-search"><input id="vsa-entry-q" placeholder="Buscar por correo…" value="' + esc(S.entryQ) + '"></label>' +
      '<div class="vsa-tabs">' +
      [["todos", "Todos"], ["activos", "Activos"], ["descalificados", "Descalificados"]].map(function (t) {
        return '<button class="vsa-tab' + (S.entryFilter === t[0] ? " on" : "") + '" data-act="entry-filter" data-filter="' + t[0] + '">' + t[1] + "</button>";
      }).join("") + "</div>" +
      '<button class="vsa-btn ghost small" data-act="export-csv">Exportar CSV</button></div>' +
      '<div id="vsa-entries">' + entriesTableHtml() + "</div></div>" +

      '<div class="vsa-card"><h3>Excluidos por los últimos 3 sorteos</h3>' +
      '<div class="vsa-hint">Regla de Frailin aplicada por el servidor al apuntarse y al sortear.</div>' +
      excludedHtml(d) + "</div>" +

      '<div class="vsa-card"><h3>Historial / auditoría</h3><div class="vsa-hint">Todo lo que ha pasado con este sorteo, en orden.</div>' +
      auditHtml(d) + "</div>";
  }

  /* ---------- vista: crear / editar ---------- */
  function blankPrize() {
    return { tier: "plus", winners_count: 1, dur_amount: 1, dur_unit: "months", title: "", description: "" };
  }
  function blankForm() {
    var now = new Date();
    var open = new Date(now.getTime() + 3600e3);
    var close = new Date(now.getTime() + 7 * 86400e3);
    var start = new Date(close.getTime() + 3600e3);
    return {
      id: null, title: "", description: "", image_url: "", rules: "",
      opens_at: toLocalInput(open), closes_at: toLocalInput(close), starts_at: toLocalInput(start),
      countdown_amount: 60, countdown_unit: "seconds",
      reveal_amount: 30, reveal_unit: "seconds",
      max_entries: "", allow_repeat_winners: false,
      prizes: [blankPrize()]
    };
  }
  function templateForm() {
    var f = blankForm();
    f.title = "Sorteo VREK: 1 semana de Pro, Fan y Plus";
    f.description = "¡Se armó el sorteo en VREK! Apúntate gratis y participa por 1 semana de membresía: un ganador se lleva VREK Pro, otro VREK Fan y otro VREK+ Plus.\n\nSolo tienes que apuntarte con tu cuenta y estar pendiente al en vivo. Cuando cierre el cupo, la lista queda cerrada y los ganadores salen en directo, con su correo medio censurado para cuidar su privacidad.\n\n¿Ya tienes VREK+? Igual puedes participar: si ganas, te sumamos los 7 días a tu membresía actual. Sin vueltas y sin pagar nada por entrar.";
    f.rules = "Participación totalmente gratis con tu cuenta de VREK.\nUna entrada por cuenta.\nLos administradores no participan.\nQuien haya ganado en alguno de los últimos 3 sorteos queda fuera de este.\nSi ya tienes VREK+, Fan o Pro y ganas, se te suman los 7 días a tu membresía actual.\nAl cerrar los cupos la lista queda cerrada: nadie más puede apuntarse.\nLos ganadores se anuncian en vivo con el correo medio censurado y su premio se activa automáticamente.";
    f.prizes = [
      { tier: "pro", winners_count: 1, dur_amount: 1, dur_unit: "weeks", title: "1 semana de VREK Pro", description: "7 días con todo lo de Fan, nombre dorado animado, canal privado Pro, reacciones exclusivas y prioridad. Si ya tienes membresía, se te suman los 7 días." },
      { tier: "fan", winners_count: 1, dur_amount: 1, dur_unit: "weeks", title: "1 semana de VREK Fan", description: "7 días con todo lo de VREK+, Comunidad VREK básica, marco e insignia Fan y beneficios de Fan. Si ya tienes membresía, se te suman los 7 días." },
      { tier: "plus", winners_count: 1, dur_amount: 1, dur_unit: "weeks", title: "1 semana de VREK+ Plus", description: "7 días sin anuncios, con insignia VREK+, temas y avatares exclusivos y portada personalizada. Si ya tienes membresía, se te suman los 7 días." }
    ];
    return f;
  }
  function formFromDetail(d) {
    var r = d.raffle || {};
    var cd = Number(r.countdown_seconds || 60), rv = Number(r.reveal_seconds || 30);
    return {
      id: r.id, title: r.title || "", description: r.description || "",
      image_url: r.image_url || "", rules: r.rules || "",
      opens_at: toLocalInput(r.opens_at), closes_at: toLocalInput(r.closes_at), starts_at: toLocalInput(r.starts_at),
      countdown_amount: cd % 60 === 0 && cd >= 60 ? cd / 60 : cd,
      countdown_unit: cd % 60 === 0 && cd >= 60 ? "minutes" : "seconds",
      reveal_amount: rv % 60 === 0 && rv >= 60 ? rv / 60 : rv,
      reveal_unit: rv % 60 === 0 && rv >= 60 ? "minutes" : "seconds",
      max_entries: r.max_entries == null ? "" : r.max_entries,
      allow_repeat_winners: !!r.allow_repeat_winners,
      prizes: (d.prizes && d.prizes.length ? d.prizes : [blankPrize()]).map(function (p) {
        var s = splitDuration(p.duration_days);
        return {
          tier: String(p.tier || "plus").toLowerCase(),
          winners_count: p.winners_count || 1,
          dur_amount: s.amount, dur_unit: s.unit,
          title: p.title || "", description: p.description || ""
        };
      })
    };
  }
  function prizeFormHtml(p, i) {
    var days = joinDuration(p.dur_amount, p.dur_unit);
    return '<div class="vsa-prize" data-prize="' + i + '">' +
      '<div class="phead"><b>Premio ' + (i + 1) + "</b>" + tierChip(p.tier) +
      '<span class="vsa-chip green">' + esc(durLabel(days)) + "</span>" +
      '<div class="vsa-spacer"></div>' +
      '<button class="vsa-btn danger small" data-act="prize-remove" data-i="' + i + '">Quitar premio</button></div>' +
      '<div class="vsa-form">' +
      '<div class="vsa-field"><label>Nivel de membresía</label><select data-pf="tier">' +
      ["plus", "fan", "pro"].map(function (t) {
        return '<option value="' + t + '"' + (p.tier === t ? " selected" : "") + ">" + esc(TIER_LABEL[t]) + "</option>";
      }).join("") + "</select></div>" +
      '<div class="vsa-field"><label>Cuántos ganan este premio</label>' +
      '<input type="number" min="1" step="1" data-pf="winners_count" value="' + esc(p.winners_count) + '"></div>' +
      '<div class="vsa-field"><label>Duración de la membresía</label><div class="vsa-inline">' +
      '<input type="number" min="1" step="1" data-pf="dur_amount" value="' + esc(p.dur_amount) + '">' +
      '<select data-pf="dur_unit">' +
      [["days", "días"], ["weeks", "semanas"], ["months", "meses"], ["custom", "personalizado (días)"]].map(function (u) {
        return '<option value="' + u[0] + '"' + (p.dur_unit === u[0] ? " selected" : "") + ">" + u[1] + "</option>";
      }).join("") + "</select></div>" +
      '<div class="help">Se guarda como <b>' + num(days) + " días</b> (1 semana = 7 días, 1 mes = 30 días).</div></div>" +
      '<div class="vsa-field"><label>Título del premio</label>' +
      '<input data-pf="title" placeholder="Ej.: 1 mes de VREK Pro" value="' + esc(p.title) + '"></div>' +
      '<div class="vsa-field full"><label>Descripción del premio</label>' +
      '<input data-pf="description" placeholder="Qué incluye, en una línea" value="' + esc(p.description) + '"></div>' +
      "</div></div>";
  }
  function formHtml() {
    var f = S.form;
    var isNew = !f.id;
    function secField(name, label, amount, unit, help) {
      return '<div class="vsa-field"><label>' + label + '</label><div class="vsa-inline">' +
        '<input type="number" min="1" step="1" data-f="' + name + '_amount" value="' + esc(amount) + '">' +
        '<select data-f="' + name + '_unit">' +
        '<option value="seconds"' + (unit === "seconds" ? " selected" : "") + ">segundos</option>" +
        '<option value="minutes"' + (unit === "minutes" ? " selected" : "") + ">minutos</option></select></div>" +
        '<div class="help">' + help + "</div></div>";
    }
    return '<div class="vsa-head"><button class="vsa-btn ghost small" data-act="back">← Sorteos</button>' +
      "<h3>" + (isNew ? "Nuevo sorteo" : "Editar sorteo") + "</h3>" +
      (isNew ? '<span class="vsa-chip amber">Nace en borrador privado</span>' : "") +
      '<span class="vsa-dirty" id="vsa-dirty">Sin cambios</span>' +
      '<div class="vsa-spacer"></div>' +
      (f.id ? '<a class="vsa-btn ghost small" href="' + esc(previewUrl(f.id)) + '" target="_blank" rel="noopener">Vista previa privada ↗</a>' : "") +
      "</div>" +
      '<div id="vsa-form-err"></div><div id="vsa-server-changed"></div>' +
      '<div class="vsa-note blue">Mientras editas, el refresco automático del Admin <b>no toca este formulario</b>: lo que escribas se queda aquí hasta que pulses Guardar.</div>' +
      (isNew
        ? '<div class="vsa-note">Al guardar queda en <b>borrador</b>: nadie lo ve en la web ni en las apps. Lo revisas con la vista previa privada (solo admin) y lo publicas desde el detalle cuando quieras.</div>'
        : '<div class="vsa-note blue">La vista previa solo la ves tú como admin mientras esté en borrador. Guardar cambios no publica nada por sí solo.</div>') +
      '<div class="vsa-card"><h3>Datos del sorteo</h3><div class="vsa-hint">Lo que verá la gente en vorek.lat/app/sorteos cuando lo publiques.</div>' +
      '<div class="vsa-form">' +
      '<div class="vsa-field full"><label>Título *</label><input data-f="title" placeholder="Ej.: Sorteo de aniversario VREK" value="' + esc(f.title) + '"></div>' +
      '<div class="vsa-field full"><label>Descripción</label><textarea data-f="description" rows="3" placeholder="Cuenta de qué va el sorteo, con gancho">' + esc(f.description) + "</textarea></div>" +
      '<div class="vsa-field full"><label>Imagen (URL, opcional)</label><input data-f="image_url" placeholder="https://… (portada del sorteo)" value="' + esc(f.image_url) + '">' +
      (f.image_url ? '<img src="' + esc(f.image_url) + '" alt="" style="max-width:340px;width:100%;border-radius:14px;border:1px solid var(--line)" onerror="this.remove()">' : "") + "</div>" +
      '<div class="vsa-field full"><label>Reglas</label><textarea data-f="rules" rows="4" placeholder="Una regla por línea. Recuerda: admins fuera y ganadores de los últimos 3 sorteos fuera (eso lo aplica el sistema solo).">' + esc(f.rules) + "</textarea></div>" +
      "</div></div>" +

      '<div class="vsa-card"><h3>Fechas y ritmo en vivo</h3><div class="vsa-hint">Horas en tu hora local; se guardan convertidas para que cada quien las vea en la suya.</div>' +
      '<div class="vsa-form">' +
      '<div class="vsa-field"><label>Apertura de cupos</label><input type="datetime-local" data-f="opens_at" value="' + esc(f.opens_at) + '"></div>' +
      '<div class="vsa-field"><label>Cierre de cupos</label><input type="datetime-local" data-f="closes_at" value="' + esc(f.closes_at) + '"></div>' +
      '<div class="vsa-field"><label>Inicio del sorteo en vivo</label><input type="datetime-local" data-f="starts_at" value="' + esc(f.starts_at) + '"></div>' +
      '<div class="vsa-field"><label>Cupos máximos (opcional)</label><input type="number" min="1" step="1" data-f="max_entries" placeholder="Vacío = sin límite" value="' + esc(f.max_entries) + '"></div>' +
      secField("countdown", "Duración de la cuenta regresiva", f.countdown_amount, f.countdown_unit, "Tiempo de espera en pantalla antes de revelar.") +
      secField("reveal", "Duración de la revelación", f.reveal_amount, f.reveal_unit, "Tiempo que dura la animación de finalistas/ganadores.") +
      '<div class="vsa-field"><label>Repetir ganadores</label>' +
      '<label class="vsa-check"><input type="checkbox" data-f="allow_repeat_winners"' + (f.allow_repeat_winners ? " checked" : "") + ">" +
      "<span>Una misma persona puede ganar más de un premio en este sorteo</span></label>" +
      '<div class="help">Apagado = cada ganador sale una sola vez. La exclusión de ganadores de los últimos 3 sorteos aplica igual.</div></div>' +
      "</div></div>" +

      '<div class="vsa-card"><h3>Premios</h3><div class="vsa-hint">Cada premio activa una membresía sola al ganar. Elige nivel, cuántos ganan y por cuánto tiempo (días, semanas, meses o días personalizados).</div>' +
      f.prizes.map(prizeFormHtml).join("") +
      '<button class="vsa-btn ghost small" data-act="prize-add">+ Añadir premio</button></div>' +

      '<div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:flex-end">' +
      '<button class="vsa-btn ghost" data-act="back">Cancelar</button>' +
      '<button class="vsa-btn" data-act="save"' + (S.busy ? " disabled" : "") + ">" +
      (S.busy ? "Guardando…" : isNew ? "Guardar borrador privado" : "Guardar cambios") + "</button></div>";
  }
  /* lee el formulario del DOM a S.form (para no perder nada al repintar) */
  function syncForm() {
    if (!S.root || !S.form) return;
    S.root.querySelectorAll("[data-f]").forEach(function (el) {
      var k = el.dataset.f;
      S.form[k] = el.type === "checkbox" ? el.checked : el.value;
    });
    S.root.querySelectorAll("[data-prize]").forEach(function (box) {
      var p = S.form.prizes[Number(box.dataset.prize)];
      if (!p) return;
      box.querySelectorAll("[data-pf]").forEach(function (el) { p[el.dataset.pf] = el.value; });
    });
  }
  /* ---------- borrador local: nunca lo pisa un refresco ---------- */
  function formSnapshot() { try { return JSON.stringify(S.form || {}); } catch (e) { return ""; } }
  function raffleSig(r) {
    if (!r) return "";
    return [r.status, r.title, r.opens_at, r.closes_at, r.starts_at, r.updated_at || ""].join("|");
  }
  function updateDirtyUi() {
    if (!S.root) return;
    var el = S.root.querySelector("#vsa-dirty");
    if (el) {
      el.textContent = S.formDirty ? "● Cambios sin guardar" : "Sin cambios";
      el.classList.toggle("on", !!S.formDirty);
    }
    var sc = S.root.querySelector("#vsa-server-changed");
    if (sc && S.serverChanged && !sc.firstChild) {
      sc.innerHTML = '<div class="vsa-note">Ojo: este sorteo cambió en el servidor mientras editabas. ' +
        'Tu borrador <b>no se tocó</b>. Si guardas, se aplica lo que ves aquí; si cancelas, queda lo del servidor.</div>';
    }
  }
  function markDirty() {
    S.formDirty = formSnapshot() !== S.formSnapshot;
    updateDirtyUi();
  }
  function openForm(form, baseRaffle) {
    S.form = form;
    S.formSnapshot = formSnapshot();
    S.formDirty = false;
    S.serverChanged = false;
    S.formBaseSig = raffleSig(baseRaffle);
    S.lastServerCheck = Date.now();
    S.view = "form"; S.error = "";
    paint(true);
    window.scrollTo({ top: 0 });
  }
  /* salir del formulario con cambios sin guardar pide confirmación */
  function guardLeave(next) {
    if (S.view !== "form" || !S.formDirty) { next(); return; }
    confirmBox({
      title: "Cambios sin guardar",
      body: "Tienes cambios en el sorteo que aún no guardaste. Si sales ahora, se pierden. ¿Salir sin guardar?",
      okLabel: "Salir sin guardar", danger: true
    }).then(function (ok) {
      if (ok === null) return;
      S.formDirty = false; S.serverChanged = false;
      next();
    });
  }
  function showFormError(msg) {
    S.error = msg || "";
    if (S.view === "form" && S.root) {
      var box = S.root.querySelector("#vsa-form-err");
      if (box) {
        box.innerHTML = msg ? '<div class="vsa-err">' + esc(msg) + "</div>" : "";
        if (msg) box.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
    }
    paint(true);
  }
  function setSaveBusy(busy) {
    S.busy = busy;
    if (!S.root) return;
    var b = S.root.querySelector("[data-act='save']");
    if (b) {
      b.disabled = busy;
      b.textContent = busy ? "Guardando…" : (S.form && S.form.id ? "Guardar cambios" : "Guardar borrador privado");
    }
  }
  /* chequeo ligero (1/min, el ritmo del refresco del Admin): ¿cambió el
     sorteo en el servidor mientras editas? Solo avisa; jamás pisa el borrador. */
  function checkServerChanged() {
    if (S.view !== "form" || !S.form || !S.form.id || S.serverChanged) return;
    if (Date.now() - S.lastServerCheck < 55000) return;
    S.lastServerCheck = Date.now();
    rpc("raffle_admin_list").then(function (data) {
      var list = Array.isArray(data) ? data : (data && data.raffles) || [];
      var cur = null;
      list.forEach(function (r) { if (String(r.id) === String(S.form.id)) cur = r; });
      if (cur && S.formBaseSig && raffleSig(cur) !== S.formBaseSig) {
        S.serverChanged = true;
        updateDirtyUi();
      }
    }).catch(function () { /* sin red: silencio, el borrador sigue intacto */ });
  }
  function formPayload() {
    var f = S.form;
    function secs(amount, unit) {
      var n = Math.max(1, Math.round(Number(amount) || 0));
      return unit === "minutes" ? n * 60 : n;
    }
    var payload = {
      title: String(f.title || "").trim(),
      description: String(f.description || "").trim(),
      image_url: String(f.image_url || "").trim() || null,
      rules: String(f.rules || "").trim(),
      opens_at: fromLocalInput(f.opens_at),
      closes_at: fromLocalInput(f.closes_at),
      starts_at: fromLocalInput(f.starts_at),
      countdown_seconds: secs(f.countdown_amount, f.countdown_unit),
      reveal_seconds: secs(f.reveal_amount, f.reveal_unit),
      max_entries: f.max_entries === "" || f.max_entries == null ? null : Math.max(1, Math.round(Number(f.max_entries))),
      allow_repeat_winners: !!f.allow_repeat_winners,
      prizes: f.prizes.map(function (p) {
        return {
          tier: String(p.tier || "plus").toLowerCase(),
          winners_count: Math.max(1, Math.round(Number(p.winners_count) || 1)),
          duration_days: joinDuration(p.dur_amount, p.dur_unit),
          title: String(p.title || "").trim() || (tierLabel(p.tier) + " · " + durLabel(joinDuration(p.dur_amount, p.dur_unit))),
          description: String(p.description || "").trim()
        };
      })
    };
    if (f.id) payload.id = f.id;
    return payload;
  }
  function validateForm(p) {
    if (!p.title) return "Ponle un título al sorteo.";
    if (!p.opens_at || !p.closes_at || !p.starts_at) return "Completa apertura, cierre de cupos e inicio del sorteo.";
    if (new Date(p.closes_at) <= new Date(p.opens_at)) return "El cierre de cupos tiene que ser después de la apertura.";
    if (new Date(p.starts_at) < new Date(p.closes_at)) return "El sorteo en vivo no puede empezar antes de que cierren los cupos.";
    if (!p.prizes.length) return "Añade al menos un premio.";
    for (var i = 0; i < p.prizes.length; i++) {
      if (!p.prizes[i].duration_days || p.prizes[i].duration_days < 1) return "El premio " + (i + 1) + " necesita una duración válida.";
    }
    if (p.image_url && !/^https?:\/\//i.test(p.image_url)) return "La imagen tiene que ser una URL http(s) válida o quedar vacía.";
    return "";
  }

  /* ---------- pintado y datos ---------- */
  function paint(force) {
    if (!S.root) return;
    /* Formulario abierto: un refresco automático NUNCA lo repinta.
       Antes, el refresco de 60 s del Admin llamaba a render() y esto
       reconstruía el formulario desde el estado viejo: se perdía lo
       escrito y el foco. Solo se actualizan los avisos en su sitio. */
    if (!force && S.view === "form" && S.form && S.root.querySelector("[data-f='title']")) {
      updateDirtyUi();
      return;
    }
    var html = "";
    if (S.error && S.view !== "form") html += '<div class="vsa-err">' + esc(S.error) + "</div>";
    html += S.view === "detail" ? detailHtml() : S.view === "form" ? formHtml() : listHtml();
    if (!force && html === S.lastHtml && S.root.firstChild) return;
    S.lastHtml = html;
    S.root.innerHTML = '<div class="vsa">' + html + "</div>";
    if (S.view === "form") {
      updateDirtyUi();
      if (S.error) showFormError(S.error);
    }
  }
  function fail(e) {
    var msg = "No se pudo: " + (e && e.message ? e.message : String(e)) +
      " · Revisa tu sesión de Admin y que el backend de sorteos esté publicado.";
    if (S.view === "form") { setSaveBusy(false); showFormError(msg); return; }
    S.error = msg;
    paint(true);
  }
  function loadList() {
    if (S.view === "form") return Promise.resolve(); /* editando: la lista espera */
    S.busy = true; paint();
    return rpc("raffle_admin_list").then(function (data) {
      S.list = Array.isArray(data) ? data : (data && data.raffles) || [];
      S.listLoaded = true; S.error = ""; S.busy = false; paint();
    }).catch(function (e) { S.busy = false; S.listLoaded = true; fail(e); });
  }
  function openDetail(id) {
    S.formDirty = false; S.serverChanged = false;
    S.busy = true; S.view = "detail"; S.entryQ = ""; S.entryFilter = "todos"; paint(true);
    return rpc("raffle_admin_get", { p_id: id }).then(function (data) {
      S.detail = data || {}; S.error = ""; S.busy = false; paint();
    }).catch(function (e) { S.busy = false; fail(e); });
  }
  function doAction(id, action, title) {
    var m = ACTIONS[action];
    if (!m) return;
    confirmBox({
      title: m.title + (title ? " — «" + title + "»" : ""),
      body: m.body, okLabel: m.label, danger: !!m.danger
    }).then(function (ok) {
      if (ok === null) return;
      S.busy = true; paint();
      rpc("raffle_admin_action", { p_id: id, p_action: action }).then(function (data) {
        S.busy = false;
        var msgs = {
          publish: "Sorteo publicado: cupos abiertos 🎟️",
          close: "Cupos cerrados.",
          start_countdown: "Cuenta regresiva en marcha ⏳",
          start_live: "¡Sorteo EN VIVO! 🔴",
          finish: "Sorteo finalizado y membresías activadas 🏆",
          cancel: "Sorteo cancelado.",
          duplicate: "Copia creada en borrador privado.",
          remind: "Aviso enviado a los apuntados 📣"
        };
        toast(msgs[action] || "Listo.");
        var newId = data && (data.id || data.new_id || (typeof data === "string" ? data : null));
        if (action === "duplicate" && newId && newId !== id) return openDetail(newId);
        if (S.view === "detail" && S.detail && S.detail.raffle && String(S.detail.raffle.id) === String(id)) return openDetail(id);
        S.view = "list"; return loadList();
      }).catch(function (e) { S.busy = false; fail(e); });
    });
  }
  function doEntry(entryId, disqualify, email) {
    confirmBox({
      title: (disqualify ? "Descalificar a " : "Reinstaurar a ") + (email || "esta persona"),
      body: disqualify
        ? "Queda fuera de este sorteo y no puede ganar. El motivo queda guardado en el historial."
        : "Vuelve a estar dentro del sorteo con su apunte original.",
      okLabel: disqualify ? "Descalificar" : "Reinstaurar",
      danger: disqualify,
      promptLabel: disqualify ? "Motivo (queda en el historial)" : "Nota (opcional)",
      promptPlaceholder: disqualify ? "Ej.: cuenta duplicada / incumplió las reglas" : "Ej.: fue un error, vuelve dentro"
    }).then(function (reason) {
      if (reason === null) return;
      if (disqualify && !reason) { toast("Escribe el motivo para descalificar."); return; }
      S.busy = true; paint();
      rpc("raffle_admin_entry", {
        p_entry_id: entryId,
        p_status: disqualify ? "disqualified" : "entered",
        p_reason: reason || null
      }).then(function () {
        S.busy = false;
        toast(disqualify ? "Descalificado." : "Reinstaurado, vuelve dentro ✅");
        var rid = S.detail && S.detail.raffle && S.detail.raffle.id;
        if (rid) return openDetail(rid);
      }).catch(function (e) { S.busy = false; fail(e); });
    });
  }
  function exportCsv() {
    var entries = (S.detail && S.detail.entries) || [];
    var r = (S.detail && S.detail.raffle) || {};
    function cell(v) { return '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"'; }
    var lines = [["correo", "estado", "se_apunto", "nivel_al_apuntarse", "motivo"].join(",")];
    entries.forEach(function (e) {
      lines.push([e.email, e.status, e.entered_at || e.created_at, e.tier_at_entry || "",
        firstOf(e, ["disqualify_reason", "reason", "motivo"]) || ""].map(cell).join(","));
    });
    var blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "sorteo-" + String(r.title || r.id || "vrek").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + "-apuntados.csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    toast("CSV descargado con " + num(entries.length) + " apuntado(s).");
  }
  function saveForm() {
    syncForm();
    var payload = formPayload();
    var err = validateForm(payload);
    if (err) { showFormError(err); return; }
    var isNew = !payload.id;
    showFormError("");
    setSaveBusy(true);
    rpc("raffle_admin_save", { p: payload }).then(function (data) {
      setSaveBusy(false);
      S.formDirty = false; S.serverChanged = false;
      S.formSnapshot = formSnapshot();
      var id = data && (data.id || (typeof data === "string" ? data : null)) || payload.id;
      toast(isNew ? "Borrador guardado, privado. Revísalo y publícalo cuando quieras 🎟️" : "Cambios guardados ✅");
      if (id) return openDetail(id);
      S.view = "list"; return loadList();
    }).catch(function (e) { setSaveBusy(false); fail(e); });
  }

  /* ---------- eventos (delegados, una sola vez por contenedor) ---------- */
  function onClick(e) {
    var b = e.target.closest("[data-act]");
    if (!b || b.disabled) return;
    var act = b.dataset.act;
    if (act === "reload") { guardLeave(function () { S.view = "list"; loadList(); }); }
    else if (act === "back") { guardLeave(function () { S.view = "list"; S.error = ""; loadList(); }); }
    else if (act === "new") { guardLeave(function () { openForm(blankForm(), null); }); }
    else if (act === "new-template") { guardLeave(function () { openForm(templateForm(), null); toast("Plantilla cargada: solo cambia fechas y tiempos 🎟️"); }); }
    else if (act === "open") { guardLeave(function () { openDetail(b.dataset.id); window.scrollTo({ top: 0 }); }); }
    else if (act === "reload-detail") { openDetail(b.dataset.id); }
    else if (act === "edit") {
      guardLeave(function () {
        if (S.detail && S.detail.raffle && String(S.detail.raffle.id) === String(b.dataset.id)) {
          openForm(formFromDetail(S.detail), S.detail.raffle);
        } else {
          S.busy = true; paint();
          rpc("raffle_admin_get", { p_id: b.dataset.id }).then(function (data) {
            S.detail = data || {}; S.busy = false;
            openForm(formFromDetail(S.detail), S.detail.raffle);
          }).catch(function (err) { S.busy = false; fail(err); });
        }
      });
    }
    else if (act === "raffle-action") { doAction(b.dataset.id, b.dataset.action, b.dataset.title); }
    else if (act === "entry-disqualify") { doEntry(b.dataset.id, true, b.dataset.email); }
    else if (act === "entry-restore") { doEntry(b.dataset.id, false, b.dataset.email); }
    else if (act === "entry-filter") {
      S.entryFilter = b.dataset.filter;
      S.root.querySelectorAll("[data-act='entry-filter']").forEach(function (t) {
        t.classList.toggle("on", t.dataset.filter === S.entryFilter);
      });
      var box = S.root.querySelector("#vsa-entries");
      if (box) box.innerHTML = entriesTableHtml();
    }
    else if (act === "export-csv") { exportCsv(); }
    else if (act === "prize-add") { syncForm(); S.form.prizes.push(blankPrize()); paint(true); markDirty(); }
    else if (act === "prize-remove") {
      syncForm();
      if (S.form.prizes.length <= 1) { toast("El sorteo necesita al menos un premio."); return; }
      S.form.prizes.splice(Number(b.dataset.i), 1); paint(true); markDirty();
    }
    else if (act === "save") { saveForm(); }
  }
  function onInput(e) {
    if (e.target.id === "vsa-entry-q") {
      S.entryQ = e.target.value;
      var box = S.root.querySelector("#vsa-entries");
      if (box) box.innerHTML = entriesTableHtml(); /* sin repintar todo: no se pierde el foco */
      return;
    }
    /* cada tecla entra al borrador local y marca cambios, sin repintar nada */
    if (S.view === "form" && e.target.matches && e.target.matches("[data-f],[data-pf]")) {
      syncForm();
      markDirty();
    }
  }
  function onChange(e) {
    if (S.view !== "form" || !e.target.matches || !e.target.matches("[data-f],[data-pf]")) return;
    syncForm();
    markDirty();
    /* unidad/nivel de un premio: actualizar chips y ayuda en su sitio,
       sin reconstruir el formulario ni perder el foco */
    if (e.target.matches("[data-pf='dur_unit'],[data-pf='dur_amount'],[data-pf='tier']")) {
      var box = e.target.closest("[data-prize]");
      if (box) {
        var p = S.form.prizes[Number(box.dataset.prize)];
        var days = joinDuration(p.dur_amount, p.dur_unit);
        var chips = box.querySelectorAll(".phead .vsa-chip");
        if (chips[0]) { chips[0].className = "vsa-chip " + ({ plus: "red", fan: "blue", pro: "amber" }[p.tier] || ""); chips[0].textContent = tierLabel(p.tier); }
        if (chips[1]) chips[1].textContent = durLabel(days);
        var help = box.querySelector(".help b");
        if (help) help.textContent = num(days) + " días";
      }
    }
  }

  /* ---------- montaje ---------- */
  function render(el) {
    injectCss();
    if (!el) el = document.querySelector("[data-sorteos-admin]");
    if (!el) return;
    if (S.root !== el) {
      if (S.view === "form" && S.form) syncForm(); /* rescatar lo escrito si el monolito repintó #view */
      S.root = el;
      if (!el.dataset.vsaBound) {
        el.dataset.vsaBound = "1";
        el.addEventListener("click", onClick);
        el.addEventListener("input", onInput);
        el.addEventListener("change", onChange);
      }
      /* contenedor nuevo (p. ej. el Admin repintó #view): recuperar la vista
         actual con el borrador tal cual estaba, sin recargar datos */
      if (S.view === "detail" && S.detail) { paint(true); return; }
      if (S.view === "form" && S.form) { paint(true); return; }
      S.view = "list";
      paint(true);
      loadList();
      return;
    }
    /* mismo contenedor: esto lo llama el refresco automático del Admin
       (cada 60 s). Editando, no se toca el formulario; solo el aviso
       ligero de cambio en servidor. En lista/detalle, paint() no
       repinta si el HTML no cambió. */
    if (S.view === "form" && S.form) { checkServerChanged(); updateDirtyUi(); return; }
    paint();
    if (!S.listLoaded && S.view === "list") loadList();
  }

  window.addEventListener("beforeunload", function (e) {
    if (S.view === "form" && S.formDirty) { e.preventDefault(); e.returnValue = ""; }
  });

  window.VrekSorteosAdmin = { render: render, reload: loadList, formSafe: true };

  /* auto-montaje si el coordinador dejó el contenedor en el HTML */
  function autoMount() {
    var el = document.querySelector("[data-sorteos-admin]");
    if (el && S.root !== el) render(el);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
  else autoMount();
  /* por si el contenedor aparece después (render del monolito) */
  if (window.MutationObserver) {
    var mo = new MutationObserver(function () {
      var el = document.querySelector("[data-sorteos-admin]");
      if (el && S.root !== el) render(el);
      else if (el && !el.firstChild) paint(true);
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }
})();
