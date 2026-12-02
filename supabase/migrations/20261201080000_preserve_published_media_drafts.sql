begin;

alter table submission_media.edit_media_candidates add column published_owner_draft jsonb;

create function submission_media.edit_media_is_published(p_track uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from catalog_private.cases where track_id=p_track and state='published')
$$;
revoke all on function submission_media.edit_media_is_published(uuid) from public,anon,authenticated,service_role;

-- A canceled, empty reservation can release the concurrent slot. Its
-- reservation history still contributes to the rolling daily quota.
create function submission_media.edit_media_canceled_empty(p_asset uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(
    select 1 from submission_media.edit_media_candidates c join submission_media.assets a on a.id=c.asset_id
    where c.asset_id=p_asset and c.abandoned_at is not null and c.committed_at is null
      and a.technical_state='reserved' and a.storage_object_id is null
      and not exists(select 1 from storage.objects o where o.bucket_id=a.bucket and o.name=a.object_path)
  )
$$;
revoke all on function submission_media.edit_media_canceled_empty(uuid) from public,anon,authenticated,service_role;

do $patch$
declare body text; anchor text; target regprocedure;
begin
  foreach target in array array[
    'public.media_upload_reserve(uuid,text,text,text,bigint,bigint,uuid,uuid)'::regprocedure,
    'public.media_edit_candidate_reserve(uuid,text,text,bigint,bigint,uuid)'::regprocedure
  ] loop
    body:=pg_get_functiondef(target);
    anchor:='and not exists(select 1 from submission_media.upload_files f where f.asset_id=a.id and f.retired_at is not null)';
    if position(anchor in body)=0 then raise exception 'Unexpected concurrent transfer quota contract'; end if;
    execute replace(body,anchor,anchor||' and not submission_media.edit_media_canceled_empty(a.id)');
  end loop;

  body:=pg_get_functiondef('public.media_edit_candidate_commit(uuid,uuid,uuid,uuid,uuid,text,bigint,uuid)'::regprocedure);
  anchor:='  -- Materialize ordinary upload slots only at commit;';
  if position(anchor in body)=0 then raise exception 'Unexpected replacement commit contract'; end if;
  execute replace(body,anchor,$code$  -- Publication approval binds the existing working and current master.
  -- Hold the catalog case while saving a private exact package instead.
  perform 1 from catalog_private.cases where track_id=s.track_id for share;
  if submission_media.edit_media_is_published(s.track_id) then
    if p_mode='review' then
      raise exception 'PUBLISHED_REPLACEMENT_REVIEW_UNAVAILABLE' using errcode='55000';
    end if;
    result:=jsonb_build_object('master',p_master,'waveform',p_waveform,'preview',p_preview,'artwork',p_artwork,
      'start_ms',preview.region_start_ms,'end_ms',preview.region_end_ms);
    update submission_media.edit_media_candidates set published_owner_draft=result where asset_id=p_master;
    return submission_media.finish_operation(o.id,jsonb_build_object(
      'track_id',s.track_id,'mode','draft','disposition','published_owner_draft',
      'package',result,'revision',submission_media.bump(s.id)));
  end if;

$code$||anchor);

  body:=pg_get_functiondef('public.media_edit_saved_read(uuid)'::regprocedure);
  anchor:=$code$  return result||jsonb_build_object('clip',clip);$code$;
  if position(anchor in body)=0 then raise exception 'Unexpected candidate read contract'; end if;
  execute replace(body,anchor,$code$  return result||jsonb_build_object(
    'clip',clip,
    'published_replacement_review',case when exists(
      select 1 from submission_media.submissions s where s.id=p_submission
        and submission_media.edit_media_is_published(s.track_id)
    ) then 'unavailable' else 'supported' end,
    'published_owner_draft',(
      select c.published_owner_draft||jsonb_build_object('stale',
        not submission_media.edit_media_candidate_visible(actor,c.submission_id,c.asset_id)
        or (c.published_owner_draft->>'artwork' is not null and not submission_media.edit_media_candidate_visible(
          actor,c.submission_id,(c.published_owner_draft->>'artwork')::uuid)))
      from submission_media.edit_media_candidates c where c.submission_id=p_submission and c.kind='source_master'
        and c.abandoned_at is null and c.committed_at is null and c.published_owner_draft is not null
    )
  );$code$);
end
$patch$;

commit;
