const defaults = {enabled:true,auto_submit:true,max_applications_per_day:5,timezone:'Asia/Karachi',hours:[8,11,14,17,20],skipped_job_ids:[],run_requested_at:null,revision:0};
const empty = {status:'not_run',updated_at:null,jobs:[],runs:[],counts:{},runtime_note:'No cloud run has completed yet. Browser submission remains unverified.'};
const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin'};
const json = (data,status=200)=>Response.json(data,{status,headers});
async function read(bucket,key,fallback) {const o=await bucket.get(key);return {data:o?await o.json():structuredClone(fallback),etag:o?.etag};}
export async function control(bucket,input) {
 const {data,etag}=await read(bucket,'settings.json',defaults);
 if (input.revision!==data.revision) return json({error:'Settings changed. Refresh and try again.'},409);
 const next={...data};
 if(input.action==='pause')next.enabled=false;
 else if(input.action==='resume')next.enabled=true;
 else if(input.action==='request-run') {if(!data.enabled)return json({error:'Resume the agent first.'},400);next.run_requested_at=new Date().toISOString();}
 else if(input.action==='skip'){if(!/^[a-f0-9]{24}$/.test(input.id||''))return json({error:'Invalid job ID'},400);next.skipped_job_ids=[...new Set([...data.skipped_job_ids,input.id])].slice(-1000);}
 else if(input.action==='settings') {
  if(typeof input.auto_submit!=='boolean'||!Number.isInteger(input.max_applications_per_day)||input.max_applications_per_day<1||input.max_applications_per_day>5)return json({error:'Choose a mode and a daily limit from 1 to 5.'},400);
  next.auto_submit=input.auto_submit;next.max_applications_per_day=input.max_applications_per_day;
 } else if(input.action==='ack-request'){if(input.requested_at===data.run_requested_at)next.run_requested_at=null;}
 else return json({error:'Unknown control'},400);
 next.revision++;next.updated_at=new Date().toISOString();
 const saved=await bucket.put('settings.json',JSON.stringify(next),{onlyIf:etag?{etagMatches:etag}:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'application/json'}});
 return saved?json(next):json({error:'Settings changed. Refresh and try again.'},409);
}
export default {async fetch(request,env) {
 const url=new URL(request.url),path=url.pathname;
 // Owner-private Sites dispatch authenticates both visitors and service callers.
 // This app must remain owner-private; no independent public write endpoint exists.
 if(path==='/' && request.method==='GET') return new Response(PAGE,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self' https://chatgpt.com; base-uri 'none'; form-action 'self'"}});
 if(!env.BUCKET)return json({error:'Persistent storage unavailable'},503);
 if(request.method==='POST') {
  const origin=request.headers.get('Origin');
  if(origin&&origin!==url.origin)return json({error:'Invalid origin'},403);
  if(Number(request.headers.get('content-length')||0)>2000000)return json({error:'Request too large'},413);
 }
 if(path==='/api/state'&&request.method==='GET') {
  const [settings,snapshot]=await Promise.all([read(env.BUCKET,'settings.json',defaults),read(env.BUCKET,'snapshot.json',empty)]);
  return json({settings:settings.data,snapshot:snapshot.data});
 }
 if(path==='/api/control'&&request.method==='POST') {
  if(!request.headers.get('content-type')?.includes('application/json'))return json({error:'JSON required'},415);
  let body;try {body=await request.json();}catch{return json({error:'Invalid JSON'},400);}
  return control(env.BUCKET,body);
 }
 if(path==='/api/snapshot'&&request.method==='POST') {
  const body=await request.json();
  if(!Array.isArray(body.jobs)||!Array.isArray(body.runs)||body.jobs.length>1000||body.runs.length>200)return json({error:'Invalid activity snapshot'},400);
  body.updated_at=new Date().toISOString();
  await env.BUCKET.put('snapshot.json',JSON.stringify(body),{httpMetadata:{contentType:'application/json'}});
  return json({saved:true,updated_at:body.updated_at});
 }
 const match=path.match(/^\/api\/cv\/([a-f0-9]{24})$/);
 if(match && request.method==='POST') {
  if(request.headers.get('content-type')!=='application/pdf')return json({error:'PDF required'},415);
  const bytes=await request.arrayBuffer();
  if(bytes.byteLength>2000000||new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-')return json({error:'Invalid PDF'},400);
  await env.BUCKET.put('cv/'+match[1]+'.pdf',bytes,{httpMetadata:{contentType:'application/pdf'}});return json({saved:true});
 }
 if(match && request.method==='GET') {
  const file=await env.BUCKET.get('cv/'+match[1]+'.pdf');
  return file?new Response(file.body,{headers:{...headers,'Content-Type':'application/pdf','Content-Disposition':'inline; filename="tailored-cv.pdf"'}}):json({error:'CV not available'},404);
 }
 return json({error:'Not found'},404);
}};
