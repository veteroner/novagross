import { kolayGelsin, kolayGelsinEventDate } from './kolay-gelsin'

const shipmentStatuses: Record<string, string> = {
  in_transit: 'in_transit',
  out_for_delivery: 'out_for_delivery',
  delivered: 'delivered',
  cancelled: 'failed',
  returned: 'returned',
}

export async function syncKolayGelsinShipment(
  service: any,
  shipment: { id: string; order_id: string; tracking_number: string },
) {
  const tracking = await kolayGelsin.trackShipment(shipment.tracking_number, `NG-${shipment.order_id}`)
  if (!tracking.success) throw new Error(tracking.statusDescription)
  const status = shipmentStatuses[tracking.status]
  if (!status) return { changed: false, description: tracking.statusDescription }

  const eventDates = tracking.history
    .flatMap(event => {
      const date = kolayGelsinEventDate(event.date)
      return date ? [{ status: event.status, date }] : []
    })
    .sort((left, right) => left.date.localeCompare(right.date))
  const statusDate = eventDates.filter(event => event.status === tracking.status).at(-1)?.date
    || kolayGelsinEventDate(tracking.updatedAt ?? '')
  const shippedAt = eventDates.find(event => ['in_transit', 'out_for_delivery'].includes(event.status))?.date
  const { data, error } = await service.rpc('sync_kolay_gelsin_shipment', {
    p_shipment_id: shipment.id,
    p_tracking_number: shipment.tracking_number,
    p_status: status,
    p_event_at: statusDate,
    p_shipped_at: shippedAt ?? null,
    p_description: tracking.statusDescription,
  })
  if (error) throw new Error(error.message)
  return { changed: data === true, description: tracking.statusDescription }
}
