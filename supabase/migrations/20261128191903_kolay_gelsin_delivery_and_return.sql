alter table public.return_requests
  add column if not exists kolay_gelsin_dispatch_started_at timestamptz;

alter table public.order_shipments
  add column if not exists kolay_gelsin_checked_at timestamptz;

create or replace function public.sync_kolay_gelsin_shipment(
  p_shipment_id uuid,
  p_tracking_number text,
  p_status text,
  p_event_at timestamptz,
  p_shipped_at timestamptz,
  p_description text
) returns boolean
language plpgsql
set search_path = ''
as $$
declare
  shipment public.order_shipments%rowtype;
  event_at timestamptz := coalesce(p_event_at, now());
  changed boolean;
begin
  select * into shipment from public.order_shipments
    where id = p_shipment_id and provider_code = 'kolaygelsin'
      and tracking_number = p_tracking_number
    for update;
  if not found or p_status not in ('in_transit', 'out_for_delivery', 'delivered', 'failed', 'returned') then
    return false;
  end if;
  if shipment.status in ('delivered', 'failed', 'returned') and shipment.status <> p_status then
    return false;
  end if;
  if shipment.status = 'out_for_delivery' and p_status = 'in_transit' then
    return false;
  end if;

  changed := shipment.status is distinct from p_status;
  if changed then
    update public.order_shipments
    set status = p_status, updated_at = now(),
      shipped_at = case when p_status in ('in_transit', 'out_for_delivery', 'delivered')
        then coalesce(shipped_at, p_shipped_at, event_at) else shipped_at end,
      delivered_at = case when p_status = 'delivered'
        then coalesce(delivered_at, event_at) else delivered_at end
    where id = p_shipment_id;

    insert into public.shipping_status_history (shipment_id, status, description, timestamp)
    values (p_shipment_id, p_status, left(p_description, 200), event_at);
  end if;

  if p_status = 'delivered' then
    update public.orders
    set status = 'delivered', delivered_at = coalesce(delivered_at, shipment.delivered_at, event_at),
      updated_at = now()
    where id = shipment.order_id and status in ('processing', 'shipped');
  elsif p_status in ('in_transit', 'out_for_delivery') then
    update public.orders set status = 'shipped', updated_at = now()
    where id = shipment.order_id and status = 'processing';
  end if;

  return changed;
end;
$$;

revoke all on function public.sync_kolay_gelsin_shipment(uuid, text, text, timestamptz, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.sync_kolay_gelsin_shipment(uuid, text, text, timestamptz, timestamptz, text)
  to service_role;
