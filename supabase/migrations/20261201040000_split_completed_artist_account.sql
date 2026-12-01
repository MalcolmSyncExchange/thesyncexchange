begin;

create function public.read_completed_artist_account_rights()
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
  if auth.role() is distinct from 'authenticated' or public.auth_session_is_active() is distinct from true then
    raise exception 'Active Artist session required' using errcode='42501';
  end if;
  select jsonb_build_object(
    'version', u.updated_at,
    'declarations', nullif(d.declarations, '{}'::jsonb),
    'defaultLicensingPreferences', a.default_licensing_preferences
  ) into result
  from public.user_profiles u
  join public.artist_profiles a on a.user_id=u.id
  left join public.artist_account_details d on d.user_id=u.id
  where u.id=auth.uid() and u.role='artist' and u.onboarding_completed_at is not null;
  if not found then
    raise exception 'Completed Artist account required' using errcode='42501';
  end if;
  return result;
end;
$$;

revoke all on function public.read_completed_artist_account_rights() from public,anon,service_role;
grant execute on function public.read_completed_artist_account_rights() to authenticated;

create function public.save_completed_artist_account(
  p_actor uuid, p_expected timestamptz, p_scope text, p_public jsonb, p_private jsonb,
  p_avatar text default null, p_remove_avatar boolean default false,
  p_notice_version text default null, p_accept boolean default false
) returns timestamptz language plpgsql security invoker set search_path='' as $$
declare
  prior public.user_profiles%rowtype;
  current_notice_version text;
  notice_document jsonb;
  preference text;
  saved_at timestamptz;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Trusted Artist workflow required' using errcode='42501';
  end if;
  select * into prior from public.user_profiles where id=p_actor for update;
  if not found or prior.role is distinct from 'artist' or prior.onboarding_completed_at is null then
    raise exception 'Completed canonical Artist required' using errcode='42501';
  end if;
  if p_expected is null or prior.updated_at is distinct from p_expected then
    raise exception 'Account changed. Reload before saving.' using errcode='PT409';
  end if;
  if jsonb_typeof(p_public) is distinct from 'object' or jsonb_typeof(p_private) is distinct from 'object'
      or p_remove_avatar is null or p_accept is null then
    raise exception 'Invalid account payload' using errcode='22023';
  end if;

  if p_scope='rights' then
    if p_public-'defaultLicensingPreferences'<>'{}'::jsonb or p_private-'declarations'<>'{}'::jsonb
        or jsonb_typeof(p_public->'defaultLicensingPreferences') is distinct from 'string'
        or p_avatar is not null or p_remove_avatar or p_notice_version is not null or p_accept then
      raise exception 'Invalid account rights payload' using errcode='22023';
    end if;
    preference := p_public->>'defaultLicensingPreferences';
    if length(preference)>3000 then
      raise exception 'Invalid licensing preferences' using errcode='22023';
    end if;
    perform security_private.validate_artist_account('declarations',p_private->'declarations');
    update public.artist_profiles set default_licensing_preferences=nullif(preference,'') where user_id=p_actor;
    if not found then raise exception 'Artist profile is unavailable' using errcode='22023'; end if;
    insert into public.artist_account_details(user_id,declarations) values(p_actor,p_private->'declarations')
      on conflict(user_id) do update set declarations=excluded.declarations,updated_at=clock_timestamp();
    update public.user_profiles set onboarding_payload=coalesce(onboarding_payload,'{}')||p_public,
      updated_at=clock_timestamp() where id=p_actor;
    insert into public.artist_account_events(user_id,actor_id,action,snapshot)
      values(p_actor,p_actor,'account_rights_edited',p_private||p_public);
  elsif p_scope='profile' then
    if p_private-'identity'<>'{}'::jsonb or (p_remove_avatar and p_avatar is not null) then
      raise exception 'Invalid profile payload' using errcode='22023';
    end if;
    perform security_private.validate_artist_onboarding_fields('basics',p_public-array['bio','location','website','instagram','spotify','youtube']);
    perform security_private.validate_artist_onboarding_fields('profile',p_public-array['fullName','artistName']);
    perform security_private.validate_artist_account('identity',p_private->'identity');
    if p_avatar is not null and (
      p_avatar !~ ('^'||p_actor::text||'/profile/[0-9]{13}-[0-9a-f-]+[.](jpg|jpeg|png|webp)$')
      or not exists(select 1 from storage.objects where bucket_id='avatars' and name=p_avatar)
    ) then
      raise exception 'Verified owned avatar required' using errcode='42501';
    end if;

    select n.version,n.document into current_notice_version,notice_document
    from security_private.artist_onboarding_notices n order by created_at desc,n.version desc limit 1;
    if p_accept then
      if p_notice_version is distinct from current_notice_version then
        raise exception 'Onboarding notice changed. Reload and review.' using errcode='PT409';
      end if;
      insert into public.artist_account_acceptances(user_id,notice_version,notice_snapshot)
        values(p_actor,current_notice_version,notice_document) on conflict do nothing;
    elsif not exists(
      select 1 from public.artist_account_acceptances n where n.user_id=p_actor and n.notice_version=current_notice_version
    ) then
      raise exception 'Read and acknowledge the onboarding notice' using errcode='22023';
    end if;

    update public.artist_profiles set artist_name=p_public->>'artistName',bio=p_public->>'bio',
      location=p_public->>'location',website=nullif(p_public->>'website',''),
      instagram_url=nullif(p_public->>'instagram',''),spotify_url=nullif(p_public->>'spotify',''),
      youtube_url=nullif(p_public->>'youtube',''),
      social_links=(coalesce(social_links,'{}')-array['instagram','spotify','youtube']) ||
        jsonb_strip_nulls(jsonb_build_object('instagram',nullif(p_public->>'instagram',''),
          'spotify',nullif(p_public->>'spotify',''),'youtube',nullif(p_public->>'youtube','')))
      where user_id=p_actor;
    if not found then raise exception 'Artist profile is unavailable' using errcode='22023'; end if;
    update public.user_profiles set full_name=p_public->>'fullName',
      onboarding_payload=coalesce(onboarding_payload,'{}')||p_public,
      avatar_path=case when p_remove_avatar then null else coalesce(p_avatar,avatar_path) end,
      avatar_url=case when p_remove_avatar or p_avatar is not null then null else avatar_url end,
      updated_at=clock_timestamp() where id=p_actor;
    insert into public.artist_account_details(user_id,identity) values(p_actor,p_private->'identity')
      on conflict(user_id) do update set identity=excluded.identity,updated_at=clock_timestamp();
    insert into public.artist_account_events(user_id,actor_id,action,snapshot)
      select p_actor,p_actor,'account_profile_edited',jsonb_build_object(
        'identity',d.identity,'declarations',d.declarations,'noticeVersion',p_notice_version,
        'priorAvatarPath',prior.avatar_path,'avatarPath',u.avatar_path)
      from public.artist_account_details d join public.user_profiles u on u.id=d.user_id where d.user_id=p_actor;
  else
    raise exception 'Unsupported account scope' using errcode='22023';
  end if;

  select updated_at into saved_at from public.user_profiles where id=p_actor;
  return saved_at;
end;
$$;

revoke all on function public.save_completed_artist_account(uuid,timestamptz,text,jsonb,jsonb,text,boolean,text,boolean) from public,anon,authenticated;
grant execute on function public.save_completed_artist_account(uuid,timestamptz,text,jsonb,jsonb,text,boolean,text,boolean) to service_role;

-- Keep the existing authenticated column grant. Older direct writes must also
-- invalidate a Rights Holders form loaded before the preference changed.
create function security_private.version_direct_artist_preferences()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if auth.role()='authenticated' then
    update public.user_profiles set updated_at=clock_timestamp()
      where id=new.user_id and role='artist' and onboarding_completed_at is not null;
    if found then
      insert into public.artist_account_events(user_id,actor_id,action,snapshot)
        values(new.user_id,auth.uid(),'account_licensing_preferences_edited',
          jsonb_build_object('defaultLicensingPreferences',new.default_licensing_preferences));
    end if;
  end if;
  return new;
end;
$$;
revoke all on function security_private.version_direct_artist_preferences() from public,anon,authenticated;
create trigger version_direct_artist_preferences
after update of default_licensing_preferences on public.artist_profiles
for each row when (old.default_licensing_preferences is distinct from new.default_licensing_preferences)
execute function security_private.version_direct_artist_preferences();

commit;
