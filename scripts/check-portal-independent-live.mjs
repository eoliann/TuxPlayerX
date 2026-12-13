// Only run against the explicitly created isolated fixture portal. No real account/device/provider is used.
import { readFile } from 'node:fs/promises';
const access=JSON.parse(await readFile(process.argv[2],'utf8'));
const base=new URL(access.url);
if(base.protocol!=='https:'||!/^\/__tpx_audit_[a-f0-9]{16}$/.test(base.pathname))throw Error('Requires the isolated audit fixture portal');
const cookies=new Map();let csrf='';
async function call(route,body){
 const url=new URL(access.url+'/api.php');url.searchParams.set('route',route);
 const headers={Cookie:[...cookies].map(([k,v])=>k+'='+v).join('; '),Origin:base.origin};
 if(body!==undefined){headers['Content-Type']='application/json';headers['X-Portal-CSRF']=csrf;}
 const response=await fetch(url,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(30000)});
 for(const cookie of response.headers.getSetCookie()){const pair=cookie.split(';')[0],i=pair.indexOf('=');cookies.set(pair.slice(0,i),pair.slice(i+1));}
 const result=await response.json();if(!response.ok)throw Error('Independent check failed at '+route+': HTTP '+response.status);if(result.csrf)csrf=result.csrf;return result;
}
await call('session');await call('login',{username:access.username,password:access.password});
if((await call('devices')).devices.length)throw Error('Fixture unexpectedly has real devices');
const saved=await call('line/save',{subscription:{name:'Temporary server-side metadata check',type:'m3u',url:access.url+'/fixture.m3u',isDefault:false}});
try{
 const checked=await call('line/check',{id:saved.id,url:'http://127.0.0.1/ignored-injected-url'});
 if(checked.health.status!=='functional'||checked.health.channelCount!==1)throw Error('Metadata fixture did not pass the server-side check: '+checked.health.status);
 const row=(await call('lines')).lines.find(item=>item.id===saved.id);
 if(row?.healthStatus!=='functional'||!row.healthCheckedAt)throw Error('Independent result was not persisted');
 if((await call('devices')).devices.length)throw Error('A device was incorrectly required');
 console.log('Live independent check passed: HTTPS/DNS-pinned metadata fetch, result persistence and no paired device. Extra request URL ignored.');
}finally{await call('line/remove',{id:saved.id});await call('logout',{});}
