import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle, Badge, Button } from '@novagross/ui'
import { formatPrice, formatDate, safeExternalUrl } from '@novagross/utils'
import { ArrowLeft, Truck, Package, CheckCircle, MapPin, FileText, Download } from 'lucide-react'
import { redirect, notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { CopyTrackingButton } from '@/components/order/copy-tracking-button'
import { ClaimButton } from './claim-button'
import { fullAddressLine } from '@novagross/cargo/address'

const statusSteps = [
  { status: 'confirmed', label: 'Onaylandı', icon: CheckCircle },
  { status: 'processing', label: 'Hazırlanıyor', icon: Package },
  { status: 'shipped', label: 'Kargoda', icon: Truck },
  { status: 'delivered', label: 'Teslim Edildi', icon: MapPin },
]

type AddressLike = {
  first_name?: string
  last_name?: string
  phone?: string
  full_address?: string
  address_line1?: string
  address?: string
  district?: string
  city?: string
  postal_code?: string
}

function asAddressLike(value: unknown): AddressLike {
  if (!value || typeof value !== 'object') return {}
  return value as AddressLike
}

export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }> | { id: string }
}) {
  const { id } = await (params as any)
  const supabase = await createClient()
  const { data: auth } = await supabase.auth.getUser()
  const user = auth.user

  if (!user) {
    redirect('/giris')
  }

  const { data: order, error } = await supabase
    .from('orders')
    .select(`
      *,
      shipment:order_shipments(
        tracking_number,
        tracking_url,
        shipped_at,
        carrier:shipping_carriers(
          name,
          code
        )
      )
    `)
    .eq('id', id)
    .eq('user_id', user.id)
    .single()

  if (error || !order) {
    notFound()
  }

  const { data: items } = await supabase
    .from('order_items')
    .select(`
      id,
      name,
      quantity,
      price,
      total,
      product_id,
      products:product_id (
        id,
        slug,
        product_images (
          url
        )
      )
    `)
    .eq('order_id', order.id)
    .order('created_at')

  // Already-opened claims for these order items
  const itemIds = (items ?? []).map((i: any) => i.id)
  const { data: existingClaims } =
    itemIds.length > 0
      ? await (supabase as any)
          .from('customer_claims')
          .select('id, status, claim_type, order_item_id')
          .in('order_item_id', itemIds)
      : { data: [] }
  const claimByItem = new Map<string, any>()
  for (const c of existingClaims ?? []) {
    if (!claimByItem.has(c.order_item_id)) claimByItem.set(c.order_item_id, c)
  }

  // Show claim button only after a sensible state (shipped or delivered)
  const claimsAllowed = ['shipped', 'delivered'].includes(order.status ?? '')

  const returnsAllowed = order.status === 'delivered'
    && Boolean(order.delivered_at)
    && Boolean(order.return_deadline && Date.parse(order.return_deadline) > Date.now())
  const { data: returns } = await (supabase as any).from('return_requests')
    .select('order_item_id').eq('order_id', order.id).in('status', ['pending', 'approved', 'refunded'])
  const returnedItems = new Set((returns ?? []).map((request: { order_item_id: string }) => request.order_item_id))

  // Faturalar: sipariş birden fazla mağazadan ürün içerebilir, her mağaza
  // kendi kalemleri için ayrı fatura yükler (order_id, store_id anahtarı).
  const { data: storeRows } = await supabase
    .from('order_items')
    .select('store_id, store:store_id(id, store_name)')
    .eq('order_id', order.id)

  const storesById = new Map<string, { id: string; store_name: string }>()
  for (const row of storeRows ?? []) {
    const s = Array.isArray((row as any).store) ? (row as any).store[0] : (row as any).store
    if (s?.id && !storesById.has(s.id)) storesById.set(s.id, s)
  }

  // RLS ("Customer views own order invoices") kendi siparişine kısıtlar
  const { data: invoiceRows } = await (supabase as any)
    .from('order_invoices')
    .select('id, store_id, uploaded_at')
    .eq('order_id', order.id)

  const invoiceByStore = new Map<string, any>()
  for (const inv of invoiceRows ?? []) invoiceByStore.set(inv.store_id, inv)

  const showInvoices = ['shipped', 'delivered'].includes(order.status ?? '') && storesById.size > 0

  const shippingAddress = asAddressLike(order.shipping_address)
  const currentStatusIndex = statusSteps.findIndex((s) => s.status === order.status)

  const { data: contract } = await (supabase as any).from('user_agreements').select('id').eq('order_id', id).eq('user_id', user.id).eq('agreement_type', 'mesafeli_satis').not('metadata->>document_text', 'is', null).limit(1).maybeSingle()

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Button asChild variant="ghost" size="icon">
          <Link href="/hesabim/siparislerim">
            <ArrowLeft className="h-5 w-5" />
          </Link>
        </Button>
        <div>
          <h2 className="text-xl font-bold">Sipariş #{order.order_number}</h2>
          {contract && <a href={`/api/orders/${id}/documents`} className="mt-2 inline-flex items-center gap-2 text-sm underline"><Download className="h-4 w-4"/>Sözleşme ve Ön Bilgilendirmeyi İndir</a>}
          <p className="text-sm text-muted-foreground">
            {order.created_at ? formatDate(order.created_at) : 'Tarih belirtilmemiş'}
          </p>
        </div>
      </div>

      {/* Order Status */}
      <Card>
        <CardHeader>
          <CardTitle>Sipariş Durumu</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between">
            {statusSteps.map((step, index) => (
              <div key={step.status} className="flex flex-col items-center flex-1">
                <div
                  className={`w-10 h-10 rounded-full flex items-center justify-center ${
                    index <= currentStatusIndex
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted text-muted-foreground'
                  }`}
                >
                  <step.icon className="h-5 w-5" />
                </div>
                <span className={`text-sm mt-2 ${index <= currentStatusIndex ? 'font-medium' : 'text-muted-foreground'}`}>
                  {step.label}
                </span>
                {index < statusSteps.length - 1 && (
                  <div
                    className={`hidden md:block absolute h-1 w-full top-5 left-1/2 ${
                      index < currentStatusIndex ? 'bg-primary' : 'bg-muted'
                    }`}
                    style={{ width: 'calc(100% - 40px)' }}
                  />
                )}
              </div>
            ))}
          </div>

          {order.shipment && Array.isArray(order.shipment) && order.shipment[0]?.tracking_number && (
            <div className="mt-6 p-4 bg-muted rounded-lg">
              <p className="text-sm text-muted-foreground">Kargo Takip Numarası</p>
              <div className="flex items-center gap-2 mt-1">
                <p className="font-mono font-medium flex-1">{order.shipment[0].tracking_number}</p>
                <CopyTrackingButton trackingNumber={order.shipment[0].tracking_number} />
              </div>
              {(() => {
                const shipment = order.shipment[0]
                if (shipment.carrier?.code === 'kolaygelsin' && !shipment.shipped_at) {
                  return <p className="mt-1 text-sm text-muted-foreground">Kargo teslim alındığında takip bağlantısı açılır.</p>
                }
                const safeHref = safeExternalUrl(shipment.tracking_url)
                return safeHref ? (
                  <Button variant="link" className="p-0 h-auto mt-1" asChild>
                    <a href={safeHref} target="_blank" rel="noopener noreferrer">
                      Kargo Takip →
                    </a>
                  </Button>
                ) : (
                  <Button variant="link" className="p-0 h-auto mt-1" asChild>
                    <Link href={`/kargo-takip/${encodeURIComponent(shipment.tracking_number ?? '')}`}>Kargo Takip →</Link>
                  </Button>
                )
              })()}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Order Items */}
      <Card>
        <CardHeader>
          <CardTitle>Sipariş Ürünleri</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {(items ?? []).map((item: any) => {
              const product = item.products && !Array.isArray(item.products) ? item.products : null
              const images = product?.product_images
              const imageUrl = images && Array.isArray(images) && images[0]?.url

              const existingClaim = claimByItem.get(item.id) ?? null
              return (
                <div key={item.id} className="flex gap-4">
                  <div className="w-16 h-16 bg-muted rounded flex items-center justify-center shrink-0 overflow-hidden">
                    {imageUrl ? (
                      <img src={imageUrl} alt={item.name} className="w-full h-full object-cover" />
                    ) : (
                      <span className="text-2xl">📱</span>
                    )}
                  </div>
                  <div className="flex-1">
                    <h4 className="font-medium">{item.name}</h4>
                    <p className="text-sm text-muted-foreground">Adet: {item.quantity}</p>
                    {returnedItems.has(item.id) ? (
                      <Link className="mt-1 block text-sm underline" href="/hesabim/iadelerim">İade talebini görüntüle</Link>
                    ) : returnsAllowed ? (
                      <Link className="mt-1 block text-sm underline" href={`/hesabim/siparislerim/${order.id}/iade-talep-et/${item.id}`}>İade Talep Et</Link>
                    ) : null}
                    {(claimsAllowed || existingClaim) && (
                      <div className="mt-1">
                        <ClaimButton
                          orderId={order.id}
                          orderItemId={item.id}
                          existingClaim={existingClaim}
                        />
                      </div>
                    )}
                  </div>
                  <p className="font-medium">{formatPrice(item.total)}</p>
                </div>
              )
            })}
          </div>

          <div className="border-t mt-4 pt-4 space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Ara Toplam</span>
              <span>{formatPrice(order.subtotal)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Kargo</span>
              {order.shipping_cost === 0 || order.shipping_cost === null ? (
                <span className="text-green-600">Ücretsiz</span>
              ) : (
                <span>{formatPrice(order.shipping_cost)}</span>
              )}
            </div>
            <div className="flex justify-between font-bold text-lg border-t pt-2">
              <span>Toplam</span>
              <span>{formatPrice(order.total)}</span>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Faturalar */}
      {showInvoices && (
        <Card>
          <CardHeader>
            <CardTitle>Faturalar</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {Array.from(storesById.values()).map((store) => {
                const invoice = invoiceByStore.get(store.id)
                return (
                  <div key={store.id} className="flex items-center justify-between gap-3 p-3 bg-muted rounded-lg">
                    <div className="flex items-center gap-3">
                      <FileText className="h-5 w-5 text-muted-foreground shrink-0" />
                      <div>
                        <p className="font-medium">{store.store_name}</p>
                        {invoice ? (
                          <p className="text-xs text-muted-foreground">
                            {formatDate(invoice.uploaded_at)} tarihinde yüklendi
                          </p>
                        ) : (
                          <p className="text-xs text-muted-foreground">Satıcı henüz fatura yüklemedi</p>
                        )}
                      </div>
                    </div>
                    {invoice && (
                      <Button asChild size="sm" variant="outline">
                        <a href={`/api/invoices/${invoice.id}`}>
                          <Download className="h-4 w-4 mr-1" /> İndir
                        </a>
                      </Button>
                    )}
                  </div>
                )
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Shipping Address */}
      <Card>
        <CardHeader>
          <CardTitle>Teslimat Adresi</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="font-medium">
            {(shippingAddress.first_name || '').trim()} {(shippingAddress.last_name || '').trim()}
          </p>
          <p className="text-sm text-muted-foreground mt-1">
            {shippingAddress.phone || '—'}
          </p>
          <p className="text-sm mt-2">
            {fullAddressLine(shippingAddress as any) || shippingAddress.address || '—'}
          </p>
          <p className="text-sm">
            {shippingAddress.district || '—'}, {shippingAddress.city || '—'} {shippingAddress.postal_code || ''}
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
