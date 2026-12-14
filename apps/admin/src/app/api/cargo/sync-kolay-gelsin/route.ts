import { NextRequest, NextResponse } from 'next/server'
import {
  isKolayGelsinEnabledForStore,
  syncKolayGelsinReturnShipment,
  syncKolayGelsinShipment,
} from '@novagross/cargo'
import { createServiceRoleClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(request: NextRequest) {
  const secret = process.env.MNG_CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const storeId = process.env.KOLAY_GELSIN_STORE_ID
  if (!isKolayGelsinEnabledForStore(storeId)) {
    return NextResponse.json({ error: 'Kolay Gelsin yapılandırması eksik' }, { status: 503 })
  }

  const service = createServiceRoleClient() as any
  const [outgoing, returns] = await Promise.all([
    service.from('order_shipments')
      .select('id, order_id, tracking_number, orders!inner(order_items!inner(store_id))')
      .eq('orders.order_items.store_id', storeId)
      .eq('provider_code', 'kolaygelsin')
      .not('tracking_number', 'is', null)
      .not('status', 'in', '(delivered,failed,returned)')
      .order('kolay_gelsin_checked_at', { ascending: true, nullsFirst: true })
      .order('id')
      .limit(12),
    // Müşteri → mağaza iade kargoları: mağazaya ulaşana kadar izlenir.
    service.from('return_requests')
      .select('id, return_tracking_number')
      .eq('store_id', storeId)
      .eq('return_carrier_code', 'kolaygelsin')
      .eq('status', 'approved')
      .not('return_tracking_number', 'is', null)
      .is('return_delivered_at', null)
      .order('kolay_gelsin_checked_at', { ascending: true, nullsFirst: true })
      .order('id')
      .limit(12),
  ])
  const queryError = outgoing.error ?? returns.error
  if (queryError) return NextResponse.json({ error: queryError.message }, { status: 500 })

  const checkedAt = new Date().toISOString()
  const results = await Promise.allSettled(outgoing.data.map(async (shipment: {
    id: string; order_id: string; tracking_number: string;
  }) => {
    const { error: updateError } = await service.from('order_shipments')
      .update({ kolay_gelsin_checked_at: checkedAt })
      .eq('id', shipment.id)
    if (updateError) throw new Error(updateError.message)
    return syncKolayGelsinShipment(service, shipment)
  }))
  const returnResults = await Promise.allSettled(returns.data.map(async (req: {
    id: string; return_tracking_number: string;
  }) => {
    const { error: updateError } = await service.from('return_requests')
      .update({ kolay_gelsin_checked_at: checkedAt })
      .eq('id', req.id)
    if (updateError) throw new Error(updateError.message)
    return syncKolayGelsinReturnShipment(service, req)
  }))
  const failures = [...results, ...returnResults].filter(result => result.status === 'rejected')
  for (const failure of failures) console.warn('[Kolay Gelsin durum eşitleme]', failure.reason.message)
  return NextResponse.json({
    checked: results.length,
    updated: results.filter(result => result.status === 'fulfilled' && result.value.changed).length,
    returns_checked: returnResults.length,
    returns_updated: returnResults.filter(result => result.status === 'fulfilled' && result.value.changed).length,
    failed: failures.length,
  }, { status: failures.length ? 502 : 200 })
}
