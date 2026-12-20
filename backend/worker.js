// Ahl Al-Quran Academy backend — Cloudflare Workers + D1, recordings in Backblaze B2 (private, S3-compatible).
// Secrets (Cloudflare Worker secrets only, never in code/files/chat):
//   SESSION_SECRET, ADMIN_PIN, B2_KEY_ID, B2_APPLICATION_KEY, B2_BUCKET, B2_ENDPOINT, B2_REGION
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');
async function sha256hex(s){ return hex(await crypto.subtle.digest('SHA-256', typeof s==='string'?enc.encode(s):s)); }
async function hmac(key, msg){ const k = await crypto.subtle.importKey('raw', typeof key==='string'?enc.encode(key):key, {name:'HMAC',hash:'SHA-256'}, false, ['sign']); return crypto.subtle.sign('HMAC', k, enc.encode(msg)); }
function timingSafe(a,b){ a=String(a||''); b=String(b||''); if(a.length!==b.length) return false; let d=0; for(let i=0;i<a.length;i++) d|=a.charCodeAt(i)^b.charCodeAt(i); return d===0; }
async function pinHash(pin, salt){
  const km = await crypto.subtle.importKey('raw', enc.encode(westernDigits(pin).trim()), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name:'PBKDF2', salt: fromB64u(salt), iterations: 20000, hash:'SHA-256'}, km, 256);
  return b64u(bits);
}
function newSalt(){ return b64u(crypto.getRandomValues(new Uint8Array(16))); }
function monthKey(d=new Date()){ return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}`; }
function json(data, status=200){ return new Response(JSON.stringify(data), {status, headers:{'content-type':'application/json; charset=utf-8','access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,PUT,DELETE,OPTIONS'}}); }
function err(msg,status=400,extra={}){ return json({ok:false,error:msg,...extra},status); }
async function body(req){ try{ return await req.json(); }catch{ return {}; } }
async function makeToken(env, claims, ttlSec=90*24*3600){
  const payload = {...claims, exp: Math.floor(Date.now()/1000)+ttlSec};
  const p = b64u(enc.encode(JSON.stringify(payload)));
  const sig = b64u(await hmac(env.SESSION_SECRET, p));
  return `${p}.${sig}`;
}
async function readToken(env, token){
  if(!token || !env.SESSION_SECRET) return null;
  const [p,sig] = String(token).split('.'); if(!p||!sig) return null;
  const expect = b64u(await hmac(env.SESSION_SECRET, p));
  if(!timingSafe(sig,expect)) return null;
  let payload; try{ payload=JSON.parse(new TextDecoder().decode(fromB64u(p))); }catch{ return null; }
  if(!payload.exp || payload.exp < Math.floor(Date.now()/1000)) return null;
  return payload;
}
async function auth(req, env){
  const h = req.headers.get('authorization')||'';
  return readToken(env, h.startsWith('Bearer ')?h.slice(7):null);
}
function b2Configured(env){ return !!(env.B2_KEY_ID && env.B2_APPLICATION_KEY && env.B2_BUCKET && env.B2_ENDPOINT && env.B2_REGION); }
async function b2Fetch(env, method, key, fetchBody, contentType){
  // AWS SigV4 against Backblaze B2 S3-compatible endpoint. Bucket stays private; only this Worker holds the key.
  const host = env.B2_ENDPOINT.replace(/^https?:\/\//,'').replace(/\/$/,'');
  const path = `/${env.B2_BUCKET}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g,'');
  const dateStamp = amzDate.slice(0,8);
  const payloadHash = await sha256hex(fetchBody ? new Uint8Array(fetchBody) : new Uint8Array());
  const headers = {host, 'x-amz-content-sha256':payloadHash, 'x-amz-date':amzDate};
  if(contentType) headers['content-type']=contentType;
  if(fetchBody) headers['content-length']=String(fetchBody.byteLength);
  const signedHeaders = Object.keys(headers).sort().join(';');
  const canonicalHeaders = Object.keys(headers).sort().map(k=>`${k}:${headers[k]}\n`).join('');
  const canonical = [method,path,'',canonicalHeaders,signedHeaders,payloadHash].join('\n');
  const scope = `${dateStamp}/${env.B2_REGION}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256',amzDate,scope,await sha256hex(canonical)].join('\n');
  let k = await hmac('AWS4'+env.B2_APPLICATION_KEY, dateStamp);
  k = await hmac(k, env.B2_REGION); k = await hmac(k,'s3'); k = await hmac(k,'aws4_request');
  const signature = hex(await hmac(k,toSign));
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${env.B2_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return fetch(`https://${host}${path}`, {method, headers, body: fetchBody});
}
async function getStudent(env,id){ return env.DB.prepare('SELECT * FROM students WHERE id=?').bind(id).first(); }
// Phone numbers are stored normalized (Egyptian local form 01xxxxxxxxx when applicable)
// so login and in-app dialing match however the number was typed (+20, 0020, spaces).
// Egyptian keyboards often type Arabic-Indic digits (٠١٢٣٤٥٦٧٨٩); treat them
// exactly like Western digits everywhere a phone number or PIN is entered.
function westernDigits(s){ return String(s??'').replace(/[٠-٩]/g,c=>'٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[۰-۹]/g,c=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(c)); }
function normalizePhone(raw){
  if(raw===undefined||raw===null) return null;
  let d=westernDigits(raw).replace(/[^\d+]/g,'');
  if(d.startsWith('+')) d=d.slice(1);
  if(d.startsWith('0020')) d='0'+d.slice(4);
  else if(d.startsWith('20')&&d.length===12) d='0'+d.slice(2);
  d=d.replace(/\D/g,'');
  // A mobile typed without its leading zero (1xxxxxxxxx) is the same number.
  if(/^1\d{9}$/.test(d)) d='0'+d;
  return d||null;
}
// Names match however they were typed: extra spaces, hamza forms, ة/ه, ي/ى,
// diacritics and tatweel do not block sign-in (unique match required).
function normalizeName(s){
  return westernDigits(s).trim().replace(/\s+/g,' ')
    .replace(/[ً-ٰٟـ]/g,'')
    .replace(/[إأآٱ]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/ؤ/g,'و').replace(/ئ/g,'ي');
}
function validPhone(p){ return !!p && /^01\d{9}$/.test(p); }
async function phoneTaken(env,phone,exceptRole,exceptId){
  if(!phone) return false;
  const t=await env.DB.prepare('SELECT id FROM teachers WHERE phone=?').bind(phone).first();
  if(t&&!(exceptRole==='teacher'&&exceptId===t.id)) return true;
  const s=await env.DB.prepare('SELECT id FROM students WHERE phone=?').bind(phone).first();
  if(s&&!(exceptRole==='student'&&exceptId===s.id)) return true;
  return false;
}
// Phone numbers stay with the administration only: non-admin views carry
// just the last two digits for confirmation, never the full number.
function phoneLast2(phone){ return phone?String(phone).slice(-2):null; }
// Administration controls phone visibility; default hidden (admin only, last two digits).
async function showPhoneEnabled(env){
  try{ const r=await env.DB.prepare("SELECT value FROM settings WHERE key='show_phone'").first(); return !!r&&r.value==='1'; }
  catch(e){ return false; }
}
async function ensureFeatureTables(env){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS certificates (
    id TEXT PRIMARY KEY, student_id TEXT NOT NULL, student_name TEXT NOT NULL,
    teacher_id TEXT, teacher_name TEXT, publisher_role TEXT NOT NULL, publisher_id TEXT NOT NULL,
    publisher_name TEXT NOT NULL, caption TEXT, b2_key TEXT NOT NULL, content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0, width INTEGER NOT NULL DEFAULT 0, height INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending', visible INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_certificates_created ON certificates(created_at)').run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, sender_role TEXT NOT NULL, sender_id TEXT NOT NULL,
    sender_name TEXT NOT NULL, kind TEXT NOT NULL, body TEXT, b2_key TEXT, content_type TEXT,
    duration_seconds INTEGER NOT NULL DEFAULT 0, size_bytes INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'stored', created_at INTEGER NOT NULL)`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_chat_messages_created ON chat_messages(id)').run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS chat_teacher_permissions (
    teacher_id TEXT PRIMARY KEY, can_send INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)`).run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)').run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS admin_notices (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL,
    visible INTEGER NOT NULL DEFAULT 1, starts_at INTEGER, expires_at INTEGER,
    sort_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_admin_notices_order ON admin_notices(visible,sort_order,created_at)').run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS student_complaints (
    id TEXT PRIMARY KEY, student_id TEXT NOT NULL, student_name TEXT NOT NULL,
    teacher_id TEXT, teacher_name TEXT, body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_student_complaints_created ON student_complaints(created_at)').run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS direct_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, teacher_id TEXT NOT NULL, student_id TEXT NOT NULL,
    sender_role TEXT NOT NULL, sender_id TEXT NOT NULL, sender_name TEXT NOT NULL,
    kind TEXT NOT NULL, body TEXT, b2_key TEXT, content_type TEXT,
    duration_seconds INTEGER NOT NULL DEFAULT 0, size_bytes INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'stored', read_at INTEGER, created_at INTEGER NOT NULL)`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_direct_pair ON direct_messages(teacher_id,student_id,id)').run();
}
async function chatOpenEnabled(env){
  await ensureFeatureTables(env);
  const r=await env.DB.prepare("SELECT value FROM settings WHERE key='chat_open'").first();
  return !r || r.value!=='0';
}
async function teacherCanSendChat(env,teacherId){
  await ensureFeatureTables(env);
  const r=await env.DB.prepare('SELECT can_send FROM chat_teacher_permissions WHERE teacher_id=?').bind(teacherId).first();
  return !r || r.can_send!==0;
}
async function chatPermissions(env){
  await ensureFeatureTables(env);
  const rows=(await env.DB.prepare(`SELECT teachers.id, teachers.name, COALESCE(p.can_send,1) AS can_send
    FROM teachers LEFT JOIN chat_teacher_permissions p ON p.teacher_id=teachers.id ORDER BY teachers.name`).all()).results;
  return rows.map(r=>({teacherId:r.id,name:r.name,canSend:r.can_send!==0}));
}
function noticeView(r){
  return {id:r.id,title:r.title,body:r.body,visible:r.visible!==0,startsAt:r.starts_at,expiresAt:r.expires_at,
    sortOrder:r.sort_order,createdAt:r.created_at,updatedAt:r.updated_at};
}
function certificateView(r){
  return {id:r.id,studentId:r.student_id,studentName:r.student_name,teacherId:r.teacher_id,teacherName:r.teacher_name,
    publisherRole:r.publisher_role,publisherId:r.publisher_id,publisherName:r.publisher_name,caption:r.caption||'',
    contentType:r.content_type,sizeBytes:r.size_bytes,width:r.width,height:r.height,visible:r.visible!==0,createdAt:r.created_at};
}
function chatMessageView(r){
  return {id:r.id,senderRole:r.sender_role,senderId:r.sender_id,senderName:r.sender_name,kind:r.kind,
    body:r.body||'',contentType:r.content_type||'',durationSeconds:r.duration_seconds,sizeBytes:r.size_bytes,createdAt:r.created_at};
}
function complaintView(r){
  return {id:r.id,studentId:r.student_id,studentName:r.student_name,teacherId:r.teacher_id,
    teacherName:r.teacher_name||'',body:r.body,status:r.status,createdAt:r.created_at,updatedAt:r.updated_at};
}
function imageExtension(contentType){
  return contentType==='image/png'?'png':contentType==='image/webp'?'webp':'jpg';
}
function validImageBytes(bytes,contentType){
  if(contentType==='image/jpeg') return bytes.length>3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff;
  if(contentType==='image/png') return bytes.length>8&&bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47;
  if(contentType==='image/webp') return bytes.length>12&&String.fromCharCode(...bytes.slice(0,4))==='RIFF'&&String.fromCharCode(...bytes.slice(8,12))==='WEBP';
  return false;
}
function studentView(s,isAdmin=false){ if(!s) return null; const used = s.month_key===monthKey()?s.monthly_used:0; return {id:s.id,name:s.name,...(isAdmin?{phone:s.phone||null}:{}),phoneLast2:phoneLast2(s.phone),hasPhone:!!s.phone,teacherId:s.teacher_id,monthlyQuota:s.monthly_quota,monthlyUsed:used,remaining:Math.max(0,s.monthly_quota-used),needsRenewal: s.monthly_quota<=0 || used>=s.monthly_quota}; }
// A ringing call that nobody answered within 60s is dead: expire it so it
// can never ring again as a phantom incoming call on the next app open.
async function expireStuckCalls(env){
  try{ await env.DB.prepare("UPDATE calls SET status='ended',ended_at=? WHERE status='ringing' AND created_at<?")
    .bind(Date.now(),Date.now()-60*1000).run(); }catch(e){}
}
function canAccessStudent(user,s){ return user && s && (user.role==='admin' || (user.role==='teacher'&&user.personId===s.teacher_id) || (user.role==='student'&&user.personId===s.id)); }

// Optional FCM push for incoming-call ringing when the app is closed.
// Activates only when FCM_PROJECT_ID and FCM_SERVICE_ACCOUNT_JSON secrets are set
// (free Firebase project + google-services.json in the Android app). No-op otherwise.
let fcmTokenCache={token:null,exp:0};
async function fcmAccessToken(env){
  if(fcmTokenCache.token&&fcmTokenCache.exp>Date.now()+60000) return fcmTokenCache.token;
  const sa=JSON.parse(env.FCM_SERVICE_ACCOUNT_JSON);
  const now=Math.floor(Date.now()/1000);
  const head=b64u(enc.encode(JSON.stringify({alg:'RS256',typ:'JWT'})));
  const claim=b64u(enc.encode(JSON.stringify({iss:sa.client_email,scope:'https://www.googleapis.com/auth/firebase.messaging',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600})));
  const pem=sa.private_key.replace(/-----[^-]+-----/g,'').replace(/\s/g,'');
  const key=await crypto.subtle.importKey('pkcs8',fromB64u(pem.replace(/\+/g,'-').replace(/\//g,'_')),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const sig=b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,enc.encode(`${head}.${claim}`)));
  const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:`grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${head}.${claim}.${sig}`});
  if(!r.ok) throw new Error('fcm auth failed');
  const d=await r.json();
  fcmTokenCache={token:d.access_token,exp:Date.now()+(d.expires_in||3600)*1000};
  return d.access_token;
}
async function sendCallPush(env,role,personId,call,callerName){
  if(!env.FCM_PROJECT_ID||!env.FCM_SERVICE_ACCOUNT_JSON) return;
  try{
    const rows=(await env.DB.prepare('SELECT token FROM device_tokens WHERE role=? AND person_id=? ORDER BY updated_at DESC LIMIT 4').bind(role,personId).all()).results;
    if(!rows.length) return;
    const access=await fcmAccessToken(env);
    await Promise.all(rows.map(async row=>{
      try{
        const r=await fetch(`https://fcm.googleapis.com/v1/projects/${env.FCM_PROJECT_ID}/messages:send`,{
          method:'POST',headers:{authorization:`Bearer ${access}`,'content-type':'application/json'},
          // Data-only + high priority wakes the app's own messaging
          // service even when closed, so it can ring full-screen like
          // WhatsApp. A notification payload would only sit in the tray.
          body:JSON.stringify({message:{token:row.token,
            data:{type:'incoming_call',callId:String(call.id),mode:String(call.mode||'voice'),
              callerName:String(callerName||'مكالمة'),sentAt:String(Date.now())},
            android:{priority:'high',ttl:'60s',collapse_key:'call-'+call.id}}})});
        if(!r.ok){
          const text=await r.text().catch(()=>'');
          // Drop dead tokens so ringing never wastes time on them.
          if(text.includes('UNREGISTERED')||text.includes('INVALID_ARGUMENT')){
            await env.DB.prepare('DELETE FROM device_tokens WHERE token=?').bind(row.token).run().catch(()=>{});
          }
        }
      }catch(e){}
    }));
  }catch(e){/* push is best-effort; in-app ringing still works */}
}

// New direct-message notification (data-only; the app shows it and it
// never interferes with incoming-call ringing).
async function sendMessagePush(env,role,personId,senderName,preview){
  if(!env.FCM_PROJECT_ID||!env.FCM_SERVICE_ACCOUNT_JSON) return;
  try{
    const rows=(await env.DB.prepare('SELECT token FROM device_tokens WHERE role=? AND person_id=? ORDER BY updated_at DESC LIMIT 4').bind(role,personId).all()).results;
    if(!rows.length) return;
    const access=await fcmAccessToken(env);
    await Promise.all(rows.map(row=>fetch(`https://fcm.googleapis.com/v1/projects/${env.FCM_PROJECT_ID}/messages:send`,{
      method:'POST',headers:{authorization:`Bearer ${access}`,'content-type':'application/json'},
      body:JSON.stringify({message:{token:row.token,
        data:{type:'direct_message',senderName:String(senderName||'رسالة جديدة'),
          preview:String(preview||'').slice(0,120),sentAt:String(Date.now())},
        android:{priority:'high',ttl:'3600s',collapse_key:'direct-'+role+'-'+personId}}})}).catch(()=>{})));
  }catch(e){}
}

export default {
  async fetch(req, env, ctx){
    const url = new URL(req.url); const path = url.pathname;
    if(req.method==='OPTIONS') return json({ok:true});
    try{
      if(path==='/health') return json({ok:true, service:'ahl-al-quran-academy', b2Configured:b2Configured(env), fcmProjectSet:!!env.FCM_PROJECT_ID, fcmConfigured:!!(env.FCM_PROJECT_ID&&env.FCM_SERVICE_ACCOUNT_JSON)});
      if(path==='/api/app-version' && req.method==='GET'){
        // Auto-update check: report the newest published APK release so the
        // installed app can offer a one-tap update on open. Android still
        // requires the user to approve installing an APK from outside a store.
        try{
          // Use the releases/latest redirect instead of the GitHub API,
          // which rate-limits unauthenticated calls from shared Worker IPs.
          const r=await fetch('https://github.com/ahlelkoraan2030-crypto/ahl-al-quran-academy-app/releases/latest',{redirect:'manual',headers:{'user-agent':'ahl-al-quran-academy'}});
          const loc=r.headers.get('location')||'';
          const m=loc.match(/debug-(\d+)/);
          if(m) return json({ok:true,latestVersion:Number(m[1]),apkUrl:'https://github.com/ahlelkoraan2030-crypto/ahl-al-quran-academy-app/releases/download/debug-'+m[1]+'/app-debug.apk'});
        }catch(e){}
        // Fallback if GitHub is unreachable from the Worker.
        return json({ok:true,latestVersion:15,apkUrl:'https://github.com/ahlelkoraan2030-crypto/ahl-al-quran-academy-app/releases/download/debug-15/app-debug.apk'});
      }
      if(path==='/api/verifyPin' && req.method==='POST'){
        const {role,personId,name,phone,pin:rawPin} = await body(req);
        const pin = westernDigits(rawPin ?? '').trim();
        if(!pin) return err('PIN is required');
        if(role==='admin'){
          if(!env.ADMIN_PIN) return err('Admin PIN secret is not configured',503);
          if(!timingSafe(await sha256hex(pin), await sha256hex(westernDigits(env.ADMIN_PIN).trim()))) return err('Wrong PIN',403);
          return json({ok:true, token:await makeToken(env,{role:'admin',personId:'admin',name:'الإدارة'}), role:'admin', name:'الإدارة'});
        }
        if(role!=='teacher'&&role!=='student') return err('role must be teacher, student or admin');
        const table = role==='teacher'?'teachers':'students';
        const normPhone = normalizePhone(phone);
        let person = personId ? await env.DB.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(personId).first()
                                : normPhone ? await env.DB.prepare(`SELECT * FROM ${table} WHERE phone=?`).bind(normPhone).first()
                                : null;
        if(!person && !normPhone && name){
          const wanted = normalizeName(name);
          const rows = (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results;
          const matches = rows.filter(r=>normalizeName(r.name)===wanted);
          if(matches.length===1) person = matches[0];
        }
        if(!person) return err('Person not found',404);
        if(!timingSafe(await pinHash(pin,person.pin_salt), person.pin_hash)) return err('Wrong PIN',403);
        const claims={role,personId:person.id,name:person.name};
        return json({ok:true, token:await makeToken(env,claims), ...claims, phoneLast2:phoneLast2(person.phone), ...(role==='student'?{student:studentView(person,false)}:{})});
      }
      // Signed recording playback (admin token embedded, short-lived) — checked before bearer auth.
      const playMatch = path.match(/^\/api\/recordings\/([^/]+)\/play$/);
      if(playMatch && req.method==='GET'){
        const claims = await readToken(env, url.searchParams.get('token'));
        if(!claims || claims.role!=='admin' || claims.recordingId!==decodeURIComponent(playMatch[1])) return err('Administration only',403);
        const rec = await env.DB.prepare('SELECT * FROM recordings WHERE id=?').bind(claims.recordingId).first();
        if(!rec) return err('Recording not found',404);
        if(!b2Configured(env)) return err('B2 is not configured',503,{code:'b2_not_configured'});
        const upstream = await b2Fetch(env,'GET',rec.b2_key);
        if(!upstream.ok) return err('Recording fetch failed',502);
        return new Response(upstream.body,{headers:{'content-type':rec.content_type||'application/octet-stream','access-control-allow-origin':'*'}});
      }
      const user = await auth(req,env);
      if(!user) return err('Sign in first',401);
      // A deleted teacher/student loses access immediately, even with an
      // old still-valid session token on their phone.
      if(user.role==='teacher'||user.role==='student'){
        const table=user.role==='teacher'?'teachers':'students';
        const person=await env.DB.prepare(`SELECT id FROM ${table} WHERE id=?`).bind(user.personId).first();
        if(!person) return err('Account deleted by administration',401);
      }
      if(path==='/api/me') return json({ok:true,user:{role:user.role,personId:user.personId,name:user.name}});
      if(path==='/api/refresh' && req.method==='POST'){
        // Persistent sign-in: a still-valid session renews itself, so teacher and
        // student stay signed in on their phone without entering the PIN each time.
        let claims={role:user.role,personId:user.personId,name:user.name}; let last2=null;
        if(user.role==='teacher'||user.role==='student'){
          const table=user.role==='teacher'?'teachers':'students';
          const person=await env.DB.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(user.personId).first();
          if(!person) return err('Person not found',404);
          claims={role:user.role,personId:person.id,name:person.name}; last2=phoneLast2(person.phone);
        }
        return json({ok:true,token:await makeToken(env,claims),...claims,phoneLast2:last2});
      }
      if(path==='/api/device-token' && req.method==='POST'){
        if(user.role!=='teacher'&&user.role!=='student') return err('Teacher or student only',403);
        const {token:deviceToken,platform}=await body(req);
        if(!deviceToken) return err('token is required');
        await env.DB.prepare('INSERT INTO device_tokens(token,role,person_id,platform,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(token) DO UPDATE SET role=excluded.role,person_id=excluded.person_id,platform=excluded.platform,updated_at=excluded.updated_at')
          .bind(String(deviceToken),user.role,user.personId,platform||'android',Date.now()).run();
        return json({ok:true});
      }
      if(path==='/api/my-teacher' && req.method==='GET'){
        if(user.role!=='student') return err('Student only',403);
        const s=await getStudent(env,user.personId);
        if(!s) return err('Student not found',404);
        const t=await env.DB.prepare('SELECT id,name,phone FROM teachers WHERE id=?').bind(s.teacher_id).first();
        // Numbers stay with the administration: a student only ever gets
        // the teacher's name + last two digits, whatever the admin
        // show-numbers toggle says (it only affects admin lists).
        return json({ok:true,teacher:t?{id:t.id,name:t.name,phoneLast2:phoneLast2(t.phone),hasPhone:!!t.phone}:null});
      }
      if(path==='/api/my-students' && req.method==='GET'){
        let rows;
        if(user.role==='admin') rows=(await env.DB.prepare('SELECT * FROM students ORDER BY name').all()).results;
        else if(user.role==='teacher') rows=(await env.DB.prepare('SELECT * FROM students WHERE teacher_id=? ORDER BY name').bind(user.personId).all()).results;
        else { const s=await getStudent(env,user.personId); rows=s?[s]:[]; }
        // Full numbers only in administration responses; teacher/student
        // views carry phoneLast2/hasPhone regardless of the toggle.
        return json({ok:true,students:rows.map(r=>studentView(r,user.role==='admin'))});
      }
      if(path==='/api/my-calls' && req.method==='GET'){
        if(user.role!=='teacher'&&user.role!=='student') return err('Teacher or student only',403);
        await expireStuckCalls(env);
        const col=user.role==='teacher'?'teacher_id':'student_id';
        // Only a real, fresh incoming call rings: still ringing, started in
        // the last 60 seconds, offer sent by the OTHER party (never my own
        // outgoing call), and not already answered/rejected/ended.
        const rows=(await env.DB.prepare(`SELECT calls.*, teachers.name AS teacher_name, students.name AS student_name FROM calls JOIN teachers ON teachers.id=calls.teacher_id JOIN students ON students.id=calls.student_id WHERE calls.${col}=? AND calls.status='ringing' AND calls.created_at>? AND EXISTS (SELECT 1 FROM signals WHERE signals.call_id=calls.id AND signals.type='offer' AND NOT (signals.from_role=? AND signals.from_id=?)) AND NOT EXISTS (SELECT 1 FROM signals WHERE signals.call_id=calls.id AND signals.type IN ('answer','reject','hangup')) ORDER BY calls.created_at DESC LIMIT 5`).bind(user.personId,Date.now()-60*1000,user.role,user.personId).all()).results;
        return json({ok:true,calls:rows.map(c=>({id:c.id,teacherId:c.teacher_id,studentId:c.student_id,mode:c.mode,status:c.status,createdAt:c.created_at,peerName:user.role==='teacher'?c.student_name:c.teacher_name}))});
      }
      if(path==='/api/teachers' && req.method==='GET'){
        if(user.role!=='admin') return err('Administration only',403);
        const rows=(await env.DB.prepare('SELECT id,name,phone FROM teachers ORDER BY name').all()).results;
        return json({ok:true,teachers:rows});
      }
      if(path==='/api/admin/settings' && req.method==='GET'){
        if(user.role!=='admin') return err('Administration only',403);
        return json({ok:true,showPhone:await showPhoneEnabled(env),chatOpen:await chatOpenEnabled(env),chatTeachers:await chatPermissions(env)});
      }
      if(path==='/api/admin/settings' && req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        const d=await body(req);
        await ensureFeatureTables(env);
        if(d.showPhone!==undefined){
          await env.DB.prepare("INSERT INTO settings(key,value) VALUES('show_phone',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(d.showPhone?'1':'0').run();
        }
        if(d.chatOpen!==undefined){
          await env.DB.prepare("INSERT INTO settings(key,value) VALUES('chat_open',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(d.chatOpen?'1':'0').run();
        }
        if(d.chatTeacherId!==undefined){
          const teacher=await env.DB.prepare('SELECT id FROM teachers WHERE id=?').bind(d.chatTeacherId).first();
          if(!teacher) return err('Teacher not found',404);
          await env.DB.prepare(`INSERT INTO chat_teacher_permissions(teacher_id,can_send,updated_at) VALUES(?,?,?)
            ON CONFLICT(teacher_id) DO UPDATE SET can_send=excluded.can_send,updated_at=excluded.updated_at`)
            .bind(d.chatTeacherId,d.chatCanSend?1:0,Date.now()).run();
        }
        return json({ok:true,showPhone:await showPhoneEnabled(env),chatOpen:await chatOpenEnabled(env),chatTeachers:await chatPermissions(env)});
      }
      if((path==='/api/admin/teachers'||path==='/api/admin/students') && req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        const d=await body(req);
        if(!d.name||!d.pin) return err('name and pin are required');
        const phone=normalizePhone(d.phone);
        if(d.phone&&!validPhone(phone)) return err('Invalid phone number');
        if(phone&&await phoneTaken(env,phone)) return err('Phone number already registered',409);
        const id=crypto.randomUUID(); const salt=newSalt(); const hash=await pinHash(d.pin,salt);
        if(path.endsWith('teachers')){
          await env.DB.prepare('INSERT INTO teachers(id,name,phone,pin_salt,pin_hash,created_at) VALUES(?,?,?,?,?,?)').bind(id,d.name,phone,salt,hash,Date.now()).run();
          return json({ok:true,teacher:{id,name:d.name,phone}});
        }
        if(!d.teacherId) return err('teacherId is required');
        const teacher=await env.DB.prepare('SELECT id FROM teachers WHERE id=?').bind(d.teacherId).first();
        if(!teacher) return err('Teacher not found',404);
        const quota=Number(d.monthlyQuota)||0;
        await env.DB.prepare('INSERT INTO students(id,name,phone,teacher_id,pin_salt,pin_hash,monthly_quota,monthly_used,month_key,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
          .bind(id,d.name,phone,d.teacherId,salt,hash,quota,0,monthKey(),Date.now()).run();
        return json({ok:true,student:studentView(await getStudent(env,id),true)});
      }
      if(path==='/api/admin/reset-pin' && req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        const {role,personId,pin}=await body(req);
        if((role!=='teacher'&&role!=='student')||!personId||!pin) return err('role, personId and pin are required');
        const salt=newSalt(); const hash=await pinHash(pin,salt);
        const table=role==='teacher'?'teachers':'students';
        const r=await env.DB.prepare(`UPDATE ${table} SET pin_salt=?,pin_hash=? WHERE id=?`).bind(salt,hash,personId).run();
        if(!r.meta.changes) return err('Person not found',404);
        return json({ok:true});
      }
      if(path==='/api/admin/phone' && req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        const {role,personId,phone:rawPhone}=await body(req);
        if((role!=='teacher'&&role!=='student')||!personId) return err('role and personId are required');
        const phone=normalizePhone(rawPhone);
        if(rawPhone&&!validPhone(phone)) return err('Invalid phone number');
        if(phone&&await phoneTaken(env,phone,role,personId)) return err('Phone number already registered',409);
        const table=role==='teacher'?'teachers':'students';
        const r=await env.DB.prepare(`UPDATE ${table} SET phone=? WHERE id=?`).bind(phone,personId).run();
        if(!r.meta.changes) return err('Person not found',404);
        return json({ok:true,phone});
      }
      if(path==='/api/admin/edit-person' && req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        const d=await body(req);
        const {role,personId}=d;
        if((role!=='teacher'&&role!=='student')||!personId) return err('role and personId are required');
        const table=role==='teacher'?'teachers':'students';
        const person=await env.DB.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(personId).first();
        if(!person) return err('Person not found',404);
        const name=d.name!==undefined?String(d.name).trim():person.name;
        if(!name) return err('name is required');
        const phone=d.phone!==undefined?normalizePhone(d.phone):person.phone;
        if(d.phone&&!validPhone(phone)) return err('Invalid phone number');
        if(phone&&await phoneTaken(env,phone,role,personId)) return err('Phone number already registered',409);
        let salt=person.pin_salt, hash=person.pin_hash;
        if(d.pin){ salt=newSalt(); hash=await pinHash(d.pin,salt); }
        if(role==='teacher'){
          await env.DB.prepare('UPDATE teachers SET name=?,phone=?,pin_salt=?,pin_hash=? WHERE id=?').bind(name,phone,salt,hash,personId).run();
          return json({ok:true,teacher:{id:personId,name,phone}});
        }
        const teacherId=d.teacherId!==undefined?d.teacherId:person.teacher_id;
        const teacher=await env.DB.prepare('SELECT id FROM teachers WHERE id=?').bind(teacherId).first();
        if(!teacher) return err('Teacher not found',404);
        const quota=d.monthlyQuota!==undefined?Number(d.monthlyQuota)||0:person.monthly_quota;
        await env.DB.prepare('UPDATE students SET name=?,phone=?,teacher_id=?,monthly_quota=?,pin_salt=?,pin_hash=? WHERE id=?')
          .bind(name,phone,teacherId,quota,salt,hash,personId).run();
        return json({ok:true,student:studentView(await getStudent(env,personId),true)});
      }
      if(path==='/api/admin/delete-person' && req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        const {role,personId,confirm}=await body(req);
        if(confirm!==true) return err('Confirmation required',400);
        if((role!=='teacher'&&role!=='student')||!personId) return err('role and personId are required');
        const table=role==='teacher'?'teachers':'students';
        const person=await env.DB.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(personId).first();
        if(!person) return err('Person not found',404);
        if(role==='teacher'){
          const studentsOfTeacher=(await env.DB.prepare('SELECT COUNT(*) AS n FROM students WHERE teacher_id=?').bind(personId).first()).n;
          if(studentsOfTeacher>0) return err('Teacher still has students; move or delete them first',409,{students:studentsOfTeacher});
        }
        // Permanent deletion: their recordings (files + rows), calls,
        // signals and device tokens go too, and sign-in stops at once
        // because the person row itself is removed.
        const col=role==='teacher'?'teacher_id':'student_id';
        const recs=(await env.DB.prepare(`SELECT * FROM recordings WHERE ${col}=?`).bind(personId).all()).results;
        for(const rec of recs){
          if(b2Configured(env)){
            const upstream=await b2Fetch(env,'DELETE',rec.b2_key);
            if(!upstream.ok&&upstream.status!==404) return err('Recording delete failed',502);
          }
        }
        await ensureFeatureTables(env);
        const certs=(await env.DB.prepare(role==='student'
          ? 'SELECT * FROM certificates WHERE student_id=?'
          : 'SELECT * FROM certificates WHERE publisher_role=? AND publisher_id=?')
          .bind(...(role==='student'?[personId]:['teacher',personId])).all()).results;
        for(const cert of certs){
          if(b2Configured(env)){
            const upstream=await b2Fetch(env,'DELETE',cert.b2_key);
            if(!upstream.ok&&upstream.status!==404) return err('Certificate delete failed',502);
          }
          await env.DB.prepare('DELETE FROM certificates WHERE id=?').bind(cert.id).run();
        }
        const chatRows=(await env.DB.prepare('SELECT * FROM chat_messages WHERE sender_role=? AND sender_id=?').bind(role,personId).all()).results;
        for(const msg of chatRows){
          if(msg.b2_key&&b2Configured(env)){
            const upstream=await b2Fetch(env,'DELETE',msg.b2_key);
            if(!upstream.ok&&upstream.status!==404) return err('Chat voice delete failed',502);
          }
        }
        await env.DB.prepare('DELETE FROM chat_messages WHERE sender_role=? AND sender_id=?').bind(role,personId).run();
        if(role==='teacher') await env.DB.prepare('DELETE FROM chat_teacher_permissions WHERE teacher_id=?').bind(personId).run();
        try{
          await ensureFeatureTables(env);
          if(role==='student') await env.DB.prepare('DELETE FROM student_complaints WHERE student_id=?').bind(personId).run();
          if(role==='teacher') await env.DB.prepare('UPDATE student_complaints SET teacher_id=NULL WHERE teacher_id=?').bind(personId).run();
        }catch(e){}
        await env.DB.prepare(`DELETE FROM recordings WHERE ${col}=?`).bind(personId).run();
        await env.DB.prepare(`DELETE FROM signals WHERE call_id IN (SELECT id FROM calls WHERE ${col}=?)`).bind(personId).run();
        await env.DB.prepare(`DELETE FROM calls WHERE ${col}=?`).bind(personId).run();
        await env.DB.prepare('DELETE FROM device_tokens WHERE role=? AND person_id=?').bind(role,personId).run();
        await env.DB.prepare(`DELETE FROM ${table} WHERE id=?`).bind(personId).run();
        return json({ok:true,deleted:personId,recordingsDeleted:recs.length});
      }
      if(path==='/api/consumeSession' && req.method==='POST'){
        const {studentId,requestId}=await body(req); const s=await getStudent(env,studentId);
        if(!s) return err('Student not found',404);
        if(!(user.role==='admin'||(user.role==='teacher'&&user.personId===s.teacher_id))) return err("Not this student's teacher",403);
        // Manual deduction by the teacher/admin only, idempotent per tap:
        // the same requestId can never deduct twice.
        await env.DB.prepare('CREATE TABLE IF NOT EXISTS session_deductions (request_id TEXT PRIMARY KEY, student_id TEXT NOT NULL, created_at INTEGER NOT NULL)').run();
        if(requestId){
          const seen=await env.DB.prepare('SELECT request_id FROM session_deductions WHERE request_id=?').bind(String(requestId)).first();
          if(seen){ const cur=studentView(await getStudent(env,studentId)); return json({ok:true,duplicate:true,remaining:cur.remaining,quota:cur.monthlyQuota,needsRenewal:cur.needsRenewal}); }
        }
        const key=monthKey();
        // Atomic: only consume while quota remains in the current month.
        const r=await env.DB.prepare(`UPDATE students SET monthly_used=CASE WHEN month_key=? THEN monthly_used+1 ELSE 1 END, month_key=? WHERE id=? AND monthly_quota>0 AND (month_key<>? OR monthly_used<monthly_quota)`)
          .bind(key,key,studentId,key).run();
        const after=studentView(await getStudent(env,studentId));
        if(!r.meta.changes) return json({ok:false,needsRenewal:true,remaining:0,quota:s.monthly_quota,notify:['admin','teacher','student']});
        if(requestId) await env.DB.prepare('INSERT OR IGNORE INTO session_deductions(request_id,student_id,created_at) VALUES(?,?,?)').bind(String(requestId),studentId,Date.now()).run();
        return json({ok:true,remaining:after.remaining,quota:after.monthlyQuota,needsRenewal:after.needsRenewal});
      }
      if(path==='/api/renewMonth' && req.method==='POST'){
        const {studentId,monthlyQuota}=await body(req); const s=await getStudent(env,studentId);
        if(!s) return err('Student not found',404);
        if(!(user.role==='admin'||(user.role==='teacher'&&user.personId===s.teacher_id))) return err("Not this student's teacher",403);
        const quota = monthlyQuota!==undefined?Number(monthlyQuota)||0:s.monthly_quota;
        await env.DB.prepare('UPDATE students SET monthly_used=0,month_key=?,monthly_quota=? WHERE id=?').bind(monthKey(),quota,studentId).run();
        return json({ok:true,student:studentView(await getStudent(env,studentId),user.role==='admin')});
      }
      if(path==='/api/calls' && req.method==='POST'){
        // Calls start by tapping the paired person's name; the server links
        // the parties internally and never reveals phone numbers.
        const {studentId,mode,phone:rawPhone}=await body(req);
        if(rawPhone) return err('Call by tapping the name; phone numbers stay with the administration',400);
        let s=null;
        if(user.role==='student'){
          s=await getStudent(env,user.personId);
        }else{
          s=await getStudent(env,studentId);
        }
        if(!s) return err('Student not found',404);
        if(!canAccessStudent(user,s)||user.role==='admin') return err('Only the paired teacher and student can call',403);
        const view=studentView(s);
        if(view.needsRenewal) return json({ok:false,needsRenewal:true,notify:['admin','teacher','student'],error:'Monthly sessions finished; renewal required'},409);
        await expireStuckCalls(env);
        const id=crypto.randomUUID();
        await env.DB.prepare('INSERT INTO calls(id,teacher_id,student_id,mode,status,created_at) VALUES(?,?,?,?,?,?)')
          .bind(id,s.teacher_id,s.id,mode==='video'?'video':'voice','ringing',Date.now()).run();
        const teacherRow=await env.DB.prepare('SELECT name FROM teachers WHERE id=?').bind(s.teacher_id).first();
        const callObj={id,teacherId:s.teacher_id,studentId:s.id,mode:mode==='video'?'video':'voice',status:'ringing',peerName:user.role==='teacher'?s.name:(teacherRow?teacherRow.name:null)};
        // Ring the other party's phone even if the app is closed (when FCM is configured).
        // Ring in the background: the caller must not wait on FCM.
        const pushPromise=user.role==='teacher'
          ? sendCallPush(env,'student',s.id,callObj,user.name)
          : sendCallPush(env,'teacher',s.teacher_id,callObj,user.name);
        if(ctx&&ctx.waitUntil) ctx.waitUntil(pushPromise); else await pushPromise;
        return json({ok:true,call:callObj});
      }
      const callMatch=path.match(/^\/api\/calls\/([^/]+)(?:\/(signal|signals|end))?$/);
      if(callMatch){
        const call=await env.DB.prepare('SELECT * FROM calls WHERE id=?').bind(decodeURIComponent(callMatch[1])).first();
        if(!call) return err('Call not found',404);
        const isParty=(user.role==='teacher'&&user.personId===call.teacher_id)||(user.role==='student'&&user.personId===call.student_id);
        if(!isParty) return err('Private call: paired teacher and student only',403);
        const action=callMatch[2];
        if(action==='signal'&&req.method==='POST'){
          const {type,payload}=await body(req);
          if(!type) return err('type is required');
          const r=await env.DB.prepare('INSERT INTO signals(call_id,from_role,from_id,type,payload,created_at) VALUES(?,?,?,?,?,?)')
            .bind(call.id,user.role,user.personId,String(type),JSON.stringify(payload??null),Date.now()).run();
          if(type==='answer') await env.DB.prepare("UPDATE calls SET status='answered' WHERE id=? AND status='ringing'").bind(call.id).run();
          if(type==='reject'||type==='hangup') await env.DB.prepare("UPDATE calls SET status='ended',ended_at=? WHERE id=?").bind(Date.now(),call.id).run();
          return json({ok:true,signalId:r.meta.last_row_id});
        }
        if(action==='signals'&&req.method==='GET'){
          const since=Number(url.searchParams.get('since'))||0;
          const rows=(await env.DB.prepare('SELECT * FROM signals WHERE call_id=? AND id>? AND NOT (from_role=? AND from_id=?) ORDER BY id').bind(call.id,since,user.role,user.personId).all()).results;
          return json({ok:true,signals:rows.map(r=>({id:r.id,fromRole:r.from_role,type:r.type,payload:JSON.parse(r.payload),createdAt:r.created_at}))});
        }
        if(action==='end'&&req.method==='POST'){
          await env.DB.prepare("UPDATE calls SET status='ended',ended_at=? WHERE id=?").bind(Date.now(),call.id).run();
          return json({ok:true});
        }
        const peerRow=user.role==='teacher'
          ? await env.DB.prepare('SELECT name FROM students WHERE id=?').bind(call.student_id).first()
          : await env.DB.prepare('SELECT name FROM teachers WHERE id=?').bind(call.teacher_id).first();
        return json({ok:true,call:{id:call.id,teacherId:call.teacher_id,studentId:call.student_id,mode:call.mode,status:call.status,peerName:peerRow?peerRow.name:null}});
      }


      // ---- Administration notices on the home page: every signed-in user
      // sees active visible notices; only administration manages them.
      if(path==='/api/notices' && req.method==='GET'){
        await ensureFeatureTables(env);
        const now=Date.now();
        const rows=user.role==='admin'
          ? (await env.DB.prepare('SELECT * FROM admin_notices ORDER BY sort_order ASC, created_at DESC LIMIT 100').all()).results
          : (await env.DB.prepare(`SELECT * FROM admin_notices WHERE visible=1
              AND (starts_at IS NULL OR starts_at<=?) AND (expires_at IS NULL OR expires_at>?)
              ORDER BY sort_order ASC, created_at DESC LIMIT 100`).bind(now,now).all()).results;
        return json({ok:true,notices:rows.map(noticeView)});
      }
      if(path==='/api/admin/notices' && req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        await ensureFeatureTables(env);
        const d=await body(req);
        const title=String(d.title||'').trim().slice(0,120);
        const text=String(d.body||'').trim().slice(0,1000);
        if(!title||!text) return err('title and body are required');
        const expiresAt=d.expiresAt?Number(d.expiresAt):null;
        if(expiresAt!==null&&(!Number.isFinite(expiresAt)||expiresAt<=Date.now())) return err('Expiry must be in the future');
        const id=crypto.randomUUID();const now=Date.now();
        await env.DB.prepare(`INSERT INTO admin_notices
          (id,title,body,visible,starts_at,expires_at,sort_order,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?)`)
          .bind(id,title,text,d.visible===false?0:1,null,expiresAt,Math.round(Number(d.sortOrder)||0),now,now).run();
        const row=await env.DB.prepare('SELECT * FROM admin_notices WHERE id=?').bind(id).first();
        return json({ok:true,notice:noticeView(row)});
      }
      const noticeEditMatch=path.match(/^\/api\/admin\/notices\/([^/]+)$/);
      if(noticeEditMatch && req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        await ensureFeatureTables(env);
        const id=decodeURIComponent(noticeEditMatch[1]);
        const row=await env.DB.prepare('SELECT * FROM admin_notices WHERE id=?').bind(id).first();
        if(!row) return err('Notice not found',404);
        const d=await body(req);
        const title=d.title!==undefined?String(d.title).trim().slice(0,120):row.title;
        const text=d.body!==undefined?String(d.body).trim().slice(0,1000):row.body;
        if(!title||!text) return err('title and body are required');
        const expiresAt=d.expiresAt!==undefined?(d.expiresAt?Number(d.expiresAt):null):row.expires_at;
        if(expiresAt!==null&&(!Number.isFinite(expiresAt)||expiresAt<=Date.now())) return err('Expiry must be in the future');
        const visible=d.visible!==undefined?(d.visible?1:0):row.visible;
        const sortOrder=d.sortOrder!==undefined?Math.round(Number(d.sortOrder)||0):row.sort_order;
        await env.DB.prepare('UPDATE admin_notices SET title=?,body=?,visible=?,expires_at=?,sort_order=?,updated_at=? WHERE id=?')
          .bind(title,text,visible,expiresAt,sortOrder,Date.now(),id).run();
        const updated=await env.DB.prepare('SELECT * FROM admin_notices WHERE id=?').bind(id).first();
        return json({ok:true,notice:noticeView(updated)});
      }
      if(noticeEditMatch && req.method==='DELETE'){
        if(user.role!=='admin') return err('Administration only',403);
        await ensureFeatureTables(env);
        const r=await env.DB.prepare('DELETE FROM admin_notices WHERE id=?').bind(decodeURIComponent(noticeEditMatch[1])).run();
        if(!r.meta.changes) return err('Notice not found',404);
        return json({ok:true,deleted:decodeURIComponent(noticeEditMatch[1])});
      }

      // ---- Certificates page: every signed-in user can view visible
      // certificates. A teacher publishes only for their own student;
      // administration publishes for any student and controls visibility.
      if(path==='/api/certificates' && req.method==='GET'){
        await ensureFeatureTables(env);
        let rows;
        if(user.role==='admin'){
          rows=(await env.DB.prepare("SELECT * FROM certificates WHERE status='stored' ORDER BY created_at DESC LIMIT 200").all()).results;
        }else if(user.role==='teacher'){
          rows=(await env.DB.prepare("SELECT * FROM certificates WHERE status='stored' AND visible=1 ORDER BY created_at DESC LIMIT 200").all()).results;
        }else{
          rows=(await env.DB.prepare("SELECT * FROM certificates WHERE status='stored' AND visible=1 ORDER BY created_at DESC LIMIT 200").all()).results;
        }
        return json({ok:true,certificates:rows.map(certificateView)});
      }
      if(path==='/api/certificates/init' && req.method==='POST'){
        if(user.role==='student') return err('Students can view certificates only',403);
        await ensureFeatureTables(env);
        const d=await body(req);
        const student=await getStudent(env,d.studentId);
        if(!student) return err('Student not found',404);
        if(user.role==='teacher'&&student.teacher_id!==user.personId) return err("Not this teacher's student",403);
        const contentType=String(d.contentType||'').toLowerCase();
        if(!['image/jpeg','image/png','image/webp'].includes(contentType)) return err('Certificate image must be JPG, PNG or WebP',400);
        const sizeBytes=Math.round(Number(d.sizeBytes)||0);
        if(sizeBytes<=0||sizeBytes>12*1024*1024) return err('Certificate image must be between 1 byte and 12 MB',400);
        const teacher=await env.DB.prepare('SELECT id,name FROM teachers WHERE id=?').bind(student.teacher_id).first();
        const id=crypto.randomUUID();
        const key=`certificates/${student.id}/${id}.${imageExtension(contentType)}`;
        const caption=String(d.caption||'').trim().slice(0,300);
        await env.DB.prepare(`INSERT INTO certificates
          (id,student_id,student_name,teacher_id,teacher_name,publisher_role,publisher_id,publisher_name,caption,b2_key,content_type,size_bytes,width,height,status,visible,created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(id,student.id,student.name,student.teacher_id,teacher?teacher.name:null,user.role,user.personId,user.name,caption,key,contentType,sizeBytes,
            Math.max(0,Math.round(Number(d.width)||0)),Math.max(0,Math.round(Number(d.height)||0)),'pending',1,Date.now()).run();
        return json({ok:true,certificateId:id,uploadPath:`/api/certificates/${id}/upload`});
      }
      const certUploadMatch=path.match(/^\/api\/certificates\/([^/]+)\/upload$/);
      if(certUploadMatch && req.method==='PUT'){
        await ensureFeatureTables(env);
        const cert=await env.DB.prepare('SELECT * FROM certificates WHERE id=?').bind(decodeURIComponent(certUploadMatch[1])).first();
        if(!cert) return err('Certificate not found',404);
        if(!(user.role==='admin'||(user.role==='teacher'&&cert.publisher_role==='teacher'&&cert.publisher_id===user.personId))) return err('Certificate publisher or administration only',403);
        if(!b2Configured(env)) return err('B2 is not configured',503,{code:'b2_not_configured'});
        const uploadBody=await req.arrayBuffer();
        if(!uploadBody.byteLength||uploadBody.byteLength>12*1024*1024) return err('Certificate image must be between 1 byte and 12 MB',400);
        if(!validImageBytes(new Uint8Array(uploadBody),cert.content_type)) return err('Uploaded file is not a valid certificate image',400);
        const upstream=await b2Fetch(env,'PUT',cert.b2_key,uploadBody,cert.content_type);
        if(!upstream.ok) return err('Certificate upload failed',502,{upstreamStatus:upstream.status});
        await env.DB.prepare("UPDATE certificates SET status='stored',size_bytes=? WHERE id=?").bind(uploadBody.byteLength,cert.id).run();
        const stored=await env.DB.prepare('SELECT * FROM certificates WHERE id=?').bind(cert.id).first();
        return json({ok:true,certificate:certificateView(stored)});
      }
      const certImageMatch=path.match(/^\/api\/certificates\/([^/]+)\/image$/);
      if(certImageMatch && req.method==='GET'){
        await ensureFeatureTables(env);
        const cert=await env.DB.prepare('SELECT * FROM certificates WHERE id=?').bind(decodeURIComponent(certImageMatch[1])).first();
        if(!cert||cert.status!=='stored') return err('Certificate not found',404);
        const canView=cert.visible!==0||user.role==='admin';
        if(!canView) return err('Certificate is hidden by administration',403);
        if(!b2Configured(env)) return err('B2 is not configured',503,{code:'b2_not_configured'});
        const upstream=await b2Fetch(env,'GET',cert.b2_key);
        if(!upstream.ok) return err('Certificate fetch failed',502);
        return new Response(upstream.body,{headers:{'content-type':cert.content_type,'cache-control':'private, max-age=300','access-control-allow-origin':'*'}});
      }
      const certVisibilityMatch=path.match(/^\/api\/certificates\/([^/]+)\/visibility$/);
      if(certVisibilityMatch && req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        await ensureFeatureTables(env);
        const d=await body(req);
        const r=await env.DB.prepare('UPDATE certificates SET visible=? WHERE id=?').bind(d.visible?1:0,decodeURIComponent(certVisibilityMatch[1])).run();
        if(!r.meta.changes) return err('Certificate not found',404);
        return json({ok:true,visible:!!d.visible});
      }
      const certDeleteMatch=path.match(/^\/api\/certificates\/([^/]+)$/);
      if(certDeleteMatch && req.method==='DELETE'){
        await ensureFeatureTables(env);
        const cert=await env.DB.prepare('SELECT * FROM certificates WHERE id=?').bind(decodeURIComponent(certDeleteMatch[1])).first();
        if(!cert) return err('Certificate not found',404);
        if(!(user.role==='admin'||(user.role==='teacher'&&cert.publisher_role==='teacher'&&cert.publisher_id===user.personId))) return err('Certificate publisher or administration only',403);
        if(b2Configured(env)){
          const upstream=await b2Fetch(env,'DELETE',cert.b2_key);
          if(!upstream.ok&&upstream.status!==404) return err('Certificate delete failed',502);
        }
        await env.DB.prepare('DELETE FROM certificates WHERE id=?').bind(cert.id).run();
        return json({ok:true,deleted:cert.id});
      }

      // ---- Student complaints: a student sends only their own complaint;
      // only administration reads them (with the student's teacher name).
      // Teachers have no access to complaints at all.
      if(path==='/api/complaints' && req.method==='POST'){
        if(user.role!=='student') return err('Students only',403);
        await ensureFeatureTables(env);
        const d=await body(req);
        const text=String(d.body||'').trim();
        if(!text) return err('Complaint is required');
        if(text.length>2000) return err('Complaint is too long',400);
        const student=await env.DB.prepare('SELECT * FROM students WHERE id=?').bind(user.personId).first();
        if(!student) return err('Student not found',404);
        const teacher=student.teacher_id
          ? await env.DB.prepare('SELECT id,name FROM teachers WHERE id=?').bind(student.teacher_id).first() : null;
        const id=crypto.randomUUID(), now=Date.now();
        await env.DB.prepare(`INSERT INTO student_complaints
          (id,student_id,student_name,teacher_id,teacher_name,body,status,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'new',?,?)`)
          .bind(id,student.id,student.name,teacher?teacher.id:null,teacher?teacher.name:null,text,now,now).run();
        const row=await env.DB.prepare('SELECT * FROM student_complaints WHERE id=?').bind(id).first();
        return json({ok:true,complaint:complaintView(row)});
      }
      if(path==='/api/admin/complaints' && req.method==='GET'){
        if(user.role!=='admin') return err('Administration only',403);
        await ensureFeatureTables(env);
        const rows=(await env.DB.prepare('SELECT * FROM student_complaints ORDER BY created_at DESC LIMIT 200').all()).results;
        return json({ok:true,complaints:rows.map(complaintView)});
      }
      const complaintMatch=path.match(/^\/api\/admin\/complaints\/([^/]+)$/);
      if(complaintMatch && req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        await ensureFeatureTables(env);
        const d=await body(req);
        const status=d.status==='done'?'done':'new';
        const r=await env.DB.prepare('UPDATE student_complaints SET status=?,updated_at=? WHERE id=?')
          .bind(status,Date.now(),decodeURIComponent(complaintMatch[1])).run();
        if(!r.meta.changes) return err('Complaint not found',404);
        const row=await env.DB.prepare('SELECT * FROM student_complaints WHERE id=?').bind(decodeURIComponent(complaintMatch[1])).first();
        return json({ok:true,complaint:complaintView(row)});
      }
      if(complaintMatch && req.method==='DELETE'){
        if(user.role!=='admin') return err('Administration only',403);
        await ensureFeatureTables(env);
        const r=await env.DB.prepare('DELETE FROM student_complaints WHERE id=?').bind(decodeURIComponent(complaintMatch[1])).run();
        if(!r.meta.changes) return err('Complaint not found',404);
        return json({ok:true,deleted:decodeURIComponent(complaintMatch[1])});
      }


      // ---- Private 1-to-1 chat: each student with their own teacher only,
      // like WhatsApp. Admin can oversee/delete, never joins as a party.
      async function resolveDirect(studentId){
        await ensureFeatureTables(env);
        let student=null;
        if(user.role==='student') student=await getStudent(env,user.personId);
        else if(studentId) student=await getStudent(env,studentId);
        if(!student) return {error:err('Student not found',404)};
        if(user.role==='teacher'&&student.teacher_id!==user.personId)
          return {error:err('Only your own students',403)};
        if(user.role!=='admin'&&user.role!=='teacher'&&user.role!=='student')
          return {error:err('Not allowed',403)};
        const teacher=await env.DB.prepare('SELECT id,name FROM teachers WHERE id=?').bind(student.teacher_id).first();
        return {student,teacher};
      }
      function directView(m){
        return {id:m.id,kind:m.kind,body:m.body,senderRole:m.sender_role,senderId:m.sender_id,
          senderName:m.sender_name,durationSeconds:m.duration_seconds,sizeBytes:m.size_bytes,
          readAt:m.read_at,createdAt:m.created_at};
      }
      function notifyDirect(student,preview){
        const promise=user.role==='teacher'
          ? sendMessagePush(env,'student',student.id,user.name,preview)
          : sendMessagePush(env,'teacher',student.teacher_id,user.name,preview);
        if(ctx&&ctx.waitUntil) ctx.waitUntil(promise);
      }
      if(path==='/api/direct/conversations' && req.method==='GET'){
        await ensureFeatureTables(env);
        let pairs=[];
        if(user.role==='teacher'){
          pairs=(await env.DB.prepare('SELECT s.id AS student_id,s.name AS student_name,s.teacher_id,t.name AS teacher_name FROM students s JOIN teachers t ON t.id=s.teacher_id WHERE s.teacher_id=? ORDER BY s.name').bind(user.personId).all()).results;
        }else if(user.role==='student'){
          pairs=(await env.DB.prepare('SELECT s.id AS student_id,s.name AS student_name,s.teacher_id,t.name AS teacher_name FROM students s JOIN teachers t ON t.id=s.teacher_id WHERE s.id=?').bind(user.personId).all()).results;
        }else if(user.role==='admin'){
          pairs=(await env.DB.prepare('SELECT s.id AS student_id,s.name AS student_name,s.teacher_id,t.name AS teacher_name FROM students s JOIN teachers t ON t.id=s.teacher_id ORDER BY t.name,s.name').all()).results;
        }else return err('Not allowed',403);
        const conversations=[];
        for(const pair of pairs){
          const last=await env.DB.prepare(`SELECT * FROM direct_messages WHERE teacher_id=? AND student_id=? AND status='stored' ORDER BY id DESC LIMIT 1`).bind(pair.teacher_id,pair.student_id).first();
          const unreadRow=await env.DB.prepare(`SELECT COUNT(*) AS n FROM direct_messages WHERE teacher_id=? AND student_id=? AND status='stored' AND read_at IS NULL AND sender_role<>?`).bind(pair.teacher_id,pair.student_id,user.role).first();
          conversations.push({studentId:pair.student_id,studentName:pair.student_name,
            teacherId:pair.teacher_id,teacherName:pair.teacher_name,
            peerName:user.role==='student'?pair.teacher_name:pair.student_name,
            lastMessage:last?directView(last):null,unread:user.role==='admin'?0:(unreadRow?unreadRow.n:0)});
        }
        conversations.sort((a,b)=>((b.lastMessage?b.lastMessage.createdAt:0)-(a.lastMessage?a.lastMessage.createdAt:0)));
        return json({ok:true,conversations});
      }
      if(path==='/api/direct/messages' && req.method==='GET'){
        const {student,teacher,error}=await resolveDirect(url.searchParams.get('studentId'));
        if(error) return error;
        const after=Math.max(0,Number(url.searchParams.get('after'))||0);
        const rows=(await env.DB.prepare(`SELECT * FROM direct_messages WHERE teacher_id=? AND student_id=? AND status='stored' AND id>? ORDER BY id ASC LIMIT 300`).bind(student.teacher_id,student.id,after).all()).results;
        if(user.role!=='admin'){
          await env.DB.prepare(`UPDATE direct_messages SET read_at=? WHERE teacher_id=? AND student_id=? AND read_at IS NULL AND sender_role<>?`).bind(Date.now(),student.teacher_id,student.id,user.role).run();
        }
        return json({ok:true,messages:rows.map(directView),
          peerName:user.role==='student'?(teacher?teacher.name:'المدرس'):student.name,
          studentId:student.id,studentName:student.name,teacherName:teacher?teacher.name:null});
      }
      if(path==='/api/direct/messages' && req.method==='POST'){
        if(user.role==='admin') return err('Administration oversees only',403);
        const d=await body(req);
        const {student,error}=await resolveDirect(d.studentId);
        if(error) return error;
        if(user.role==='teacher'&&!await teacherCanSendChat(env,user.personId))
          return err('You are blocked from sending by administration',403,{code:'chat_blocked'});
        const text=String(d.body||'').trim();
        if(!text) return err('Message is required');
        if(text.length>2000) return err('Message is too long',400);
        const r=await env.DB.prepare(`INSERT INTO direct_messages
          (teacher_id,student_id,sender_role,sender_id,sender_name,kind,body,status,created_at)
          VALUES(?,?,?,?,?,'text',?,'stored',?)`)
          .bind(student.teacher_id,student.id,user.role,user.personId,user.name,text,Date.now()).run();
        const msg=await env.DB.prepare('SELECT * FROM direct_messages WHERE id=?').bind(r.meta.last_row_id).first();
        notifyDirect(student,text);
        return json({ok:true,message:directView(msg)});
      }
      if(path==='/api/direct/voice/init' && req.method==='POST'){
        if(user.role==='admin') return err('Administration oversees only',403);
        const d=await body(req);
        const {student,error}=await resolveDirect(d.studentId);
        if(error) return error;
        if(user.role==='teacher'&&!await teacherCanSendChat(env,user.personId))
          return err('You are blocked from sending by administration',403,{code:'chat_blocked'});
        const contentType=String(d.contentType||'audio/webm').split(';')[0].toLowerCase();
        if(!['audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/wav','audio/x-wav'].includes(contentType)) return err('Voice note format is not supported',400);
        const sizeBytes=Math.round(Number(d.sizeBytes)||0);
        const durationSeconds=Math.round(Number(d.durationSeconds)||0);
        if(sizeBytes<=0||sizeBytes>10*1024*1024) return err('Voice note must be between 1 byte and 10 MB',400);
        if(durationSeconds<=0||durationSeconds>300) return err('Voice note duration must be up to 5 minutes',400);
        const ext=contentType==='audio/ogg'?'ogg':contentType==='audio/mp4'?'m4a':contentType==='audio/mpeg'?'mp3':contentType.includes('wav')?'wav':'webm';
        const key=`direct-voice/${student.teacher_id}-${student.id}/${crypto.randomUUID()}.${ext}`;
        const r=await env.DB.prepare(`INSERT INTO direct_messages
          (teacher_id,student_id,sender_role,sender_id,sender_name,kind,b2_key,content_type,duration_seconds,size_bytes,status,created_at)
          VALUES(?,?,?,?,?,'voice',?,?,?,?, 'pending',?)`)
          .bind(student.teacher_id,student.id,user.role,user.personId,user.name,key,contentType,durationSeconds,sizeBytes,Date.now()).run();
        return json({ok:true,messageId:r.meta.last_row_id,uploadPath:`/api/direct/messages/${r.meta.last_row_id}/voice-upload`});
      }
      if(path==='/api/direct/image/init' && req.method==='POST'){
        if(user.role==='admin') return err('Administration oversees only',403);
        const d=await body(req);
        const {student,error}=await resolveDirect(d.studentId);
        if(error) return error;
        if(user.role==='teacher'&&!await teacherCanSendChat(env,user.personId))
          return err('You are blocked from sending by administration',403,{code:'chat_blocked'});
        const contentType=String(d.contentType||'').split(';')[0].toLowerCase();
        if(!['image/jpeg','image/png','image/webp'].includes(contentType)) return err('Image must be JPG, PNG or WebP',400);
        const sizeBytes=Math.round(Number(d.sizeBytes)||0);
        if(sizeBytes<=0||sizeBytes>8*1024*1024) return err('Image must be between 1 byte and 8 MB',400);
        const caption=String(d.body||'').trim().slice(0,2000);
        const key=`direct-images/${student.teacher_id}-${student.id}/${crypto.randomUUID()}.${imageExtension(contentType)}`;
        const r=await env.DB.prepare(`INSERT INTO direct_messages
          (teacher_id,student_id,sender_role,sender_id,sender_name,kind,body,b2_key,content_type,size_bytes,status,created_at)
          VALUES(?,?,?,?,?,'image',?,?,?,?, 'pending',?)`)
          .bind(student.teacher_id,student.id,user.role,user.personId,user.name,caption||null,key,contentType,sizeBytes,Date.now()).run();
        return json({ok:true,messageId:r.meta.last_row_id,uploadPath:`/api/direct/messages/${r.meta.last_row_id}/image-upload`});
      }
      const directFileMatch=path.match(/^\/api\/direct\/messages\/(\d+)\/(voice|image)(-upload)?$/);
      if(directFileMatch){
        const msgId=Number(directFileMatch[1]), kind=directFileMatch[2], isUpload=!!directFileMatch[3];
        await ensureFeatureTables(env);
        const msg=await env.DB.prepare('SELECT * FROM direct_messages WHERE id=?').bind(msgId).first();
        if(!msg||msg.kind!==kind) return err('Message not found',404);
        const {error}=await resolveDirect(msg.student_id);
        if(error) return error;
        if(isUpload&&req.method==='PUT'){
          if(!(msg.sender_role===user.role&&msg.sender_id===user.personId)) return err('Sender only',403);
          if(!b2Configured(env)) return err('B2 is not configured',503,{code:'b2_not_configured'});
          const uploadBody=await req.arrayBuffer();
          const max=kind==='voice'?10*1024*1024:8*1024*1024;
          if(!uploadBody.byteLength||uploadBody.byteLength>max) return err('File size is not allowed',400);
          if(kind==='image'&&!validImageBytes(new Uint8Array(uploadBody),msg.content_type)) return err('Uploaded file is not a valid image',400);
          const upstream=await b2Fetch(env,'PUT',msg.b2_key,uploadBody,msg.content_type);
          if(!upstream.ok) return err('Upload failed',502,{upstreamStatus:upstream.status});
          await env.DB.prepare("UPDATE direct_messages SET status='stored',size_bytes=? WHERE id=?").bind(uploadBody.byteLength,msg.id).run();
          const stored=await env.DB.prepare('SELECT * FROM direct_messages WHERE id=?').bind(msg.id).first();
          const student=await getStudent(env,msg.student_id);
          if(student) notifyDirect(student,kind==='voice'?'🎙️ رسالة صوتية':'📷 صورة');
          return json({ok:true,message:directView(stored)});
        }
        if(!isUpload&&req.method==='GET'){
          if(msg.status!=='stored'||!msg.b2_key) return err('Message not found',404);
          if(!b2Configured(env)) return err('B2 is not configured',503,{code:'b2_not_configured'});
          const upstream=await b2Fetch(env,'GET',msg.b2_key);
          if(!upstream.ok) return err('Fetch failed',502);
          return new Response(upstream.body,{headers:{'content-type':msg.content_type||'application/octet-stream','cache-control':'private, max-age=300','access-control-allow-origin':'*'}});
        }
      }
      const directDeleteMatch=path.match(/^\/api\/direct\/messages\/(\d+)$/);
      if(directDeleteMatch && req.method==='DELETE'){
        await ensureFeatureTables(env);
        const msg=await env.DB.prepare('SELECT * FROM direct_messages WHERE id=?').bind(Number(directDeleteMatch[1])).first();
        if(!msg) return err('Message not found',404);
        const {error}=await resolveDirect(msg.student_id);
        if(error) return error;
        if(!(user.role==='admin'||(msg.sender_role===user.role&&msg.sender_id===user.personId)))
          return err('Message sender or administration only',403);
        if(msg.b2_key&&b2Configured(env)){
          const upstream=await b2Fetch(env,'DELETE',msg.b2_key);
          if(!upstream.ok&&upstream.status!==404) return err('File delete failed',502);
        }
        await env.DB.prepare('DELETE FROM direct_messages WHERE id=?').bind(msg.id).run();
        return json({ok:true,deleted:msg.id});
      }

      // ---- One internal group chat for teachers + administration only.
      // Text, emoji, voice notes and images; students have no API access.
      async function requireChatAccess(){
        if(user.role!=='admin'&&user.role!=='teacher') return err('Teachers and administration only',403);
        await ensureFeatureTables(env);
        return null;
      }
      async function requireChatSend(){
        const denied=await requireChatAccess(); if(denied) return denied;
        if(user.role==='admin') return null;
        if(!await chatOpenEnabled(env)) return err('Chat is closed by administration',403,{code:'chat_closed'});
        if(!await teacherCanSendChat(env,user.personId)) return err('You are blocked from sending by administration',403,{code:'chat_blocked'});
        return null;
      }
      if(path==='/api/chat/messages' && req.method==='GET'){
        const denied=await requireChatAccess(); if(denied) return denied;
        const after=Math.max(0,Number(url.searchParams.get('after'))||0);
        const rows=(await env.DB.prepare(`SELECT * FROM chat_messages WHERE status='stored' AND id>? ORDER BY id ASC LIMIT 200`).bind(after).all()).results;
        return json({ok:true,messages:rows.map(chatMessageView),chatOpen:await chatOpenEnabled(env),
          canSend:user.role==='admin'||(await chatOpenEnabled(env)&&await teacherCanSendChat(env,user.personId)),
          blocked:user.role==='teacher'&&!await teacherCanSendChat(env,user.personId),
          ...(user.role==='admin'?{teachers:await chatPermissions(env)}:{})});
      }
      if(path==='/api/chat/messages' && req.method==='POST'){
        const denied=await requireChatSend(); if(denied) return denied;
        const d=await body(req);
        const text=String(d.body||'').trim();
        if(!text) return err('Message is required');
        if(text.length>2000) return err('Message is too long',400);
        const r=await env.DB.prepare(`INSERT INTO chat_messages
          (sender_role,sender_id,sender_name,kind,body,status,created_at) VALUES(?,?,?,?,?,'stored',?)`)
          .bind(user.role,user.personId,user.name,'text',text,Date.now()).run();
        const msg=await env.DB.prepare('SELECT * FROM chat_messages WHERE id=?').bind(r.meta.last_row_id).first();
        return json({ok:true,message:chatMessageView(msg)});
      }
      if(path==='/api/chat/voice/init' && req.method==='POST'){
        const denied=await requireChatSend(); if(denied) return denied;
        const d=await body(req);
        const contentType=String(d.contentType||'audio/webm').split(';')[0].toLowerCase();
        if(!['audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/wav','audio/x-wav'].includes(contentType)) return err('Voice note format is not supported',400);
        const sizeBytes=Math.round(Number(d.sizeBytes)||0);
        const durationSeconds=Math.round(Number(d.durationSeconds)||0);
        if(sizeBytes<=0||sizeBytes>10*1024*1024) return err('Voice note must be between 1 byte and 10 MB',400);
        if(durationSeconds<=0||durationSeconds>300) return err('Voice note duration must be up to 5 minutes',400);
        const ext=contentType==='audio/ogg'?'ogg':contentType==='audio/mp4'?'m4a':contentType==='audio/mpeg'?'mp3':contentType.includes('wav')?'wav':'webm';
        const key=`chat-voice/${user.role}-${user.personId}/${crypto.randomUUID()}.${ext}`;
        const r=await env.DB.prepare(`INSERT INTO chat_messages
          (sender_role,sender_id,sender_name,kind,b2_key,content_type,duration_seconds,size_bytes,status,created_at)
          VALUES(?,?,?,?,?,?,?,?, 'pending',?)`)
          .bind(user.role,user.personId,user.name,'voice',key,contentType,durationSeconds,sizeBytes,Date.now()).run();
        return json({ok:true,messageId:r.meta.last_row_id,uploadPath:`/api/chat/messages/${r.meta.last_row_id}/voice-upload`});
      }
      const chatVoiceUploadMatch=path.match(/^\/api\/chat\/messages\/(\d+)\/voice-upload$/);
      if(chatVoiceUploadMatch && req.method==='PUT'){
        const denied=await requireChatSend(); if(denied) return denied;
        const msg=await env.DB.prepare('SELECT * FROM chat_messages WHERE id=?').bind(Number(chatVoiceUploadMatch[1])).first();
        if(!msg||msg.kind!=='voice') return err('Voice message not found',404);
        if(!(msg.sender_role===user.role&&msg.sender_id===user.personId)) return err('Voice sender only',403);
        if(!b2Configured(env)) return err('B2 is not configured',503,{code:'b2_not_configured'});
        const uploadBody=await req.arrayBuffer();
        if(!uploadBody.byteLength||uploadBody.byteLength>10*1024*1024) return err('Voice note must be between 1 byte and 10 MB',400);
        const upstream=await b2Fetch(env,'PUT',msg.b2_key,uploadBody,msg.content_type);
        if(!upstream.ok) return err('Voice upload failed',502,{upstreamStatus:upstream.status});
        await env.DB.prepare("UPDATE chat_messages SET status='stored',size_bytes=? WHERE id=?").bind(uploadBody.byteLength,msg.id).run();
        const stored=await env.DB.prepare('SELECT * FROM chat_messages WHERE id=?').bind(msg.id).first();
        return json({ok:true,message:chatMessageView(stored)});
      }
      const chatVoiceMatch=path.match(/^\/api\/chat\/messages\/(\d+)\/voice$/);
      if(chatVoiceMatch && req.method==='GET'){
        const denied=await requireChatAccess(); if(denied) return denied;
        const msg=await env.DB.prepare('SELECT * FROM chat_messages WHERE id=?').bind(Number(chatVoiceMatch[1])).first();
        if(!msg||msg.kind!=='voice'||msg.status!=='stored'||!msg.b2_key) return err('Voice message not found',404);
        if(!b2Configured(env)) return err('B2 is not configured',503,{code:'b2_not_configured'});
        const upstream=await b2Fetch(env,'GET',msg.b2_key);
        if(!upstream.ok) return err('Voice fetch failed',502);
        return new Response(upstream.body,{headers:{'content-type':msg.content_type||'audio/webm','cache-control':'private, max-age=300','access-control-allow-origin':'*'}});
      }
      if(path==='/api/chat/image/init' && req.method==='POST'){
        const denied=await requireChatSend(); if(denied) return denied;
        const d=await body(req);
        const contentType=String(d.contentType||'').split(';')[0].toLowerCase();
        if(!['image/jpeg','image/png','image/webp'].includes(contentType)) return err('Chat image must be JPG, PNG or WebP',400);
        const sizeBytes=Math.round(Number(d.sizeBytes)||0);
        if(sizeBytes<=0||sizeBytes>8*1024*1024) return err('Chat image must be between 1 byte and 8 MB',400);
        const caption=String(d.body||'').trim().slice(0,2000);
        const key=`chat-images/${user.role}-${user.personId}/${crypto.randomUUID()}.${imageExtension(contentType)}`;
        const r=await env.DB.prepare(`INSERT INTO chat_messages
          (sender_role,sender_id,sender_name,kind,body,b2_key,content_type,size_bytes,status,created_at)
          VALUES(?,?,?,?,?,?,?,?, 'pending',?)`)
          .bind(user.role,user.personId,user.name,'image',caption||null,key,contentType,sizeBytes,Date.now()).run();
        return json({ok:true,messageId:r.meta.last_row_id,uploadPath:`/api/chat/messages/${r.meta.last_row_id}/image-upload`});
      }
      const chatImageUploadMatch=path.match(/^\/api\/chat\/messages\/(\d+)\/image-upload$/);
      if(chatImageUploadMatch && req.method==='PUT'){
        const denied=await requireChatSend(); if(denied) return denied;
        const msg=await env.DB.prepare('SELECT * FROM chat_messages WHERE id=?').bind(Number(chatImageUploadMatch[1])).first();
        if(!msg||msg.kind!=='image') return err('Chat image not found',404);
        if(!(msg.sender_role===user.role&&msg.sender_id===user.personId)) return err('Image sender only',403);
        if(!b2Configured(env)) return err('B2 is not configured',503,{code:'b2_not_configured'});
        const uploadBody=await req.arrayBuffer();
        if(!uploadBody.byteLength||uploadBody.byteLength>8*1024*1024) return err('Chat image must be between 1 byte and 8 MB',400);
        if(!validImageBytes(new Uint8Array(uploadBody),msg.content_type)) return err('Uploaded file is not a valid chat image',400);
        const upstream=await b2Fetch(env,'PUT',msg.b2_key,uploadBody,msg.content_type);
        if(!upstream.ok) return err('Chat image upload failed',502,{upstreamStatus:upstream.status});
        await env.DB.prepare("UPDATE chat_messages SET status='stored',size_bytes=? WHERE id=?").bind(uploadBody.byteLength,msg.id).run();
        const stored=await env.DB.prepare('SELECT * FROM chat_messages WHERE id=?').bind(msg.id).first();
        return json({ok:true,message:chatMessageView(stored)});
      }
      const chatImageMatch=path.match(/^\/api\/chat\/messages\/(\d+)\/image$/);
      if(chatImageMatch && req.method==='GET'){
        const denied=await requireChatAccess(); if(denied) return denied;
        const msg=await env.DB.prepare('SELECT * FROM chat_messages WHERE id=?').bind(Number(chatImageMatch[1])).first();
        if(!msg||msg.kind!=='image'||msg.status!=='stored'||!msg.b2_key) return err('Chat image not found',404);
        if(!b2Configured(env)) return err('B2 is not configured',503,{code:'b2_not_configured'});
        const upstream=await b2Fetch(env,'GET',msg.b2_key);
        if(!upstream.ok) return err('Chat image fetch failed',502);
        return new Response(upstream.body,{headers:{'content-type':msg.content_type||'image/jpeg','cache-control':'private, max-age=300','access-control-allow-origin':'*'}});
      }
      const chatDeleteMatch=path.match(/^\/api\/chat\/messages\/(\d+)$/);
      if(chatDeleteMatch && req.method==='DELETE'){
        const denied=await requireChatAccess(); if(denied) return denied;
        const msg=await env.DB.prepare('SELECT * FROM chat_messages WHERE id=?').bind(Number(chatDeleteMatch[1])).first();
        if(!msg) return err('Message not found',404);
        if(!(user.role==='admin'||(msg.sender_role===user.role&&msg.sender_id===user.personId))) return err('Message sender or administration only',403);
        if(msg.b2_key&&b2Configured(env)){
          const upstream=await b2Fetch(env,'DELETE',msg.b2_key);
          if(!upstream.ok&&upstream.status!==404) return err('Chat file delete failed',502);
        }
        await env.DB.prepare('DELETE FROM chat_messages WHERE id=?').bind(msg.id).run();
        return json({ok:true,deleted:msg.id});
      }

      if(path==='/api/recordings/init'&&req.method==='POST'){
        const {callId,contentType,durationSeconds,sizeBytes}=await body(req);
        const call=await env.DB.prepare('SELECT * FROM calls WHERE id=?').bind(callId).first();
        if(!call) return err('Call not found',404);
        const isParty=(user.role==='teacher'&&user.personId===call.teacher_id)||(user.role==='student'&&user.personId===call.student_id);
        if(!isParty&&user.role!=='admin') return err('Private call recording',403);
        const id=crypto.randomUUID(); const key=`recordings/${call.student_id}/${id}.webm`;
        await env.DB.prepare('INSERT INTO recordings(id,call_id,teacher_id,student_id,b2_key,content_type,status,created_at,duration_seconds,size_bytes) VALUES(?,?,?,?,?,?,?,?,?,?)')
          .bind(id,call.id,call.teacher_id,call.student_id,key,contentType||'audio/webm','pending',Date.now(),Math.max(0,Math.round(Number(durationSeconds)||0)),Math.max(0,Math.round(Number(sizeBytes)||0))).run();
        return json({ok:true,recordingId:id,uploadPath:`/api/recordings/${id}/upload`,b2Configured:b2Configured(env)});
      }
      const upMatch=path.match(/^\/api\/recordings\/([^/]+)\/upload$/);
      if(upMatch&&req.method==='PUT'){
        const rec=await env.DB.prepare('SELECT * FROM recordings WHERE id=?').bind(decodeURIComponent(upMatch[1])).first();
        if(!rec) return err('Recording not found',404);
        const isParty=(user.role==='teacher'&&user.personId===rec.teacher_id)||(user.role==='student'&&user.personId===rec.student_id);
        if(!isParty&&user.role!=='admin') return err('Private call recording',403);
        if(!b2Configured(env)) return err('B2 is not configured',503,{code:'b2_not_configured'});
        const uploadBody=await req.arrayBuffer();
        if(!uploadBody.byteLength) return err('Empty recording upload',400);
        const upstream=await b2Fetch(env,'PUT',rec.b2_key,uploadBody,rec.content_type);
        if(!upstream.ok){ const t=await upstream.text(); const m=t.match(/<Code>([^<]+)<\/Code>/); return err('Recording upload failed',502,{upstreamStatus:upstream.status,upstreamCode:m?m[1]:null}); }
        await env.DB.prepare("UPDATE recordings SET status='stored',size_bytes=? WHERE id=?").bind(uploadBody.byteLength,rec.id).run();
        return json({ok:true,recordingId:rec.id,status:'stored'});
      }
      if(path==='/api/recordings'&&req.method==='GET'){
        if(user.role!=='admin') return err('Administration only',403);
        const rows=(await env.DB.prepare('SELECT id,call_id,teacher_id,student_id,status,created_at,duration_seconds,size_bytes FROM recordings ORDER BY created_at DESC LIMIT 200').all()).results;
        return json({ok:true,recordings:rows});
      }
      // Administration can delete recordings at any time: the file is removed
      // from the private B2 store and its row from D1. Teacher/student can
      // neither see nor delete recordings.
      async function deleteRecordingRow(rec){
        if(b2Configured(env)){
          const upstream=await b2Fetch(env,'DELETE',rec.b2_key);
          if(!upstream.ok&&upstream.status!==404) return false;
        }
        await env.DB.prepare('DELETE FROM recordings WHERE id=?').bind(rec.id).run();
        return true;
      }
      if(path==='/api/recordings/delete-all'&&req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        const {confirm}=await body(req);
        if(confirm!==true) return err('Confirmation required',400);
        const rows=(await env.DB.prepare('SELECT * FROM recordings').all()).results;
        let deleted=0; const failed=[];
        for(const rec of rows){ if(await deleteRecordingRow(rec)) deleted++; else failed.push(rec.id); }
        return json({ok:failed.length===0,deleted,failed:failed.length});
      }
      const delMatch=path.match(/^\/api\/recordings\/([^/]+)$/);
      if(delMatch&&req.method==='DELETE'){
        if(user.role!=='admin') return err('Administration only',403);
        const rec=await env.DB.prepare('SELECT * FROM recordings WHERE id=?').bind(decodeURIComponent(delMatch[1])).first();
        if(!rec) return err('Recording not found',404);
        if(!await deleteRecordingRow(rec)) return err('Recording delete failed',502);
        return json({ok:true,deleted:rec.id});
      }
      if(path==='/api/getRecordingUrl'&&req.method==='POST'){
        if(user.role!=='admin') return err('Administration only',403);
        const {recordingId}=await body(req);
        const rec=await env.DB.prepare('SELECT * FROM recordings WHERE id=?').bind(recordingId).first();
        if(!rec) return err('Recording not found',404);
        const token=await makeToken(env,{role:'admin',personId:'admin',recordingId:rec.id},15*60);
        return json({ok:true,url:`${url.origin}/api/recordings/${rec.id}/play?token=${token}`,expiresInSeconds:900});
      }
      return err('Not found',404);
    }catch(e){ return err('Server error',500); }
  }
};
