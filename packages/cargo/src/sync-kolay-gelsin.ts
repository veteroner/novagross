import { kolayGelsin, kolayGelsinEventDate } from './kolay-gelsin'

const shipmentStatuses: Record<string, string> = {
  in_transit: 'in_transit',
  out_for_delivery: 'out_for_delivery',
  delivered: 'delivered',
  cancelled: 'failed',
  returned: 'returned',
}

async function trackKolayGelsin(trackingNumber: string, referenceNo: string) {
  const tracking = await kolayGelsin.trackShipment(trackingNumber, referenceNo)
  if (!tracking.success) throw new Error(tracking.statusDescription)
  const status = shipmentStatuses[tracking.status]
  const actualTrackingNumber = tracking.trackingNumber
  if (!status) return { status: null, description: tracking.statusDescription, trackingNumber: actualTrackingNumber }

  const eventDates = tracking.history
    .flatMap(event => {
      const date = kolayGelsinEventDate(event.date)
      return date ? [{ status: event.status, date }] : []
    })
    .sort((left, right) => left.date.localeCompare(right.date))
  const statusDate = eventDates.filter(event => event.status === tracking.status).at(-1)?.date
    || kolayGelsinEventDate(tracking.updatedAt ?? '')
  const shippedAt = eventDates.find(event => ['in_transit', 'out_for_delivery'].includes(event.status))?.date
  return { status, description: tracking.statusDescription, statusDate, shippedAt: shippedAt ?? null, trackingNumber: actualTrackingNumber }
}

export async function syncKolayGelsinShipment(
  service: any,
  shipment: { id: string; order_id: string; tracking_number: string },
) {
  const tracked = await trackKolayGelsin(shipment.tracking_number, `NG-${shipment.order_id}`)
  if (!tracked.status) return { changed: false, description: tracked.description }
  const { data, error } = await service.rpc('sync_kolay_gelsin_shipment', {
    p_shipment_id: shipment.id,
    p_tracking_number: shipment.tracking_number,
    p_status: tracked.status,
    p_event_at: tracked.statusDate,
    p_shipped_at: tracked.shippedAt,
    p_description: tracked.description,
  })
  if (error) throw new Error(error.message)
  return { changed: data === true, description: tracked.description }
}

/** Müşteri → mağaza iade kargosunun durumunu return_requests'e yazar. */
export async function syncKolayGelsinReturnShipment(
  service: any,
  request: { id: string; return_tracking_number: string },
) {
  const tracked = await trackKolayGelsin(request.return_tracking_number, `IADE-${request.id}`)
  if (!tracked.status) {
    // Henüz kargoya verilmedi vb. — durum metnini yine de göster.
    await service.from('return_requests')
      .update({ return_shipment_status_text: tracked.description.slice(0, 200) })
      .eq('id', request.id)
      .is('return_shipment_status', null)
    await keepReturnTrackingNumber(service, request, tracked.trackingNumber)
    return { changed: false, status: null, description: tracked.description }
  }
  const { data, error } = await service.rpc('sync_kolay_gelsin_return_shipment', {
    p_request_id: request.id,
    p_tracking_number: request.return_tracking_number,
    p_status: tracked.status,
    p_event_at: tracked.statusDate,
    p_shipped_at: tracked.shippedAt,
    p_description: tracked.description,
  })
  if (error) throw new Error(error.message)
  await keepReturnTrackingNumber(service, request, tracked.trackingNumber)
  return { changed: data === true, status: tracked.status, description: tracked.description }
}

async function keepReturnTrackingNumber(
  service: any,
  request: { id: string; return_tracking_number: string },
  actual: string,
) {
  if (actual === request.return_tracking_number) return
  await service.from('return_requests')
    .update({ return_tracking_number: actual })
    .eq('id', request.id)
    .eq('return_tracking_number', request.return_tracking_number)
}
