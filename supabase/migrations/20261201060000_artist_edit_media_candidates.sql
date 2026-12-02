begin;

create table submission_media.edit_media_candidates (
  asset_id uuid primary key references submission_media.assets(id),
  submission_id uuid not null references submission_media.submissions(id),
  kind text not null check(kind in ('source_master','artwork')),
  track_version timestamptz not null,
  working_master_id uuid,
  active_master_id uuid,
  saved_preview_id uuid,
  active_preview_id uuid,
  saved_artwork_id uuid,
  active_artwork_id uuid,
  selection_master_id uuid,
  selection_start_ms bigint,
  selection_end_ms bigint,
  committed_at timestamptz,
  abandoned_at timestamptz
);
create unique index edit_media_candidate_slot on submission_media.edit_media_candidates(submission_id,kind)
  where abandoned_at is null and committed_at is null;
alter table submission_media.edit_media_candidates enable row level security;
revoke all on submission_media.edit_media_candidates from public,anon,authenticated,service_role,media_broker_do_login;

create function submission_media.edit_media_target(p_submission uuid)
returns submission_media.submissions language plpgsql security definer set search_path='' as $$
declare s submission_media.submissions;
begin
  perform submission_media.require_capability('reservations');
  s:=submission_media.lock_owned(p_submission,null);
  if s.track_id is null or not exists(
    select 1 from public.tracks t where t.id=s.track_id and t.artist_user_id=s.owner_id and t.status in ('draft','approved')
  ) or s.working_master_id is null or not exists(
    select 1 from submission_media.assets a where a.id=s.working_master_id and a.submission_id=s.id
      and a.kind='source_master' and a.technical_state='ready'
      and exists(select 1 from submission_media.upload_files f
        where f.asset_id=a.id and f.submission_id=s.id and f.role='master' and f.retired_at is null)
  ) then
    raise exception 'Managed edit unavailable' using errcode='42501';
  end if;
  if exists(select 1 from submission_media.master_reviews where submission_id=s.id and state='pending') then
    raise exception 'Review in progress' using errcode='55000';
  end if;
  return s;
end;
$$;
revoke all on function submission_media.edit_media_target(uuid) from public,anon,authenticated,service_role,media_broker_do_login;

create function public.media_edit_candidate_reserve(
  p_submission uuid,p_kind text,p_filename text,p_bytes bigint,p_revision bigint,p_key uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare s submission_media.submissions; o submission_media.operations;
  aid uuid:=gen_random_uuid(); expires timestamptz:=clock_timestamp()+interval '24 hours';
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'media-quota:'||submission_media.require_actor('artist')::text,0));
  s:=submission_media.lock_owned(p_submission,null);
  o:=submission_media.begin_operation(s.id,'reserve_upload',p_key,jsonb_build_object(
    'surface','edit_candidate','kind',p_kind,'filename',p_filename,'bytes',p_bytes,'revision',p_revision));
  if o.state='complete' then return o.result; end if;
  s:=submission_media.edit_media_target(p_submission);
  if p_revision is distinct from s.revision then raise exception 'STALE_REVISION' using errcode='40001'; end if;
  if p_kind is null or p_kind not in ('source_master','artwork') or p_bytes is null or p_bytes<1
    or p_bytes>(case when p_kind='artwork' then 10000000 else 150000000 end)
    or p_filename is null or length(p_filename) not between 1 and 255 or p_filename~'[[:cntrl:]/\\]'
    or (p_kind='artwork' and p_filename !~* '[.](jpg|jpeg|png|webp)$')
    or (p_kind='source_master' and p_filename !~* '[.](wav|aif|aiff|aifc|flac)$') then
    raise exception 'Invalid upload reservation' using errcode='22023';
  end if;
  if exists(select 1 from submission_media.edit_media_candidates
    where submission_id=s.id and kind=p_kind and abandoned_at is null and committed_at is null) then
    raise exception 'Candidate already reserved' using errcode='22023';
  end if;
  if (select count(*) from submission_media.assets a join submission_media.submissions x on x.id=a.submission_id
    where x.owner_id=s.owner_id and a.origin='upload' and a.technical_state='reserved'
      and a.storage_object_id is null and a.reservation_expires_at>clock_timestamp()
      and not exists(select 1 from submission_media.upload_files f where f.asset_id=a.id and f.retired_at is not null))>=4 then
    raise exception 'UPLOAD_TRANSFERS_FULL' using errcode='54000';
  end if;
  if (select count(*) from submission_media.assets a join submission_media.submissions x on x.id=a.submission_id
    where x.owner_id=s.owner_id and a.created_at>clock_timestamp()-interval '24 hours' and a.origin='upload')>=20 then
    raise exception 'UPLOAD_DAILY_QUOTA' using errcode='54000';
  end if;
  insert into submission_media.assets(id,submission_id,operation_id,kind,origin,display_filename,declared_bytes,bucket,object_path,reservation_expires_at)
    values(aid,s.id,o.id,p_kind,'upload',p_filename,p_bytes,
      case when p_kind='artwork' then 'submission-artwork' else 'submission-source' end,
      s.owner_id::text||'/'||s.id::text||'/'||aid::text||'/original',expires);
  insert into submission_media.edit_media_candidates(
    asset_id,submission_id,kind,track_version,working_master_id,active_master_id,saved_preview_id,active_preview_id,saved_artwork_id,active_artwork_id,
    selection_master_id,selection_start_ms,selection_end_ms)
    select aid,s.id,p_kind,t.updated_at,s.working_master_id,s.current_master_id,s.accepted_preview_id,
      s.current_preview_id,s.accepted_artwork_id,s.current_artwork_id,
      s.selection_master_id,s.selection_start_ms,s.selection_end_ms from public.tracks t where t.id=s.track_id;
  perform submission_media.append_event(s.id,'asset_reserved',aid,o.id,null,null,'artist');
  return submission_media.finish_operation(o.id,jsonb_build_object(
    'asset_id',aid,'revision',submission_media.bump(s.id),'expires_at',expires));
end;
$$;

create function submission_media.require_edit_media_candidate(p_submission uuid,p_asset uuid)
returns submission_media.submissions language plpgsql security definer set search_path='' as $$
declare s submission_media.submissions; c submission_media.edit_media_candidates;
begin
  s:=submission_media.edit_media_target(p_submission);
  select * into c from submission_media.edit_media_candidates
    where asset_id=p_asset and submission_id=s.id and abandoned_at is null and committed_at is null;
  if not found then raise exception 'Candidate unavailable' using errcode='42501'; end if;
  if row(c.working_master_id,c.active_master_id,c.saved_preview_id,c.active_preview_id,c.saved_artwork_id,c.active_artwork_id,c.selection_master_id,c.selection_start_ms,c.selection_end_ms)
    is distinct from row(s.working_master_id,s.current_master_id,s.accepted_preview_id,s.current_preview_id,s.accepted_artwork_id,s.current_artwork_id,s.selection_master_id,s.selection_start_ms,s.selection_end_ms)
    or not exists(select 1 from public.tracks t where t.id=s.track_id and t.updated_at=c.track_version) then
    raise exception 'STALE_REVISION' using errcode='40001';
  end if;
  return s;
end;
$$;
revoke all on function submission_media.require_edit_media_candidate(uuid,uuid) from public,anon,authenticated,service_role;

create function public.media_edit_candidate_upload(p_submission uuid,p_asset uuid,p_observe boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform submission_media.require_edit_media_candidate(p_submission,p_asset);
  if p_observe is true then return submission_media.observe_upload(p_asset); end if;
  if p_observe is false then return submission_media.upload_destination(p_asset); end if;
  raise exception 'Invalid upload operation' using errcode='22023';
end;
$$;

create function public.media_edit_candidate_preview(
  p_submission uuid,p_asset uuid,p_start bigint,p_end bigint,p_revision bigint,p_key uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare s submission_media.submissions; m submission_media.assets; o submission_media.operations;
  preview_id uuid; first_frame bigint; last_frame bigint;
begin
  s:=submission_media.require_edit_media_candidate(p_submission,p_asset);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('media-preview-quota:'||s.owner_id::text,0));
  o:=submission_media.begin_operation(s.id,'generate_preview',p_key,jsonb_build_object(
    'surface','edit_candidate','master',p_asset,'start',p_start,'end',p_end,'revision',p_revision));
  if o.state='complete' then return o.result; end if;
  if p_revision is distinct from s.revision then raise exception 'STALE_REVISION' using errcode='40001'; end if;
  perform submission_media.check_region(p_asset,p_start,p_end);
  select * into m from submission_media.assets where id=p_asset and submission_id=s.id
    and kind='source_master' and technical_state='ready';
  if not found or not exists(select 1 from submission_media.assets where submission_id=s.id
    and source_asset_id=m.id and kind='waveform' and technical_state='ready') then
    raise exception 'Waveform not ready' using errcode='55000';
  end if;
  first_frame:=floor(p_start::numeric*m.sample_rate/1000)::bigint;
  last_frame:=case when m.duration_us<15000000 then m.measured_frames else floor(p_end::numeric*m.sample_rate/1000)::bigint end;
  select a.id into preview_id from submission_media.assets a where a.source_asset_id=m.id and a.kind='buyer_preview'
    and a.start_sample=first_frame and a.end_sample=last_frame
    and a.generation_profile='preview-aac-lc-v1';
  if preview_id is null then
    if (select count(*) from submission_media.assets a join submission_media.submissions x on x.id=a.submission_id
      where x.owner_id=s.owner_id and a.kind='buyer_preview' and a.created_at>now()-interval '1 hour')>=20 then
      raise exception 'Preview limit reached' using errcode='54000';
    end if;
    preview_id:=gen_random_uuid();
    insert into submission_media.assets(id,submission_id,operation_id,kind,origin,bucket,object_path,reservation_expires_at,
      source_asset_id,region_start_ms,region_end_ms,start_sample,end_sample,generation_profile)
      values(preview_id,s.id,o.id,'buyer_preview','generated','submission-derived',
        s.owner_id::text||'/'||s.id::text||'/'||preview_id::text||'/preview.m4a',clock_timestamp()+interval '24 hours',
        m.id,p_start,p_end,first_frame,last_frame,'preview-aac-lc-v1');
    insert into submission_media.jobs(submission_id,asset_id,operation_id,job_type,profile_version)
      values(s.id,preview_id,o.id,'preview_generation','preview-aac-lc-v1');
    perform submission_media.append_event(s.id,'preview_requested',preview_id,o.id,null,null,'artist');
  end if;
  return submission_media.finish_operation(o.id,jsonb_build_object('asset_id',preview_id,'revision',submission_media.bump(s.id)));
end;
$$;
revoke all on function public.media_edit_candidate_preview(uuid,uuid,bigint,bigint,bigint,uuid) from public,anon,service_role;
grant execute on function public.media_edit_candidate_preview(uuid,uuid,bigint,bigint,bigint,uuid) to authenticated;

create function public.media_edit_candidate_abandon(p_submission uuid,p_asset uuid,p_revision bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s submission_media.submissions; c submission_media.edit_media_candidates;
begin
  perform submission_media.require_capability('reservations');
  perform pg_catalog.pg_advisory_xact_lock(731003,4);
  s:=submission_media.lock_owned(p_submission,null);
  select * into c from submission_media.edit_media_candidates where asset_id=p_asset and submission_id=s.id;
  if not found then raise exception 'Candidate unavailable' using errcode='42501'; end if;
  if c.committed_at is not null then raise exception 'Candidate already saved' using errcode='42501'; end if;
  if c.abandoned_at is not null then return jsonb_build_object('asset_id',p_asset,'status','abandoned'); end if;
  if p_revision is distinct from s.revision then raise exception 'STALE_REVISION' using errcode='40001'; end if;
  if exists(select 1 from submission_media.jobs j join submission_media.assets a on a.id=j.asset_id
    where j.submission_id=s.id and (a.id=p_asset or a.source_asset_id=p_asset) and (j.state='running' or exists(select 1 from submission_media.do_runs r where r.job_id=j.id and r.state='issued'))) then
    raise exception 'DRAFT_PROCESSING_ACTIVE' using errcode='55000';
  end if;
  update submission_media.edit_media_candidates set abandoned_at=clock_timestamp() where asset_id=p_asset;
  -- A previously issued upload URL can still write its unique private path.
  -- Keep the object/history intact and permanently deny observe and commit.
  perform submission_media.append_event(s.id,'upload_removed',p_asset,null,null,null,'artist');
  perform submission_media.bump(s.id);
  return jsonb_build_object('asset_id',p_asset,'status','abandoned');
end;
$$;

revoke all on function public.media_edit_candidate_reserve(uuid,text,text,bigint,bigint,uuid),
  public.media_edit_candidate_upload(uuid,uuid,boolean),public.media_edit_candidate_abandon(uuid,uuid,bigint)
  from public,anon,service_role;
grant execute on function public.media_edit_candidate_reserve(uuid,text,text,bigint,bigint,uuid),
  public.media_edit_candidate_upload(uuid,uuid,boolean),public.media_edit_candidate_abandon(uuid,uuid,bigint)
  to authenticated;

-- Candidate artwork must never be directly activated by the ordinary accept RPC.
do $patch$
declare body text; anchor text:='  o:=submission_media.begin_operation(s.id,case a.kind';
begin
  body:=pg_get_functiondef('public.media_accept_asset(uuid,uuid,bigint,uuid)'::regprocedure);
  if position(anchor in body)=0 then raise exception 'Unexpected media accept contract'; end if;
  execute replace(body,anchor,
    '  if exists(select 1 from submission_media.edit_media_candidates c where c.asset_id=a.id and c.committed_at is null) then raise exception ''Candidate requires Edit Track save'' using errcode=''42501''; end if;'||chr(10)||anchor);
end
$patch$;

-- Keep the existing fenced admission conditions and add an exact live
-- candidate as a second way to prove that the job still has an owner slot.
do $patch$
declare body text; anchor text:='exists(select 1 from submission_media.assets a join submission_media.upload_files f on f.asset_id=coalesce(a.source_asset_id,a.id) where a.id=x.asset_id and f.submission_id=s.id and f.retired_at is null)';
begin
  body:=pg_get_functiondef('submission_media.do_admit(uuid,uuid,text)'::regprocedure);
  -- December admission requires the signed master to occupy an ordinary slot.
  -- Candidate staging must never become an alternate December binding.
  if md5(body)='b205934f3d7c9e972b33648efc6f9568' then return; end if;
  if md5(body) is distinct from '74d87e3ff27068d63751be729f1daebb' or position(anchor in body)=0 then
    raise exception 'Unexpected fenced worker admission contract';
  end if;
  execute replace(body,anchor,'('||anchor||' or exists(
    select 1 from submission_media.assets a join submission_media.edit_media_candidates staged_candidate
      on staged_candidate.asset_id=coalesce(a.source_asset_id,a.id) and staged_candidate.submission_id=a.submission_id
    where a.id=x.asset_id and staged_candidate.submission_id=s.id
      and submission_media.edit_media_candidate_visible(s.owner_id,s.id,staged_candidate.asset_id)
  ))');
end
$patch$;

create function submission_media.edit_media_ready(p_submission uuid,p_asset uuid,p_kind text)
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from submission_media.assets a
    join storage.objects o on o.id=a.storage_object_id and o.version=a.storage_version
      and o.bucket_id=a.bucket and o.name=a.object_path and o.metadata->>'size'=a.storage_bytes::text
    join storage.buckets b on b.id=a.bucket and not b.public
    where a.id=p_asset and a.submission_id=p_submission and a.kind=p_kind and a.technical_state='ready'
      and octet_length(a.sha256)=32)
$$;
revoke all on function submission_media.edit_media_ready(uuid,uuid,text) from public,anon,authenticated,service_role;

create function public.media_edit_candidate_commit(
  p_submission uuid,p_master uuid,p_waveform uuid,p_preview uuid,p_artwork uuid,
  p_mode text,p_revision bigint,p_key uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare s submission_media.submissions; o submission_media.operations; preview submission_media.assets;
  result jsonb; current_revision bigint; replacement uuid;
begin
  perform submission_media.require_capability('reservations');
  s:=submission_media.lock_owned(p_submission,null);
  o:=submission_media.begin_operation(s.id,'submit_uploads',p_key,jsonb_build_object(
    'surface','edit_candidate','master',p_master,'waveform',p_waveform,'preview',p_preview,
    'artwork',p_artwork,'mode',p_mode,'revision',p_revision));
  if o.state='complete' then return o.result; end if;
  s:=submission_media.require_edit_media_candidate(p_submission,p_master);
  -- Hold the canonical track revision across validation and the downstream save.
  perform 1 from public.tracks t join submission_media.edit_media_candidates c on c.asset_id=p_master
    where t.id=s.track_id and t.artist_user_id=s.owner_id and t.updated_at=c.track_version for update of t;
  if not found or p_revision is distinct from s.revision then raise exception 'STALE_REVISION' using errcode='40001'; end if;
  if p_mode is null or p_mode not in ('draft','review') then raise exception 'Invalid save mode' using errcode='22023'; end if;
  if p_artwork is not null then perform submission_media.require_edit_media_candidate(p_submission,p_artwork); end if;
  select * into preview from submission_media.assets where id=p_preview and source_asset_id=p_master
    and generation_profile='preview-aac-lc-v1';
  if preview.id is null or not submission_media.edit_media_ready(s.id,p_preview,'buyer_preview')
    or not submission_media.edit_media_ready(s.id,p_master,'source_master')
    or not submission_media.edit_media_ready(s.id,p_waveform,'waveform')
    or not exists(select 1 from submission_media.assets where id=p_waveform and source_asset_id=p_master
      and generation_profile='waveform-minmax-v1')
    or (p_artwork is not null and not submission_media.edit_media_ready(s.id,p_artwork,'artwork')) then
    raise exception 'Exact ready package required' using errcode='22023';
  end if;
  if exists(select 1 from submission_media.jobs j join submission_media.assets a on a.id=j.asset_id
    where j.submission_id=s.id and (a.id in (p_master,p_artwork) or a.source_asset_id=p_master)
      and j.state in ('queued','retry_wait','running')) then
    raise exception 'DRAFT_PROCESSING_ACTIVE' using errcode='55000';
  end if;

  -- Materialize ordinary upload slots only at commit; their immutable identity
  -- starts here. Existing candidate objects and worker lineage are retained.
  foreach replacement in array array[p_master,p_artwork] loop
    if replacement is null then continue; end if;
    update submission_media.upload_files f set retired_at=clock_timestamp(),retired_reason='replaced'
      where f.submission_id=s.id and f.retired_at is null and f.role=case when replacement=p_master then 'master' else 'artwork' end;
    insert into submission_media.upload_files(asset_id,submission_id,role,label)
      values(replacement,s.id,case when replacement=p_master then 'master' else 'artwork' end,
        case when replacement=p_master then 'Master recording' else 'Cover artwork' end);
    update submission_media.edit_media_candidates set committed_at=clock_timestamp() where asset_id=replacement;
  end loop;
  update submission_media.submissions set working_master_id=p_master,accepted_preview_id=null,
    selection_master_id=p_master,selection_start_ms=preview.region_start_ms,selection_end_ms=preview.region_end_ms
    where id=s.id;
  perform submission_media.confirm_selected_preview(s.id);
  if not exists(select 1 from submission_media.submissions where id=s.id and accepted_preview_id=p_preview) then
    raise exception 'Exact preview required' using errcode='22023';
  end if;
  current_revision:=submission_media.bump(s.id);
  if p_artwork is not null then
    perform public.media_accept_asset(s.id,p_artwork,current_revision,gen_random_uuid());
    select revision into current_revision from submission_media.submissions where id=s.id;
  end if;
  result:=jsonb_build_object('track_id',s.track_id,'mode',p_mode,'revision',current_revision);
  if p_mode='review' then
    result:=result||public.media_upload_submit(s.id,current_revision,gen_random_uuid());
  end if;
  return submission_media.finish_operation(o.id,result);
end;
$$;
revoke all on function public.media_edit_candidate_commit(uuid,uuid,uuid,uuid,uuid,text,bigint,uuid) from public,anon,service_role;
grant execute on function public.media_edit_candidate_commit(uuid,uuid,uuid,uuid,uuid,text,bigint,uuid) to authenticated;

create function submission_media.edit_media_candidate_visible(p_actor uuid,p_submission uuid,p_asset uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(
    select 1 from submission_media.edit_media_candidates c
    join submission_media.submissions s on s.id=c.submission_id
    join public.tracks t on t.id=s.track_id and t.artist_user_id=s.owner_id
    join public.user_profiles u on u.id=s.owner_id and u.role='artist'
    where c.submission_id=p_submission and c.asset_id=p_asset and s.owner_id=p_actor
      and s.deleted_at is null and c.abandoned_at is null and c.committed_at is null
      and t.status in ('draft','approved') and t.updated_at=c.track_version
      and row(c.working_master_id,c.active_master_id,c.saved_preview_id,c.active_preview_id,c.saved_artwork_id,c.active_artwork_id,c.selection_master_id,c.selection_start_ms,c.selection_end_ms)
        is not distinct from row(s.working_master_id,s.current_master_id,s.accepted_preview_id,s.current_preview_id,s.accepted_artwork_id,s.current_artwork_id,s.selection_master_id,s.selection_start_ms,s.selection_end_ms)
      and not exists(select 1 from submission_media.master_reviews r where r.submission_id=s.id and r.state='pending')
  )
$$;
revoke all on function submission_media.edit_media_candidate_visible(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.media_edit_candidate_read(p_submission uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=submission_media.require_actor('artist'); result jsonb;
begin
  perform submission_media.require_capability('reads');
  select jsonb_build_object('submission_id',s.id,'revision',s.revision,'candidates',coalesce((
    select jsonb_agg(jsonb_build_object(
      'asset',submission_media.asset_dto(c.asset_id),
      'stale',not submission_media.edit_media_candidate_visible(actor,s.id,c.asset_id),
      'jobs',coalesce((select jsonb_agg(jsonb_build_object('id',j.id,'asset_id',j.asset_id,
        'state',j.state,'retryable',j.retryable,'attempt',j.attempt,'max_attempts',j.max_attempts)
        order by j.created_at,j.id) from submission_media.jobs j join submission_media.assets a on a.id=j.asset_id
        where j.submission_id=s.id and coalesce(a.source_asset_id,a.id)=c.asset_id),'[]'::jsonb),
      'waveform',(select submission_media.asset_dto(a.id) from submission_media.assets a
        where a.submission_id=s.id and a.source_asset_id=c.asset_id and a.kind='waveform'
          and a.generation_profile='waveform-minmax-v1'),
      'previews',coalesce((select jsonb_agg(submission_media.asset_dto(a.id) order by a.created_at,a.id)
        from submission_media.assets a where a.submission_id=s.id and a.source_asset_id=c.asset_id and a.kind='buyer_preview'),'[]'::jsonb)
    ) order by c.kind)
    from submission_media.edit_media_candidates c where c.submission_id=s.id and c.abandoned_at is null and c.committed_at is null
  ),'[]'::jsonb)) into result
  from submission_media.submissions s where s.id=p_submission and s.owner_id=actor and s.deleted_at is null;
  if result is null then raise exception 'Candidate unavailable' using errcode='42501'; end if;
  return result;
end;
$$;
revoke all on function public.media_edit_candidate_read(uuid) from public,anon,service_role;
grant execute on function public.media_edit_candidate_read(uuid) to authenticated;

-- Both authorization passes use the same exact candidate predicate. Existing
-- locator checks, signed master flow, hashes, object versions and role gates stay in place.
do $patch$
declare body text; anchor text;
begin
  body:=pg_get_functiondef('submission_media.master_playback_locator(uuid,uuid,uuid)'::regprocedure);
  anchor:='and s.working_master_id=a.id'||chr(10)||' join submission_media.upload_files f on f.submission_id=s.id and f.asset_id=a.id and f.role=''master'' and f.retired_at is null';
  if position(anchor in body)=0 then raise exception 'Unexpected master locator contract'; end if;
  body:=replace(body,anchor,'');
  anchor:='and (u.role=''admin'' or (u.role=''artist'' and s.owner_id=p_actor))';
  if position(anchor in body)=0 then raise exception 'Unexpected master actor contract'; end if;
  execute replace(body,anchor,anchor||' and (
    (s.working_master_id=a.id and exists(select 1 from submission_media.upload_files f
      where f.submission_id=s.id and f.asset_id=a.id and f.role=''master'' and f.retired_at is null))
    or (u.role=''artist'' and submission_media.edit_media_candidate_visible(p_actor,s.id,a.id))
  )');
  body:=pg_get_functiondef('public.media_upload_playback(uuid,uuid)'::regprocedure);
  anchor:='and source_asset_id=s.working_master_id;';
  if position(anchor in body)=0 then raise exception 'Unexpected derivative authorization contract'; end if;
  execute replace(body,anchor,'and (source_asset_id=s.working_master_id
    or submission_media.edit_media_candidate_visible(auth.uid(),s.id,source_asset_id));');
  body:=pg_get_functiondef('public.media_upload_playback_authorized(uuid,uuid,uuid)'::regprocedure);
  anchor:='and a.source_asset_id=s.working_master_id and a.kind';
  if position(anchor in body)=0 then raise exception 'Unexpected derivative locator contract'; end if;
  execute replace(body,anchor,'and (a.source_asset_id=s.working_master_id
    or submission_media.edit_media_candidate_visible(p_actor,s.id,a.source_asset_id)) and a.kind');
end
$patch$;

create function public.media_edit_candidate_retry(
  p_submission uuid,p_asset uuid,p_job uuid,p_revision bigint,p_key uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform submission_media.require_edit_media_candidate(p_submission,p_asset);
  if not exists(select 1 from submission_media.jobs j join submission_media.assets a on a.id=j.asset_id
    where j.id=p_job and j.submission_id=p_submission and coalesce(a.source_asset_id,a.id)=p_asset) then
    raise exception 'Candidate job unavailable' using errcode='42501';
  end if;
  return public.media_retry_job(p_submission,p_job,p_revision,p_key);
end;
$$;
revoke all on function public.media_edit_candidate_retry(uuid,uuid,uuid,bigint,uuid) from public,anon,service_role;
grant execute on function public.media_edit_candidate_retry(uuid,uuid,uuid,bigint,uuid) to authenticated;

do $patch$
declare body text; anchor text;
begin
  body:=pg_get_functiondef('submission_media.storage_insert_allowed(text,text)'::regprocedure);
  anchor:='and a.reservation_expires_at>now()';
  if position(anchor in body)=0 then raise exception 'Unexpected private Storage insert contract'; end if;
  execute replace(body,anchor,anchor||' and not exists(
    select 1 from submission_media.edit_media_candidates c where c.asset_id=a.id
      and (public.auth_session_is_active() is distinct from true
        or not submission_media.edit_media_candidate_visible(auth.uid(),s.id,a.id))
  )');

  body:=pg_get_functiondef('public.media_retry_job(uuid,uuid,bigint,uuid)'::regprocedure);
  anchor:=$text$  if not found then raise exception 'Job cannot retry'$text$;
  if position(anchor in body)=0 then raise exception 'Unexpected retry contract'; end if;
  execute replace(body,anchor,$text$  if found and exists(
    select 1 from submission_media.assets a
    join submission_media.edit_media_candidates c on c.asset_id=coalesce(a.source_asset_id,a.id)
    where a.id=j.asset_id and c.committed_at is null
      and not submission_media.edit_media_candidate_visible(auth.uid(),s.id,c.asset_id)
  ) then raise exception 'Candidate unavailable' using errcode='42501'; end if;$text$||chr(10)||anchor);
end
$patch$;


-- Ordinary workbench status keeps its established job list, while the
-- candidate reader reports candidate jobs by immutable source lineage.
do $patch$
declare body text; anchor text;
begin
  body:=pg_get_functiondef('submission_media.upload_state(uuid,boolean)'::regprocedure);
  anchor:=$text$from submission_media.jobs j join submission_media.assets a on a.id=j.asset_id where j.submission_id=s.id),'[]')$text$;
  if position(anchor in body)=0 then raise exception 'Unexpected ordinary job projection contract'; end if;
  execute replace(body,anchor,$text$from submission_media.jobs j join submission_media.assets a on a.id=j.asset_id where j.submission_id=s.id and not exists(
    select 1 from submission_media.edit_media_candidates c
    where c.asset_id=coalesce(a.source_asset_id,a.id) and c.committed_at is null
  )),'[]')$text$);

  body:=pg_get_functiondef('submission_media.claim_job()'::regprocedure);
  anchor:='select * into j from submission_media.jobs where attempt<max_attempts and';
  if position(anchor in body)=0 then raise exception 'Unexpected broker claim contract'; end if;
  execute replace(body,anchor,anchor||' not exists(
    select 1 from submission_media.assets queued_asset join submission_media.edit_media_candidates c
      on c.asset_id=coalesce(queued_asset.source_asset_id,queued_asset.id)
    join submission_media.submissions cs on cs.id=c.submission_id
    where queued_asset.id=jobs.asset_id and c.committed_at is null
      and not submission_media.edit_media_candidate_visible(cs.owner_id,cs.id,c.asset_id)
  ) and');
end
$patch$;

commit;
