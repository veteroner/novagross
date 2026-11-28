import { NextRequest, NextResponse } from 'next/server'
import { isKolayGelsinEnabledForStore, syncKolayGelsinShipment } from '@novagross/cargo'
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
  const { data, error } = await service.from('order_shipments')
    .select('id, order_id, tracking_number, orders!inner(order_items!inner(store_id))')
    .eq('orders.order_items.store_id', storeId)
    .eq('provider_code', 'kolaygelsin')
    .not('tracking_number', 'is', null)
    .not('status', 'in', '(delivered,failed,returned)')
    .order('kolay_gelsin_checked_at', { ascending: true, nullsFirst: true })
    .order('id')
    .limit(12)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const checkedAt = new Date().toISOString()
  const results = await Promise.allSettled(data.map(async (shipment: {
    id: string; order_id: string; tracking_number: string;
  }) => {
    const { error: updateError } = await service.from('order_shipments')
      .update({ kolay_gelsin_checked_at: checkedAt })
      .eq('id', shipment.id)
    if (updateError) throw new Error(updateError.message)
    return syncKolayGelsinShipment(service, shipment)
  }))
  const failures = results.filter(result => result.status === 'rejected')
  for (const failure of failures) console.warn('[Kolay Gelsin durum eşitleme]', failure.reason.message)
  return NextResponse.json({
    checked: results.length,
    updated: results.filter(result => result.status === 'fulfilled' && result.value.changed).length,
    failed: failures.length,
  }, { status: failures.length ? 502 : 200 })
}
