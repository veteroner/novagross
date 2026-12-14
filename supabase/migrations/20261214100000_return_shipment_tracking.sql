-- İade kargosunun (müşteri → mağaza) durumunu izlemek için kolonlar ve
-- Kolay Gelsin eşitleme fonksiyonu. Teslimde satıcı "teslim aldım, para iadesi yap"
-- adımına geçebilir.

alter table public.return_requests
  add column if not exists return_shipment_status text,
  add column if not exists return_shipment_status_text text,
  add column if not exists return_shipped_at timestamptz,
  add column if not exists return_delivered_at timestamptz,
  add column if not exists kolay_gelsin_checked_at timestamptz;

create or replace function public.sync_kolay_gelsin_return_shipment(
  p_request_id uuid,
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
  req public.return_requests%rowtype;
  event_at timestamptz := coalesce(p_event_at, now());
  changed boolean;
  v_order_number text;
begin
  select * into req from public.return_requests
    where id = p_request_id and return_carrier_code = 'kolaygelsin'
      and return_tracking_number = p_tracking_number
    for update;
  if not found or p_status not in ('in_transit', 'out_for_delivery', 'delivered', 'failed', 'returned') then
    return false;
  end if;
  if req.return_shipment_status in ('delivered', 'failed', 'returned') and req.return_shipment_status <> p_status then
    return false;
  end if;
  if req.return_shipment_status = 'out_for_delivery' and p_status = 'in_transit' then
    return false;
  end if;

  changed := req.return_shipment_status is distinct from p_status;
  update public.return_requests
  set return_shipment_status = p_status,
    return_shipment_status_text = left(p_description, 200),
    return_shipped_at = case when p_status in ('in_transit', 'out_for_delivery', 'delivered')
      then coalesce(return_shipped_at, p_shipped_at, event_at) else return_shipped_at end,
    return_delivered_at = case when p_status = 'delivered'
      then coalesce(return_delivered_at, event_at) else return_delivered_at end,
    updated_at = now()
  where id = p_request_id;

  if changed and p_status = 'delivered' then
    select order_number into v_order_number from public.orders where id = req.order_id;
    begin
      perform public.notify_store(req.store_id, 'manager', 'return_delivered', 'returns',
        'İade ürünü mağazanıza ulaştı 📦',
        '#' || coalesce(v_order_number, '') || ' iadesini kontrol edip para iadesini onaylayın.',
        jsonb_build_object('order_id', req.order_id, 'order_number', v_order_number, 'return_id', req.id),
        '/talepler?tab=iadeler&status=approved');
      perform public.notify(req.user_id, 'store', 'return_delivered', 'order',
        'İade ürününüz satıcıya ulaştı',
        '#' || coalesce(v_order_number, '') || ' satıcı kontrolünden sonra para iadeniz yapılacak.',
        jsonb_build_object('order_id', req.order_id, 'order_number', v_order_number, 'return_id', req.id),
        '/hesabim/iadelerim');
    exception when others then
      raise warning 'sync_kolay_gelsin_return_shipment notify: %', sqlerrm;
    end;
  end if;

  return changed;
end;
$$;

revoke all on function public.sync_kolay_gelsin_return_shipment(uuid, text, text, timestamptz, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.sync_kolay_gelsin_return_shipment(uuid, text, text, timestamptz, timestamptz, text)
  to service_role;
