// Account UI fixtures never send real e-mail and never use production users.
const checks:string[]=[],calls:{route:string;body:Record<string,unknown>}[]=[];
const users=[{id:1,username:'owner',email:null,role:'admin',status:'active',suspendedUntil:null,emailVerified:0,deviceCount:0,lineCount:0},{id:2,username:'member',email:'member@example.test',role:'user',status:'active',suspendedUntil:null,emailVerified:1,deviceCount:0,lineCount:0}];
let role:string|null=null;
window.history.replaceState(null,'',window.location.pathname+'#reset='+'a'.repeat(64));
window.fetch=async(input,init)=>{
 const route=new URL(String(input)).searchParams.get('route')!;const body=init?.body?JSON.parse(String(init.body)):{};calls.push({route,body});
 const ok=(value:unknown,status=200)=>Response.json(value,{status});
 if(route==='session')return ok({user:role?{username:role==='admin'?'owner':'member',role}:null,csrf:'test-csrf'});
 if(route==='login'){role=body.username==='owner'?'admin':'user';return ok({user:{username:body.username,role},csrf:'test-csrf'});}
 if(['register','forgot-password','resend-verification','verify-email'].includes(route))return ok({ok:true});
 if(route==='reset-password')return ok({ok:true,csrf:'reset-csrf'});
 if(!role)return ok({error:'Autentificare necesară.'},401);
 if(route==='logout'){role=null;return ok({ok:true});}
 if(route==='devices')return ok({devices:[]});if(route==='lines')return ok({lines:[],legacyCount:0});
 if(route==='admin/users')return ok({users,mailConfigured:true});
 if(route.startsWith('admin/')){
  if(body.adminPassword!=='correct-admin-password')return ok({error:'Confirmă acțiunea cu parola ta de administrator.'},403);
  if(route==='admin/create')users.push({id:3,username:body.username,email:body.email,role:'user',status:'pending',suspendedUntil:null,emailVerified:0,deviceCount:0,lineCount:0});
  if(route==='admin/status')users.find(user=>user.id===body.id)!.status=body.status;
  if(route==='admin/delete')users.splice(users.findIndex(user=>user.id===body.id),1);
  return ok({ok:true});
 }
 throw Error('Unexpected mocked route '+route);
};
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(read:()=>unknown,label:string){for(let n=0;n<100;n++){if(read())return;await wait(50);}throw Error('Timed out: '+label);}
function assert(value:unknown,label:string){if(!value)throw Error(label);checks.push(label);}
const button=(text:string)=>Array.from(document.querySelectorAll('button')).find(item=>item.textContent?.trim()===text);
async function click(text:string){await until(()=>button(text),text);button(text)!.click();await wait(100);}
function input(selector:string,value:string){const node=document.querySelector<HTMLInputElement>(selector)!;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(node,value);node.dispatchEvent(new Event('input',{bubbles:true}));}
async function adminAction(kind:string){const row=Array.from(document.querySelectorAll('.admin-list article')).find(row=>row.textContent?.includes('member@example.test'))!;Array.from(row.querySelectorAll('button')).find(item=>item.textContent===kind)!.click();await wait(80);input('[aria-label="Parola adminului pentru acțiune"]','correct-admin-password');await wait(40);await click('Confirmă acțiunea');}
async function run(){
 await import('../portal/src/main');
 await until(()=>button('Salvează parola nouă'),'password reset link');
 assert(!window.location.hash,'Reset token is removed from browser address before submission');
 input('input[autocomplete="new-password"]','new-password-for-test');input('[aria-label="Confirmă parola"]','new-password-for-test');await wait(40);await click('Salvează parola nouă');
 assert(calls.some(call=>call.route==='reset-password'&&call.body.token==='a'.repeat(64))&&button('Intră în cont'),'Reset form submits the email token and returns to login without automatic sign-in');
 await click('Creează cont');input('input[autocomplete="username"]','newmember');input('[aria-label="E-mail cont"]','newmember@example.test');input('input[autocomplete="new-password"]','member-long-password');input('[aria-label="Confirmă parola"]','different-password');await wait(40);await click('Înregistrează contul');
 assert(!calls.some(call=>call.route==='register')&&document.body.textContent?.includes('Parolele nu coincid'),'Registration rejects mismatched passwords');
 input('input[autocomplete="new-password"]','member-long-password');input('[aria-label="Confirmă parola"]','member-long-password');await wait(40);await click('Înregistrează contul');
 assert(calls.some(call=>call.route==='register')&&document.body.textContent?.includes('link de confirmare'),'Self-registration explains email confirmation and requires no administrator');
 await click('Am uitat parola');input('[aria-label="E-mail cont"]','member@example.test');await wait(40);await click('Trimite e-mail');
 assert(calls.some(call=>call.route==='forgot-password')&&document.body.textContent?.includes('Dacă există un cont eligibil'),'Recovery presents a generic response without disclosing account existence');
 await click('Înapoi la autentificare');input('input[autocomplete="username"]','member');input('input[type="password"]','member-long-password');await wait(40);await click('Intră în cont');
 assert(!button('Administrează conturile'),'Ordinary users do not see administrator controls');
 await click('Ieșire');input('input[autocomplete="username"]','owner');input('input[type="password"]','correct-admin-password');await wait(40);await click('Intră în cont');await click('Administrează conturile');
 await until(()=>document.querySelector('.admin-list article'),'admin users');
 assert(!document.querySelector('.admin-list article:first-child button'),'Original administrator is protected from self-suspension and deletion');
 input('[aria-label="Utilizator nou"]','createdmember');input('[aria-label="E-mail utilizator nou"]','created@example.test');input('[aria-label="Parolă utilizator nou"]','initial-long-password');input('[aria-label="Confirmă crearea cu parola adminului"]','wrong-password');await wait(40);await click('Creează cont și trimite confirmarea');
 assert(document.querySelector('[role="alert"]')?.textContent?.includes('parola ta de administrator'),'Sensitive admin actions require the current administrator password');
 input('[aria-label="Parolă utilizator nou"]','initial-long-password');input('[aria-label="Confirmă crearea cu parola adminului"]','correct-admin-password');await wait(40);await click('Creează cont și trimite confirmarea');
 assert(document.querySelector('.admin-list')?.textContent?.includes('createdmember')&&document.body.textContent?.includes('Confirmare e-mail în așteptare'),'Administrator can create a regular account awaiting email confirmation');
 await adminAction('Suspendă');assert(users[1].status==='suspended','Administrator can suspend an account');
 await adminAction('Blochează');assert(users[1].status==='blocked','Administrator can block an account');
 await adminAction('Reactivează');assert(users[1].status==='active','Administrator can reactivate an account');
 const before=calls.filter(call=>call.route==='admin/delete').length;const row=Array.from(document.querySelectorAll('.admin-list article')).find(row=>row.textContent?.includes('member@example.test'))!;Array.from(row.querySelectorAll('button')).find(item=>item.textContent==='Șterge contul')!.click();await wait(100);
 assert(calls.filter(call=>call.route==='admin/delete').length===before&&document.body.textContent?.includes('șterse definitiv'),'Account deletion requires an explicit confirmation');
 input('[aria-label="Parola adminului pentru acțiune"]','correct-admin-password');await wait(40);await click('Confirmă acțiunea');assert(!users.some(user=>user.id===2),'Administrator can delete the confirmed target account');
 assert(document.documentElement.scrollWidth<=window.innerWidth+2,'Account forms and admin actions fit the current screen width');
 (window as unknown as{subtitleTest:unknown}).subtitleTest={ok:true,checks};
}
run().catch(error=>(window as unknown as{subtitleTest:unknown}).subtitleTest={ok:false,error:String(error),checks});
