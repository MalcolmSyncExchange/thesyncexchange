begin;

-- Refuse an unknown or active December installation before any release DDL.
do $preflight$
declare
  admission text;
  has_window boolean;
  has_claim boolean;
begin
  perform pg_advisory_xact_lock(731003,4);
  admission := md5(pg_get_functiondef(to_regprocedure('submission_media.do_admit(uuid,uuid,text)')));
  has_window := to_regclass('submission_media.december_window') is not null;
  has_claim := to_regclass('submission_media.december_claim') is not null;
  if admission = '74d87e3ff27068d63751be729f1daebb' and not has_window and not has_claim
    and to_regprocedure('submission_media.december_assert_live(uuid,uuid)') is null then
    return;
  end if;
  if admission is distinct from 'b205934f3d7c9e972b33648efc6f9568'
    or not has_window or not has_claim
    or exists (select 1 from (values
      ('submission_media.december_assert_live(uuid,uuid)', 'f65161b80ed2f4173918ecb5b9f595a0'),
      ('submission_media.do_run(uuid,uuid,boolean)', '1e208c17363ac6d395d77d64c442c2ea'),
      ('submission_media.do_scope_status(uuid,uuid)', 'e3cf8ef4d25986f7aeb1fcaa7b1509f3'),
      ('submission_media.do_settle(uuid,uuid)', '9a7f1703fd6f0cad0cdab58edcb3680b')
    ) as expected(signature, fingerprint)
    where md5(pg_get_functiondef(to_regprocedure(signature))) is distinct from fingerprint) then
    raise exception 'Unexpected worker admission baseline';
  end if;
  if not has_function_privilege('media_broker_do_login','submission_media.do_admit(uuid,uuid,text)','execute')
    or exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) as api(role_name)
      where has_function_privilege(role_name,'submission_media.do_admit(uuid,uuid,text)','execute')
        or has_function_privilege(role_name,'submission_media.december_assert_live(uuid,uuid)','execute')) then
    raise exception 'Unexpected December worker admission privileges';
  end if;
  perform 1 from submission_media.do_control where singleton and enabled is false for update;
  if not found
    or exists (select 1 from submission_media.do_runs where state = 'issued')
    or exists (select 1 from submission_media.december_window where closed_at is null and expires_at > clock_timestamp()) then
    raise exception 'December worker admission must be suspended';
  end if;
end
$preflight$;

-- One statement snapshot for the saved working package and the separately
-- activated package. No asset locator, capability token, or write authority.
create function public.media_edit_track_snapshot(p_track uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  actor uuid := submission_media.require_actor('artist');
  snapshot jsonb;
begin
  perform submission_media.require_capability('reads');
  select case when s.id is null then jsonb_build_object('status','unlinked')
    when s.owner_id is distinct from actor or s.deleted_at is not null then null
    else jsonb_build_object(
      'status','linked',
      'submission_id',s.id,
      'revision',s.revision,
      'track_status',t.status,
      'review_pending',exists(
        select 1 from submission_media.master_reviews r where r.submission_id=s.id and r.state='pending'
      ),
      'managed',jsonb_build_object('master',s.managed_master,'preview',s.managed_preview,'artwork',s.managed_artwork),
      'saved',jsonb_build_object(
        'master',submission_media.asset_dto(s.working_master_id),
        'waveform',submission_media.asset_dto(saved_wave.id),
        'preview',submission_media.asset_dto(saved_preview.id),
        'artwork',submission_media.asset_dto(s.accepted_artwork_id),
        'selection',case when s.selection_master_id=s.working_master_id then
          jsonb_build_object('start_ms',s.selection_start_ms,'end_ms',s.selection_end_ms) end
      ),
      'active',jsonb_build_object(
        'master',submission_media.asset_dto(s.current_master_id),
        'waveform',submission_media.asset_dto(active_wave.id),
        'preview',submission_media.asset_dto(active_preview.id),
        'artwork',submission_media.asset_dto(s.current_artwork_id)
      )
    ) end into snapshot
  from public.tracks t
  left join submission_media.submissions s on s.track_id=t.id
  left join submission_media.assets saved_wave on saved_wave.submission_id=s.id
    and saved_wave.source_asset_id=s.working_master_id and saved_wave.kind='waveform'
    and saved_wave.generation_profile='waveform-minmax-v1'
  left join submission_media.assets active_wave on active_wave.submission_id=s.id
    and active_wave.source_asset_id=s.current_master_id and active_wave.kind='waveform'
    and active_wave.generation_profile='waveform-minmax-v1'
  left join submission_media.assets saved_preview on saved_preview.submission_id=s.id
    and saved_preview.id=s.accepted_preview_id and saved_preview.source_asset_id=s.working_master_id
    and saved_preview.kind='buyer_preview'
  left join submission_media.assets active_preview on active_preview.submission_id=s.id
    and active_preview.id=s.current_preview_id and active_preview.source_asset_id=s.current_master_id
    and active_preview.kind='buyer_preview'
  where t.id=p_track and t.artist_user_id=actor;

  if snapshot is null then
    raise exception 'Track media unavailable' using errcode='42501';
  end if;
  return snapshot;
end;
$$;

revoke all on function public.media_edit_track_snapshot(uuid) from public,anon,service_role;
grant execute on function public.media_edit_track_snapshot(uuid) to authenticated;

commit;
