begin;

create table submission_media.edit_media_clips (
  asset_id uuid primary key references submission_media.assets(id),
  submission_id uuid not null references submission_media.submissions(id),
  master_id uuid not null references submission_media.assets(id),
  baseline jsonb not null,
  state text not null check(state in ('staged','abandoned','saved')),
  private_candidate boolean not null
);
create unique index edit_media_clip_slot on submission_media.edit_media_clips(submission_id) where state='staged';
alter table submission_media.edit_media_clips enable row level security;
revoke all on submission_media.edit_media_clips from public,anon,authenticated,service_role,media_broker_do_login;

create function submission_media.edit_saved_media_baseline(p_submission uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_array(t.updated_at,s.working_master_id,s.current_master_id,s.accepted_preview_id,
    s.current_preview_id,s.accepted_artwork_id,s.current_artwork_id,s.selection_master_id,s.selection_start_ms,s.selection_end_ms)
  from submission_media.submissions s join public.tracks t on t.id=s.track_id and t.artist_user_id=s.owner_id
  where s.id=p_submission and s.deleted_at is null
$$;
revoke all on function submission_media.edit_saved_media_baseline(uuid) from public,anon,authenticated,service_role;

create function submission_media.edit_media_clip_hidden(p_asset uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from submission_media.edit_media_clips c
    where c.asset_id=p_asset and c.private_candidate and c.state<>'saved')
$$;
revoke all on function submission_media.edit_media_clip_hidden(uuid) from public,anon,authenticated,service_role;

create function submission_media.edit_media_clip_playable(p_actor uuid,p_submission uuid,p_asset uuid)
returns boolean language sql stable set search_path='' as $$
  select not submission_media.edit_media_clip_hidden(p_asset) or exists(
    select 1 from submission_media.edit_media_clips c
    join submission_media.submissions s on s.id=c.submission_id
    join public.user_profiles u on u.id=s.owner_id and u.role='artist'
    join public.tracks t on t.id=s.track_id and t.artist_user_id=s.owner_id
    where c.asset_id=p_asset and c.submission_id=p_submission and c.state='staged' and s.owner_id=p_actor
      and t.status in ('draft','approved') and c.baseline=submission_media.edit_saved_media_baseline(s.id)
      and not exists(select 1 from submission_media.master_reviews r where r.submission_id=s.id and r.state='pending')
  )
$$;
revoke all on function submission_media.edit_media_clip_playable(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.media_edit_saved_preview(
  p_submission uuid,p_master uuid,p_start bigint,p_end bigint,p_revision bigint,p_key uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare s submission_media.submissions; m submission_media.assets; o submission_media.operations;
  clip uuid; first_frame bigint; last_frame bigint; candidate boolean:=false;
begin
  perform submission_media.require_capability('reservations');
  s:=submission_media.lock_owned(p_submission,null);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('media-preview-quota:'||s.owner_id::text,0));
  o:=submission_media.begin_operation(s.id,'generate_preview',p_key,jsonb_build_object(
    'surface','edit_saved','master',p_master,'start',p_start,'end',p_end,'revision',p_revision));
  if o.state='complete' then return o.result; end if;
  s:=submission_media.edit_media_target(p_submission);
  if p_revision is distinct from s.revision then raise exception 'STALE_REVISION' using errcode='40001'; end if;
  if p_master is null or p_master is distinct from s.working_master_id then
    raise exception 'Saved master required' using errcode='22023';
  end if;
  perform submission_media.check_region(p_master,p_start,p_end);
  select * into m from submission_media.assets where id=p_master and submission_id=s.id and kind='source_master';
  if not submission_media.edit_media_ready(s.id,m.id,'source_master') or not exists(
    select 1 from submission_media.assets w where w.submission_id=s.id and w.source_asset_id=m.id
      and w.generation_profile='waveform-minmax-v1' and submission_media.edit_media_ready(s.id,w.id,'waveform')
  ) then raise exception 'Waveform not ready' using errcode='55000'; end if;

  first_frame:=floor(p_start::numeric*m.sample_rate/1000)::bigint;
  last_frame:=case when m.duration_us<15000000 then m.measured_frames else floor(p_end::numeric*m.sample_rate/1000)::bigint end;
  select a.id into clip from submission_media.assets a where a.submission_id=s.id and a.source_asset_id=m.id
    and a.kind='buyer_preview' and a.start_sample=first_frame and a.end_sample=last_frame
    and a.generation_profile='preview-aac-lc-v1';
  if clip is null then
    if (select count(*) from submission_media.assets a join submission_media.submissions x on x.id=a.submission_id
      where x.owner_id=s.owner_id and a.kind='buyer_preview' and a.created_at>now()-interval '1 hour')>=20 then
      raise exception 'Preview limit reached' using errcode='54000';
    end if;
    clip:=gen_random_uuid();
    candidate:=true;
    insert into submission_media.assets(id,submission_id,operation_id,kind,origin,bucket,object_path,reservation_expires_at,
      source_asset_id,region_start_ms,region_end_ms,start_sample,end_sample,generation_profile)
      values(clip,s.id,o.id,'buyer_preview','generated','submission-derived',
        s.owner_id::text||'/'||s.id::text||'/'||clip::text||'/preview.m4a',clock_timestamp()+interval '24 hours',
        m.id,p_start,p_end,first_frame,last_frame,'preview-aac-lc-v1');
    insert into submission_media.jobs(submission_id,asset_id,operation_id,job_type,profile_version)
      values(s.id,clip,o.id,'preview_generation','preview-aac-lc-v1');
    perform submission_media.append_event(s.id,'preview_requested',clip,o.id,null,null,'artist');
  else
    if not exists(select 1 from submission_media.assets a where a.id=clip
      and a.region_start_ms=p_start and a.region_end_ms=p_end) then
      raise exception 'Exact preview interval required' using errcode='22023';
    end if;
    candidate:=submission_media.edit_media_clip_hidden(clip);
    if not candidate and clip is distinct from s.accepted_preview_id and clip is distinct from s.current_preview_id then
      raise exception 'Existing preview belongs to the ordinary workflow' using errcode='22023';
    end if;
  end if;
  update submission_media.edit_media_clips set state='abandoned' where submission_id=s.id and state='staged' and asset_id<>clip;
  insert into submission_media.edit_media_clips(asset_id,submission_id,master_id,baseline,state,private_candidate)
    values(clip,s.id,m.id,submission_media.edit_saved_media_baseline(s.id),'staged',candidate)
    on conflict(asset_id) do update set baseline=excluded.baseline,state='staged',private_candidate=excluded.private_candidate;
  return submission_media.finish_operation(o.id,jsonb_build_object('asset_id',clip,'revision',submission_media.bump(s.id)));
end;
$$;

create function public.media_edit_saved_abandon(p_submission uuid,p_preview uuid,p_revision bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s submission_media.submissions; c submission_media.edit_media_clips;
begin
  perform submission_media.require_capability('reservations');
  s:=submission_media.lock_owned(p_submission,null);
  select * into c from submission_media.edit_media_clips where asset_id=p_preview and submission_id=s.id;
  if not found or c.state='saved' then raise exception 'Candidate unavailable' using errcode='42501'; end if;
  if c.state='abandoned' then return jsonb_build_object('asset_id',p_preview,'status','abandoned','revision',s.revision); end if;
  if p_revision is distinct from s.revision then raise exception 'STALE_REVISION' using errcode='40001'; end if;
  update submission_media.edit_media_clips set state='abandoned' where asset_id=p_preview;
  return jsonb_build_object('asset_id',p_preview,'status','abandoned','revision',submission_media.bump(s.id));
end;
$$;

create function public.media_edit_saved_commit(
  p_submission uuid,p_master uuid,p_waveform uuid,p_preview uuid,p_artwork uuid,
  p_mode text,p_revision bigint,p_key uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare s submission_media.submissions; o submission_media.operations; clip submission_media.edit_media_clips;
  p submission_media.assets;
begin
  perform submission_media.require_capability('reservations');
  s:=submission_media.lock_owned(p_submission,null);
  o:=submission_media.begin_operation(s.id,'submit_uploads',p_key,jsonb_build_object(
    'surface','edit_saved','master',p_master,'waveform',p_waveform,'preview',p_preview,
    'artwork',p_artwork,'mode',p_mode,'revision',p_revision));
  if o.state='complete' then return o.result; end if;
  s:=submission_media.edit_media_target(p_submission);
  perform 1 from public.tracks where id=s.track_id and artist_user_id=s.owner_id for update;
  if not found or p_revision is distinct from s.revision then raise exception 'STALE_REVISION' using errcode='40001'; end if;
  -- The existing SEC master review requires a replacement master. A saved
  -- media edit cannot create that review or activate a Buyer asset.
  if p_mode is distinct from 'draft' then raise exception 'Master replacement required for review' using errcode='22023'; end if;
  if (p_preview is null and (p_master is not null or p_waveform is not null or p_artwork is null))
    or (p_preview is not null and (p_master is null or p_waveform is null)) then
    raise exception 'Exact saved edit required' using errcode='22023';
  end if;
  if p_artwork is not null then
    perform submission_media.require_edit_media_candidate(s.id,p_artwork);
    if not submission_media.edit_media_ready(s.id,p_artwork,'artwork') then
      raise exception 'Ready artwork required' using errcode='22023';
    end if;
  end if;
  if p_preview is not null then
    select * into clip from submission_media.edit_media_clips
      where asset_id=p_preview and submission_id=s.id and master_id=p_master and state='staged';
    if not found or clip.baseline is distinct from submission_media.edit_saved_media_baseline(s.id)
      or p_master is distinct from s.working_master_id then raise exception 'STALE_REVISION' using errcode='40001'; end if;
    select * into p from submission_media.assets where id=p_preview and submission_id=s.id and source_asset_id=p_master
      and generation_profile='preview-aac-lc-v1';
    if p.id is null or not submission_media.edit_media_ready(s.id,p_preview,'buyer_preview')
      or not submission_media.edit_media_ready(s.id,p_master,'source_master')
      or not exists(select 1 from submission_media.assets w where w.id=p_waveform and w.source_asset_id=p_master
        and w.generation_profile='waveform-minmax-v1' and submission_media.edit_media_ready(s.id,w.id,'waveform')) then
      raise exception 'Exact ready preview required' using errcode='22023';
    end if;
    perform submission_media.check_region(p_master,p.region_start_ms,p.region_end_ms);
    update submission_media.edit_media_clips set state='saved' where asset_id=p_preview;
    update submission_media.submissions set selection_master_id=p_master,
      selection_start_ms=p.region_start_ms,selection_end_ms=p.region_end_ms where id=s.id;
    perform submission_media.confirm_selected_preview(s.id);
    if not exists(select 1 from submission_media.submissions where id=s.id and accepted_preview_id=p_preview) then
      raise exception 'Exact preview required' using errcode='22023';
    end if;
  end if;
  if p_artwork is not null then
    update submission_media.upload_files set retired_at=clock_timestamp(),retired_reason='replaced'
      where submission_id=s.id and role='artwork' and retired_at is null;
    insert into submission_media.upload_files(asset_id,submission_id,role,label)
      values(p_artwork,s.id,'artwork','Cover artwork');
    update submission_media.edit_media_candidates set committed_at=clock_timestamp() where asset_id=p_artwork;
    update submission_media.assets set accepted_at=coalesce(accepted_at,clock_timestamp()),
      accepted_by=coalesce(accepted_by,s.owner_id) where id=p_artwork;
    update submission_media.submissions set accepted_artwork_id=p_artwork where id=s.id;
    perform submission_media.append_event(s.id,'artwork_accepted',p_artwork,o.id,null,null,'artist');
  end if;
  return submission_media.finish_operation(o.id,jsonb_build_object(
    'track_id',s.track_id,'mode','draft','revision',submission_media.bump(s.id)));
end;
$$;

create function public.media_edit_saved_read(p_submission uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=submission_media.require_actor('artist'); result jsonb; clip jsonb;
begin
  result:=public.media_edit_candidate_read(p_submission);
  select jsonb_build_object('asset',submission_media.asset_dto(c.asset_id),'master_id',c.master_id,
    'stale',c.baseline is distinct from submission_media.edit_saved_media_baseline(c.submission_id)
      or not submission_media.edit_media_clip_playable(actor,c.submission_id,c.asset_id),
    'job',(select jsonb_build_object('id',j.id,'state',j.state,'retryable',j.retryable)
      from submission_media.jobs j where j.submission_id=c.submission_id and j.asset_id=c.asset_id
        and j.job_type='preview_generation'))
  into clip from submission_media.edit_media_clips c where c.submission_id=p_submission and c.state='staged';
  return result||jsonb_build_object('clip',clip);
end;
$$;

revoke all on function public.media_edit_saved_preview(uuid,uuid,bigint,bigint,bigint,uuid),
  public.media_edit_saved_abandon(uuid,uuid,bigint),public.media_edit_saved_read(uuid),
  public.media_edit_saved_commit(uuid,uuid,uuid,uuid,uuid,text,bigint,uuid) from public,anon,service_role;
grant execute on function public.media_edit_saved_preview(uuid,uuid,bigint,bigint,bigint,uuid),
  public.media_edit_saved_abandon(uuid,uuid,bigint),public.media_edit_saved_read(uuid),
  public.media_edit_saved_commit(uuid,uuid,uuid,uuid,uuid,text,bigint,uuid) to authenticated;

-- Preserve ordinary workflow behavior except explicit exclusion of private
-- staged clip assets. The installed routines retain their original ACLs.
do $patch$
declare body text; anchor text;
begin
  body:=pg_get_functiondef('public.media_accept_asset(uuid,uuid,bigint,uuid)'::regprocedure);
  anchor:='  o:=submission_media.begin_operation(s.id,case a.kind';
  if position(anchor in body)=0 then raise exception 'Unexpected ordinary acceptance contract'; end if;
  execute replace(body,anchor,$text$  if submission_media.edit_media_clip_hidden(a.id) then
    raise exception 'Candidate requires Edit Track save' using errcode='42501'; end if;
$text$||anchor);

  body:=pg_get_functiondef('submission_media.confirm_selected_preview(uuid)'::regprocedure);
  anchor:=$text$ and a.generation_profile='preview-aac-lc-v1'$text$;
  if position(anchor in body)=0 then raise exception 'Unexpected ordinary confirmation contract'; end if;
  execute replace(body,anchor,anchor||' and not submission_media.edit_media_clip_hidden(a.id)');

  body:=pg_get_functiondef('public.media_request_preview(uuid,bigint,uuid)'::regprocedure);
  anchor:='  if a is null then';
  if position(anchor in body)=0 then raise exception 'Unexpected ordinary preview contract'; end if;
  execute replace(body,anchor,$text$  if submission_media.edit_media_clip_hidden(a) then
    raise exception 'Candidate requires Edit Track save' using errcode='42501'; end if;
$text$||anchor);

  body:=pg_get_functiondef('public.media_upload_playback(uuid,uuid)'::regprocedure);
  anchor:='submission_media.edit_media_candidate_visible(auth.uid(),s.id,source_asset_id));';
  if position(anchor in body)=0 then raise exception 'Unexpected owner clip playback contract'; end if;
  execute replace(body,anchor,replace(anchor,';', '')||
    ' and submission_media.edit_media_clip_playable(auth.uid(),s.id,id);');

  body:=pg_get_functiondef('public.media_upload_playback_authorized(uuid,uuid,uuid)'::regprocedure);
  anchor:=$text$and a.kind in ('buyer_preview','waveform')$text$;
  if position(anchor in body)=0 then raise exception 'Unexpected server clip playback contract'; end if;
  execute replace(body,anchor,anchor||' and submission_media.edit_media_clip_playable(p_actor,s.id,a.id)');

  body:=pg_get_functiondef('submission_media.upload_state(uuid,boolean)'::regprocedure);
  anchor:=$text$and a.source_asset_id=s.working_master_id),'[]')$text$;
  if position(anchor in body)=0 then raise exception 'Unexpected clip projection contract'; end if;
  body:=replace(body,anchor,$text$and a.source_asset_id=s.working_master_id and not submission_media.edit_media_clip_hidden(a.id)),'[]')$text$);
  anchor:='where j.submission_id=s.id and not exists(';
  if position(anchor in body)=0 then raise exception 'Unexpected clip job projection contract'; end if;
  execute replace(body,anchor,'where j.submission_id=s.id and not submission_media.edit_media_clip_hidden(a.id) and not exists(');
end
$patch$;


create function public.media_edit_saved_retry(
  p_submission uuid,p_preview uuid,p_job uuid,p_revision bigint,p_key uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare s submission_media.submissions;
begin
  s:=submission_media.edit_media_target(p_submission);
  if not exists(select 1 from submission_media.edit_media_clips c
    join submission_media.jobs j on j.asset_id=c.asset_id and j.submission_id=c.submission_id
    where c.asset_id=p_preview and c.submission_id=s.id and c.state='staged' and c.private_candidate
      and c.baseline=submission_media.edit_saved_media_baseline(s.id) and j.id=p_job and j.job_type='preview_generation') then
    raise exception 'Candidate job unavailable' using errcode='42501';
  end if;
  return public.media_retry_job(p_submission,p_job,p_revision,p_key);
end;
$$;
revoke all on function public.media_edit_saved_retry(uuid,uuid,uuid,bigint,uuid) from public,anon,service_role;
grant execute on function public.media_edit_saved_retry(uuid,uuid,uuid,bigint,uuid) to authenticated;

do $patch$
declare body text; anchor text;
begin
  body:=pg_get_functiondef('public.media_read_submission(uuid)'::regprocedure);
  anchor:='where submission_id=s.id order by created_at desc limit 100';
  if position(anchor in body)=0 then raise exception 'Unexpected historical media projection contract'; end if;
  execute replace(body,anchor,'where submission_id=s.id and not submission_media.edit_media_clip_hidden(id) order by created_at desc limit 100');

  body:=pg_get_functiondef('submission_media.upload_state(uuid,boolean)'::regprocedure);
  anchor:=$text$from submission_media.assets where submission_id=s.id),'[]') else$text$;
  if position(anchor in body)=0 then raise exception 'Unexpected Admin integrity projection contract'; end if;
  execute replace(body,anchor,$text$from submission_media.assets where submission_id=s.id and not submission_media.edit_media_clip_hidden(id)),'[]') else$text$);

  body:=pg_get_functiondef('public.media_retry_job(uuid,uuid,bigint,uuid)'::regprocedure);
  anchor:=$text$  if not found then raise exception 'Job cannot retry'$text$;
  if position(anchor in body)=0 then raise exception 'Unexpected clip retry contract'; end if;
  execute replace(body,anchor,$text$  if found and not submission_media.edit_media_clip_playable(auth.uid(),s.id,j.asset_id) then
    raise exception 'Candidate unavailable' using errcode='42501'; end if;
$text$||anchor);

  body:=pg_get_functiondef('submission_media.claim_job()'::regprocedure);
  anchor:='select * into j from submission_media.jobs where attempt<max_attempts and';
  if position(anchor in body)=0 then raise exception 'Unexpected clip claim contract'; end if;
  execute replace(body,anchor,anchor||' (not submission_media.edit_media_clip_hidden(jobs.asset_id)
    or exists(select 1 from submission_media.submissions cs where cs.id=jobs.submission_id
      and submission_media.edit_media_clip_playable(cs.owner_id,cs.id,jobs.asset_id))) and');

  perform pg_advisory_xact_lock(731003,4);
  body:=pg_get_functiondef('submission_media.do_admit(uuid,uuid,text)'::regprocedure);
  if md5(body)='b205934f3d7c9e972b33648efc6f9568' then
    perform 1 from submission_media.do_control where singleton and enabled is false for update;
    if not found
      or exists (select 1 from submission_media.do_runs where state = 'issued')
      or exists (select 1 from submission_media.december_window where closed_at is null and expires_at > clock_timestamp()) then
      raise exception 'December worker admission must be suspended';
    end if;
    -- Exclude private, unsaved clips even when their sample bounds match the
    -- signed tuple. Keep the ordinary slot, exact stage and expiry checks.
    anchor:='and x.created_at>=w.cutoff';
    execute replace(body,anchor,'and not submission_media.edit_media_clip_hidden(a.id) '||anchor);
    body:=pg_get_functiondef(to_regprocedure('submission_media.december_assert_live(uuid,uuid)'));
    if md5(body) is distinct from 'f65161b80ed2f4173918ecb5b9f595a0' then
      raise exception 'Unexpected December live authority contract';
    end if;
    anchor:='and j.created_at>=w.cutoff';
    execute replace(body,anchor,'and not submission_media.edit_media_clip_hidden(a.id) '||anchor);
  else
    anchor:='and x.job_type in';
    if md5(body) is distinct from 'fe4870a8fcde0bbb5869a6b335190ad4' or position(anchor in body)=0 then
      raise exception 'Unexpected fenced clip claim contract';
    end if;
    execute replace(body,anchor,'and submission_media.edit_media_clip_playable(s.owner_id,s.id,x.asset_id) '||anchor);
  end if;
end
$patch$;

commit;
