// Real production Next + Supabase SDK, synthetic loopback Auth/Storage and actual migration SQL/RLS.
import {startArtistFixture,anonKey,serviceKey} from '../tests/helpers/artist-onboarding-provider-fixture.mjs';
import {chromium,firefox,webkit,expect} from '@playwright/test';
import sharp from 'sharp';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import assert from 'node:assert/strict';
const output=path.resolve(process.env.TSE_ARTIST_TEST_OUTPUT_DIR||'/private/tmp/tse-system02-artist-browser');await fs.mkdir(output,{recursive:true,mode:0o700});
const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
const fixture=await startArtistFixture(),origin=`http://127.0.0.1:${port}`;
const env={...Object.fromEntries(['PATH','HOME','TMPDIR','LANG','SHELL','USER'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),NODE_ENV:'production',NEXT_TELEMETRY_DISABLED:'1',NEXT_PUBLIC_APP_URL:origin,NEXT_PUBLIC_SUPABASE_URL:fixture.url,NEXT_PUBLIC_SUPABASE_ANON_KEY:anonKey,SUPABASE_SERVICE_ROLE_KEY:serviceKey,SYNC_EXCHANGE_PAYMENT_MODE:'disabled',SYNC_EXCHANGE_DEMO_MODE:'false',TSE_BUILD_DEPLOYMENT_TARGET:'local'};
const result={scope:'Local production browser + synthetic loopback provider + real SQL/RLS. No hosted or formal acceptance.',browsers:[],assertions:[],errors:[],hostedMutations:0};let app,browser,lastPage,serverHandle;
async function command(args,log){const f=await fs.open(path.join(output,log),'w');const child=spawn(process.execPath,args,{cwd:process.cwd(),env,stdio:['ignore',f.fd,f.fd]});const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});await f.close();if(code!==0)throw Error(`Local command failed (${log}): ${code}`);}
async function check(name,fn){await fn();result.assertions.push(name);console.log('PASS '+name);}
async function waitApp(){for(let i=0;i<120;i++){try{if((await fetch(origin+'/login')).ok)return;}catch{}await new Promise(r=>setTimeout(r,500));}throw Error('Local server unavailable');}
async function login(page,email){await page.context().clearCookies();await page.goto(origin+'/login');await page.locator('[name=email]').fill(email);await page.locator('[name=password]').fill('SyntheticPassword!123');await page.getByTestId('login-submit').click();}
const fill=async(page,key,value)=>page.locator(`[name="${key}"]`).fill(value);
const image={name:'synthetic.png',mimeType:'image/png',buffer:await sharp({create:{width:32,height:32,channels:3,background:'#3a7b9a'}}).png().toBuffer()};
try{
 await command(['node_modules/next/dist/bin/next','build'],'build.log');result.build='PASS';serverHandle=await fs.open(path.join(output,'server.log'),'w');app=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{cwd:process.cwd(),env,stdio:['ignore',serverHandle.fd,serverHandle.fd]});await waitApp();
 for(const [name,type]of [['chromium',chromium],['firefox',firefox],['webkit',webkit]]){
  try{await fs.access(type.executablePath());}catch{result.browsers.push({name,status:'NOT AVAILABLE locally'});continue;}
  browser=await type.launch({headless:true});const context=await browser.newContext({viewport:{width:1440,height:1000}});const page=await context.newPage();lastPage=page;await context.route('**/*',route=>{const u=new URL(route.request().url());return ['127.0.0.1','localhost'].includes(u.hostname)||u.protocol==='data:'?route.continue():route.abort();});page.on('pageerror',e=>result.errors.push(e.message));
  const email=`${name}-onboarding@fixture.invalid`;let actor,completed,avatar;
  const row=async()=> (await fixture.query('select to_jsonb(u) value from user_profiles u where id=$1',[actor])).rows[0].value;
  const rightsSnapshot = async () => (await fixture.query(
   'select d.declarations, a.default_licensing_preferences from artist_account_details d join artist_profiles a using (user_id) where d.user_id=$1', [actor],
  )).rows[0];
  const profileSnapshot = async () => (await fixture.query(
   'select u.full_name, u.avatar_path, u.onboarding_completed_at, a.artist_name, a.bio, d.identity, n.notice_version, n.notice_snapshot from user_profiles u join artist_profiles a on a.user_id=u.id join artist_account_details d on d.user_id=u.id join artist_account_acceptances n on n.user_id=u.id where u.id=$1', [actor],
  )).rows[0];
  const accountUrl = origin + '/artist/rights-holders#account-declarations';
  async function basics(){await fill(page,'fullName','Synthetic Account');await fill(page,'artistName','Public Synthetic Stage');await fill(page,'legalName','Private Legal Representative');await page.locator('[name=entityType]').selectOption('company');await fill(page,'businessName','Private Studio Limited');await page.locator('[name=country]').selectOption('GB');await fill(page,'contactEmail','private-contact@fixture.invalid');await page.locator('[name=avatarFile]').setInputFiles(image);}
  await check(name+': new Artist signup, explicit confirmation and canonical role',async()=>{
   await page.goto(origin+'/signup/artist');await fill(page,'fullName','Synthetic Artist');await fill(page,'email',email);await fill(page,'password','SyntheticPassword!123');await page.getByRole('button',{name:'Continue',exact:true}).click();await page.getByRole('status').filter({hasText:'Check your email'}).waitFor();actor=fixture.accounts.get(email).id;assert.equal((await row()).role,'artist');const token=fixture.latestToken(email,'signup');await page.goto(origin+'/auth/email-action?flow=signup&type=signup&token_hash='+token);await page.getByRole('link',{name:'Confirm Email',exact:true}).click();await page.waitForURL(/\/onboarding\/artist/);await expect(page.locator('[name=legalName]')).toBeVisible();
  });
  await check(name+': precommit failure is atomic; uncertain response preserves committed avatar; restart resumes',async()=>{
   await basics();fixture.failNextRpc('save_artist_account_step','before');await page.getByRole('button',{name:'Continue to Profile',exact:true}).click();await page.locator('[role=alert]:not(#__next-route-announcer__)').waitFor();assert.equal((await fixture.query('select count(*)::int n from artist_profiles where user_id=$1',[actor])).rows[0].n,0);assert.equal((await row()).onboarding_completed_at,null);
   await expect(page.getByRole('button',{name:'Continue to Profile',exact:true})).toBeEnabled();await basics();fixture.failNextRpc('save_artist_account_step','after');await page.getByRole('button',{name:'Continue to Profile',exact:true}).click();await page.locator('[role=alert]:not(#__next-route-announcer__)').waitFor();await expect(page.getByRole('button',{name:'Continue to Profile',exact:true})).toBeEnabled();avatar=(await row()).avatar_path;assert.ok(avatar);assert.ok(fixture.images.has(avatar));assert.equal((await fixture.query('select count(*)::int n from artist_profiles where user_id=$1',[actor])).rows[0].n,1);
   await login(page,email);await page.waitForURL(/\/onboarding\/artist/);await expect(page.locator('[name=bio]')).toBeVisible();assert.equal((await row()).onboarding_step,'profile');
  });
  await check(name+': public profile save-and-resume persists and mobile layout fits',async()=>{
   await fill(page,'bio','Synthetic public biography with enough artistic context for buyers.');await fill(page,'location','London');await fill(page,'website','https://public.fixture.invalid');await fill(page,'instagram','public_stage');await page.getByRole('button',{name:'Save and pause',exact:true}).click();await page.getByRole('status').filter({hasText:'saved'}).waitFor();await expect(page.locator('[name=masterRights]')).toBeVisible();await page.reload();await expect(page.locator('[name=masterRights]')).toBeVisible();await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:path.join(output,name+'-rights-mobile.png')});
  });
  await check(name+': separate rights, collaborators and explicit acknowledgment precede accurate completion',async()=>{
   await page.locator('[name=masterRights]').selectOption('shared');await page.locator('[name=publishingRights]').selectOption('none');await page.locator('[name=collaboratorStatus]').selectOption('listed');await fill(page,'collaboratorName','Private Collaborator');await fill(page,'defaultLicensingPreferences','Private internal preferences');await page.getByRole('button',{name:'Continue to First Track',exact:true}).click();assert.equal(await page.locator('[name=acceptNotice]').evaluate(e=>e.validity.valueMissing),true);assert.equal((await fixture.query('select count(*)::int n from artist_account_acceptances where user_id=$1',[actor])).rows[0].n,0);await page.locator('[name=acceptNotice]').check();await page.getByRole('button',{name:'Continue to First Track',exact:true}).click();await expect(page.locator('[name=firstTrackChoice][value=later]')).toBeVisible();await page.locator('[name=firstTrackChoice][value=later]').check();await page.getByRole('button',{name:'Review Completion',exact:true}).click();await expect(page.getByRole('button',{name:'Finish and open dashboard',exact:true})).toBeVisible();assert.equal((await row()).onboarding_completed_at,null);await page.getByRole('button',{name:'Finish and open dashboard',exact:true}).click();await page.waitForURL(/\/artist\/dashboard\?setup=complete/);completed=(await row()).onboarding_completed_at;assert.ok(completed);await page.getByRole('status').filter({hasText:'complete'}).waitFor();await page.setViewportSize({width:1440,height:1000});
  });
  await check(name+': completed profile editor synchronizes public fields and preserves finance and completion',async()=>{
   const before = await rightsSnapshot();
   await page.goto(origin+'/artist/profile');
   await expect(page.locator('[name=masterRights], [name=defaultLicensingPreferences]')).toHaveCount(0);
   await fill(page,'artistName','Updated Public Stage');await fill(page,'bio','Updated public biography with enough context for the buyer.');await fill(page,'website','');await page.getByRole('button',{name:'Save profile changes',exact:true}).click();await page.getByRole('status').filter({hasText:'Profile saved'}).waitFor();assert.equal((await row()).onboarding_completed_at,completed);assert.equal((await fixture.query('select artist_name,website from artist_profiles where user_id=$1',[actor])).rows[0].artist_name,'Updated Public Stage');
   assert.deepEqual(await rightsSnapshot(), before);
  });
  await check(name+': Buyer Preview excludes private identity, declarations, internal preferences and finance from HTML',async()=>{
   await page.getByRole('link',{name:'Open Buyer Preview',exact:true}).click();await expect(page.getByTestId('artist-buyer-preview')).toContainText('Updated Public Stage');const html=await page.content();for(const secret of ['Private Legal Representative','Private Studio Limited','private-contact@fixture.invalid','Private Collaborator','Private internal preferences',serviceKey])assert.equal(html.includes(secret),false,secret);await expect(page.getByRole('img',{name:/Updated Public Stage/})).toBeVisible();await page.screenshot({path:path.join(output,name+'-preview-desktop.png')});await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:path.join(output,name+'-preview-mobile.png')});await page.setViewportSize({width:1440,height:1000});
  });
  await check(name+': account editor prefills, saves collaborator pairs, clears preferences and preserves Profile',async()=>{
   await page.goto(accountUrl);
   await expect(page.locator('[name=masterRights]')).toHaveValue('shared');
   await expect(page.locator('[name=publishingRights]')).toHaveValue('none');
   await expect(page.locator('[name=collaboratorName]')).toHaveValue('Private Collaborator');
   await expect(page.locator('[name=defaultLicensingPreferences]')).toHaveValue('Private internal preferences');
   const before = await profileSnapshot();
   await page.screenshot({path:path.join(output,name+'-account-declarations-desktop.png'),fullPage:true});
   await page.locator('[name=masterRights]').selectOption('owner');
   await page.locator('[name=collaboratorRole]').selectOption('publisher');
   await fill(page,'collaboratorName','Updated Private Collaborator');
   await fill(page,'defaultLicensingPreferences','');
   await page.getByRole('button',{name:'Save account declarations'}).click();
   await expect(page.getByRole('status').filter({hasText:'Account declarations saved.'})).toBeVisible();
   await expect(page).toHaveURL(/rights-holders[?]saved=1$/);
   await expect(page.getByRole('status').filter({hasText:'Account declarations saved.'})).toBeFocused();
   const {declarations, default_licensing_preferences} = await rightsSnapshot();
   assert.equal(declarations.masterRights,'owner');
   assert.deepEqual(declarations.collaborators,[{name:'Updated Private Collaborator',role:'publisher'}]);
   assert.equal(default_licensing_preferences,null);
   assert.deepEqual(await profileSnapshot(),before);
   await page.goto(accountUrl);
   await expect(page.locator('[name=collaboratorName]')).toHaveValue('Updated Private Collaborator');
   await expect(page.locator('[name=defaultLicensingPreferences]')).toHaveValue('');
   await page.setViewportSize({width:390,height:844});
   const help = page.getByRole('button',{name:'About account declarations'});
   await help.press('Enter');
   await expect(page.getByRole('tooltip')).toBeVisible();
   const bounds = await page.getByRole('tooltip').boundingBox();
   assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 391);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   await page.screenshot({path:path.join(output,name+'-account-declarations-mobile-help.png')});
   await page.keyboard.press('Escape');
   await expect(page.getByRole('tooltip')).toBeHidden();
   await expect(help).toBeFocused();
   await page.screenshot({path:path.join(output,name+'-account-declarations-mobile.png'),fullPage:true});
   await page.setViewportSize({width:1440,height:1000});
  });
  await check(name+': Profile save makes an already loaded account editor stale without modifying declarations',async()=>{
   const profile = await context.newPage();
   try {
    await Promise.all([page.goto(accountUrl),profile.goto(origin+'/artist/profile')]);
    const before = await rightsSnapshot();
    await fill(profile,'artistName','Fresh Profile Change');
    await profile.getByRole('button',{name:'Save profile changes'}).click();
    await expect(profile.getByRole('status').filter({hasText:'Profile saved'})).toBeVisible();
    await page.locator('[name=masterRights]').selectOption('none');
    await page.getByRole('button',{name:'Save account declarations'}).click();
    await expect(page.getByText('Your account changed. Reload before saving again.')).toBeVisible();
    assert.deepEqual(await rightsSnapshot(),before);
   } finally {
    await profile.close();
   }
  });
  await check(name+': concurrent stale editor cannot overwrite a newer save',async()=>{
   const second=await context.newPage();await Promise.all([page.goto(origin+'/artist/profile'),second.goto(origin+'/artist/profile')]);await fill(page,'artistName','Concurrent Winner');await fill(second,'artistName','Stale Loser');await page.getByRole('button',{name:'Save profile changes',exact:true}).click();await page.getByRole('status').filter({hasText:'Profile saved'}).waitFor();await second.getByRole('button',{name:'Save profile changes',exact:true}).click();await second.locator('[role=alert]:not(#__next-route-announcer__)').waitFor();assert.equal((await fixture.query('select artist_name from artist_profiles where user_id=$1',[actor])).rows[0].artist_name,'Concurrent Winner');await second.close();
  });
  await check(name+': invalid image preserves active avatar; explicit removal clears all profile references',async()=>{
   await page.goto(origin+'/artist/profile');await page.locator('[name=avatarFile]').setInputFiles({name:'fake.png',mimeType:'image/png',buffer:Buffer.from('not an image')});await page.getByRole('button',{name:'Save profile changes',exact:true}).click();await page.locator('[role=alert]:not(#__next-route-announcer__)').waitFor();assert.equal((await row()).avatar_path,avatar);assert.ok(fixture.images.has(avatar));await page.goto(origin+'/artist/profile');await page.locator('[name=removeAvatar]').check();await page.getByRole('button',{name:'Save profile changes',exact:true}).click();await page.getByRole('status').filter({hasText:'Profile saved'}).waitFor();assert.equal((await row()).avatar_path,null);assert.equal((await row()).onboarding_payload.avatarPath,undefined);
  });
  await check(name+': revoked session cannot save an already loaded declarations form',async()=>{
   await page.goto(accountUrl);
   await page.locator('[name=masterRights]').selectOption('none');
   const before = await rightsSnapshot();
   fixture.invalidate(actor);
   await page.getByRole('button',{name:'Save account declarations'}).click();
   await page.waitForURL(/\/login/);
   assert.deepEqual(await rightsSnapshot(),before);
  });
  await check(name+': Buyer and anonymous sessions cannot enter Artist private profile or preview',async()=>{
   await login(page,'buyer@fixture.invalid');await page.waitForURL(/\/onboarding\/buyer/);await page.goto(origin+'/artist/profile');await page.waitForURL(/\/onboarding\/buyer/);
   await page.goto(accountUrl);await page.waitForURL(/\/onboarding\/buyer/);
   await context.clearCookies();await page.goto(origin+'/artist/profile/preview');await page.waitForURL(/\/login/);
   await page.goto(accountUrl);await page.waitForURL(/\/login/);
  });
  await context.close();await browser.close();browser=null;result.browsers.push({name,status:'PASS'});
 }
 assert.ok(result.browsers.some(x=>x.status==='PASS'));assert.deepEqual(result.errors,[]);result.status='PASS';
}catch(e){result.status='FAIL';result.failure=e.message;process.exitCode=1;if(lastPage){result.lastPath=new URL(lastPage.url()).pathname;result.lastText=(await lastPage.locator('body').innerText().catch(()=>'' )).slice(-5000);await lastPage.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});}result.calls=fixture.calls.slice(-20);console.error(e.stack);console.error(JSON.stringify({path:result.lastPath,text:result.lastText,calls:result.calls}));}finally{await browser?.close();if(app){app.kill('SIGTERM');await new Promise(r=>{if(app.exitCode!==null)return r();app.once('exit',r);setTimeout(r,5000);});}await serverHandle?.close();await fixture.close();await fs.writeFile(path.join(output,'results.json'),JSON.stringify(result,null,2)+'\n');}
