import http from 'node:http';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {readFile,writeFile,rename} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {RemoteBroker} from '/app/workers/media/remote-broker.mjs';
import {runOne} from '/app/workers/media/worker.mjs';
import {MediaTools} from '/app/workers/media/process.mjs';

function socketFetch(url,options){
 if(!url.startsWith('https://media-broker-staging-123456.us-east5.run.app/'))throw Error('Fixture broker target mismatch');
 const path=new URL(url).pathname;
 return new Promise((resolve,reject)=>{
  const req=http.request({socketPath:'/fixture/broker.sock',path,method:options.method,headers:options.headers,signal:options.signal},res=>{
   resolve(new Response(Readable.toWeb(res),{status:res.statusCode,headers:res.headers}));
  });
  req.once('error',reject);
  if(typeof options.body==='string')req.end(options.body);
  else pipeline(options.body,req).catch(reject);
 });
}
const tools=new MediaTools('/opt/media/bin');
await tools.verify();
await writeFile('/fixture/worker-ready','ready',{mode:0o600});
const until=Date.now()+180000;
for(let seq=1;seq<=6;seq++){
 let command;
 while(!command&&Date.now()<until){
  try{command=JSON.parse(await readFile('/fixture/job-'+seq,'utf8'));}
  catch(error){if(error.code!=='ENOENT')throw error;await delay(200);}
 }
 if(!command)throw Error('Fixture broker did not nominate a job');
 let result;
 try{
  const remote=new RemoteBroker(command.config,{token:async()=>command.token,fetcher:socketFetch});
  await runOne(remote,tools,command.build);
  result={ok:true};
 }catch(error){result={ok:false,code:error.code??'WORKER_ERROR'};}
 await writeFile('/fixture/result.tmp',JSON.stringify(result),{mode:0o600});
 await rename('/fixture/result.tmp','/fixture/result-'+seq);
 if(!result.ok)process.exit(1);
}
