-- Read source evidence for one operator-selected sandbox payout. This function
-- cannot post a sale, reserve an allocation, or initiate a transfer or payout.
begin;

create function public.read_sandbox_artist_payout_source(
  p_artist uuid, p_order uuid, p_party text
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare source jsonb;
begin
  perform commerce_private.require_service_role();
  if p_artist is null or p_order is null or coalesce(p_party, '') !~ '^[A-Za-z0-9_-]{2,100}$' then
    raise exception 'A scoped sandbox payout source is required' using errcode = '22023';
  end if;

  select jsonb_build_object(
    'orderId', b.order_id,
    'platformId', b.provider_account,
    'chargeId', f.proof #>> '{charge,id}',
    'chargeBalanceId', leg.balance_id,
    'paymentIntentId', receipt.payment_intent_id,
    'currency', b.currency,
    'grossMinor', b.gross::text,
    'amountMinor', (-l.signed_minor)::text
  ) into source
  from finance_private.books b
  join public.orders o on o.id = b.order_id and not o.checkout_hold
  join public.user_profiles artist on artist.id = p_artist and artist.role = 'artist'
  join commerce_private.order_states s on s.contract_id = b.contract_id
  join commerce_private.payment_events receipt on receipt.id = s.payment_received_event_id
  join finance_private.journals j on j.order_id = b.order_id and j.economic_key = 'purchase' and j.kind = 'purchase'
  join finance_private.lines l on l.journal_id = j.id and l.account = 'payable:' || p_party
  cross join lateral (
    select r.result
    from finance_private.provider_reconciliations r
    where r.order_id = b.order_id
    order by r.created_at desc, r.id desc
    limit 1
  ) latest
  join finance_private.provider_events event on event.account = b.provider_account and event.event_id = receipt.provider_event_id
  join finance_private.provider_jobs job on job.event_id = event.id and job.order_id = b.order_id
  cross join lateral (
    select r.fetch_id, r.result
    from finance_private.provider_reconciliations r
    where r.order_id = b.order_id and r.job_id = job.id
    order by r.created_at desc, r.id desc
    limit 1
  ) original
  join finance_private.provider_fetches f on f.id = original.fetch_id and f.order_id = b.order_id and f.event_id = event.id
  join finance_private.provider_balances leg on leg.order_id = b.order_id and leg.account = b.provider_account
    and leg.economic ->> 'source' = f.proof #>> '{charge,id}'
    and leg.economic ->> 'kind' = 'charge' and leg.economic ->> 'currency' = b.currency
    and leg.economic ->> 'amount' = b.gross::text
    and exists (select 1 from jsonb_array_elements(f.proof -> 'balances') as item(evidence) where item.evidence = leg.economic)
  where b.order_id = p_order and b.payment_mode = 'test' and b.currency = 'USD'
    and (b.snapshot #>> '{licenseContract,approval,mode}' = 'synthetic'
      or b.snapshot #>> '{terms,approvalReference}' like 'SYNTHETIC%')
    and (finance_private.current_binding(b.order_id, p_party)).artist_id = artist.id
    and s.state = 'FULFILLED' and s.refunded_minor = 0
    and receipt.contract_id = b.contract_id and receipt.provider_account = b.provider_account
    and receipt.payment_mode = 'test' and receipt.livemode = false and receipt.payment_state = 'PAID'
    and receipt.event_type = 'checkout.session.completed' and receipt.verification_method = 'stripe_signature'
    and receipt.amount_minor = b.gross and receipt.currency = b.currency and receipt.refunded_minor = 0
    and j.evidence ->> 'paymentEvent' = receipt.id::text
    and j.evidence ->> 'providerEvent' = receipt.provider_event_id
    and j.evidence ->> 'evidenceHash' = receipt.evidence_sha256
    and j.evidence ->> 'paymentIntentId' = receipt.payment_intent_id
    and j.evidence ->> 'checkoutSessionId' = receipt.checkout_session_id
    and latest.result -> 'matched' = 'true'::jsonb and original.result -> 'matched' = 'true'::jsonb and job.state = 'posted'
    and event.verification_method = 'stripe_signature_v1' and event.event_type = receipt.event_type
    and event.event_id = receipt.provider_event_id and event.raw_hash = receipt.evidence_sha256
    and f.proof ->> 'account' = b.provider_account
    and f.proof #>> '{charge,id}' ~ '^ch_[A-Za-z0-9]+$'
    and f.proof #>> '{charge,paymentIntent}' = receipt.payment_intent_id
    and f.proof #>> '{charge,currency}' = b.currency
    and f.proof #>> '{charge,amount}' = b.gross::text
    and f.proof #> '{charge,paid}' = 'true'::jsonb and f.proof #>> '{charge,refunded}' = '0'
    and f.proof -> 'disputes' = '[]'::jsonb
    and l.signed_minor < 0 and finance_private.balance(b.order_id, l.account) = l.signed_minor
    and finance_private.balance(b.order_id, 'reserved:' || p_party) = 0
    and not exists (select 1 from finance_private.simulation_facts sim where sim.order_id = b.order_id)
    and not exists (select 1 from finance_private.payout_requests p where p.order_id = b.order_id and p.party_id = p_party)
    and not exists (select 1 from finance_private.provider_conflicts c where c.event_id = event.id);

  if source is not null then
    perform finance_private.assert_no_adverse_provider_evidence(p_order);
  end if;
  return source;
end;
$$;

revoke all on function public.read_sandbox_artist_payout_source(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.read_sandbox_artist_payout_source(uuid, uuid, text) to service_role;

commit;
