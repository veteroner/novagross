'use server'

import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { generateReturnShipment, syncKolayGelsinReturnShipment } from '@novagross/cargo'
import { requireSeller, roleAtLeast } from '@/lib/auth/requireSeller'
import { createServiceRoleClient } from '@/lib/supabase/service'
import { refundReturnRequest } from '@/lib/iyzico/refund-return'

export type ReturnDecision = 'approve' | 'reject'

/**
 * Satıcı iade talebini onaylar / reddeder.
 * Yetki DB'de: approve/reject_return_request RPC'leri mağaza 'manager'+ üyesine izin verir.
 * Onayda iade kargosu (best-effort) üretilir; müşteriye e-posta kuyruğa atılır.
 * Para iadesi (iyzico) admin tarafında yapılır.
 */
async function decideReturnImpl(
  requestId: string,
  decision: ReturnDecision,
  note?: string
): Promise<{ ok: true; shipmentError?: string | null }> {
  const { supabase, userId, storeId, role } = await requireSeller('/talepler?tab=iadeler')

  if (!roleAtLeast(role, 'manager')) {
    throw new Error('İade kararını yalnızca mağaza sahibi veya yöneticisi verebilir.')
  }

  // Talep bu mağazaya mı ait? (RLS: satıcı kendi mağazasının taleplerini görebilir)
  const { data: rr } = await (supabase as any)
    .from('return_requests')
    .select('id, store_id, status')
    .eq('id', requestId)
    .maybeSingle()
  if (!rr || rr.store_id !== storeId) throw new Error('İade talebi bulunamadı.')
  if (rr.status !== 'pending') throw new Error('Bu talep zaten sonuçlandırılmış.')

  const trimmed = (note ?? '').trim()

  if (decision === 'approve') {
    const { error } = await (supabase as any).rpc('approve_return_request', {
      p_request_id: requestId,
      p_admin_id: userId,
      p_admin_note: trimmed || null,
    })
    if (error) throw new Error(error.message)
  } else {
    if (trimmed.length < 5) throw new Error('Red gerekçesi en az 5 karakter olmalı.')
    const { error } = await (supabase as any).rpc('reject_return_request', {
      p_request_id: requestId,
      p_admin_id: userId,
      p_rejection_reason: trimmed,
    })
    if (error) throw new Error(error.message)
  }

  const service = createServiceRoleClient()
  let shipmentError: string | null = null

  if (decision === 'approve') {
    await generateReturnShipment(service, requestId)
    const { data: after } = await (service as any)
      .from('return_requests')
      .select('return_shipment_error')
      .eq('id', requestId)
      .maybeSingle()
    shipmentError = after?.return_shipment_error ?? null
  }

  // Müşteriye e-posta (best-effort)
  try {
    const { data: request } = await (service as any)
      .from('return_requests')
      .select('user_id, quantity, refund_amount, orders ( order_number ), order_items ( name )')
      .eq('id', requestId)
      .single()
    const { data: customer } = await (service as any)
      .from('profiles')
      .select('email, first_name')
      .eq('id', request?.user_id)
      .single()

    if (customer?.email && request) {
      const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://novagross.com'
      const orderNumber = request.orders?.order_number ?? ''
      await (service as any).from('email_queue').insert({
        recipient: customer.email,
        template: decision === 'approve' ? 'returns/approved' : 'returns/rejected',
        subject:
          decision === 'approve'
            ? `Novagross | İadeniz onaylandı - #${orderNumber}`
            : `Novagross | İade talebiniz reddedildi - #${orderNumber}`,
        data: {
          orderNumber,
          customerName: customer.first_name || 'Müşterimiz',
          productName: request.order_items?.name,
          quantity: request.quantity,
          refundAmount: request.refund_amount,
          myReturnsUrl: `${siteUrl}/hesabim/iadelerim`,
          adminNote: decision === 'approve' ? trimmed || undefined : undefined,
          rejectionReason: decision === 'reject' ? trimmed : undefined,
        },
        priority: 'medium',
        scheduled_at: new Date().toISOString(),
        status: 'pending',
      })
    }
  } catch (e) {
    console.warn('[decideReturn] email failed', e)
  }

  revalidatePath('/talepler')
  return { ok: true, shipmentError }
}

async function loadStoreReturn(requestId: string) {
  const { supabase, storeId, role } = await requireSeller('/talepler?tab=iadeler')
  if (!roleAtLeast(role, 'manager')) {
    throw new Error('Bu işlemi yalnızca mağaza sahibi veya yöneticisi yapabilir.')
  }
  const { data: rr } = await (supabase as any)
    .from('return_requests')
    .select('id, store_id, status, return_carrier_code, return_tracking_number, return_delivered_at')
    .eq('id', requestId)
    .maybeSingle()
  if (!rr || rr.store_id !== storeId) throw new Error('İade talebi bulunamadı.')
  return rr as {
    id: string
    store_id: string
    status: string
    return_carrier_code: string | null
    return_tracking_number: string | null
    return_delivered_at: string | null
  }
}

/** İade kargosunun durumunu kargo firmasından anlık sorgular ve kaydeder. */
async function refreshReturnShipmentImpl(
  requestId: string
): Promise<{ delivered: boolean; description: string }> {
  const rr = await loadStoreReturn(requestId)
  if (rr.status !== 'approved') throw new Error('Bu iade artık takip edilmiyor.')
  if (!rr.return_tracking_number) throw new Error('İade kargo kodu henüz oluşmadı.')
  if (rr.return_carrier_code !== 'kolaygelsin') {
    throw new Error('Bu kargo firması için anlık takip desteklenmiyor; Novagross ekibi takip ediyor.')
  }
  const service = createServiceRoleClient()
  const result = await syncKolayGelsinReturnShipment(service, {
    id: rr.id,
    return_tracking_number: rr.return_tracking_number,
  })
  revalidatePath('/talepler')
  return { delivered: result.status === 'delivered', description: result.description }
}

/**
 * Satıcı iade ürününü teslim aldığını onaylar → iyzico ile müşteriye para iadesi.
 * Yalnız iade kargosu mağazaya teslim edildiyse (return_delivered_at) yapılabilir.
 */
async function completeReturnRefundImpl(
  requestId: string
): Promise<{ ok: true; amount: number; alreadyRefunded?: boolean }> {
  const rr = await loadStoreReturn(requestId)
  if (rr.status === 'refunded') return { ok: true, amount: 0, alreadyRefunded: true }
  if (rr.status !== 'approved') throw new Error('Bu iade para iadesine uygun değil.')
  if (!rr.return_delivered_at) {
    throw new Error('İade kargosu henüz mağazanıza teslim edilmedi. Teslimden sonra onaylayabilirsiniz.')
  }

  const h = headers()
  const ip = h.get('x-forwarded-for')?.split(',')[0]?.trim() || h.get('x-real-ip') || '127.0.0.1'
  const service = createServiceRoleClient()
  const result = await refundReturnRequest(service, requestId, ip)

  if (!result.alreadyRefunded) {
    try {
      const { data: request } = await (service as any)
        .from('return_requests')
        .select('user_id, quantity, refund_amount, orders ( order_number ), order_items ( name )')
        .eq('id', requestId)
        .single()
      const { data: customer } = await (service as any)
        .from('profiles')
        .select('email, first_name')
        .eq('id', request?.user_id)
        .single()
      if (customer?.email && request) {
        const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://novagross.com'
        const orderNumber = request.orders?.order_number ?? ''
        await (service as any).from('email_queue').insert({
          recipient: customer.email,
          template: 'returns/refunded',
          subject: `Novagross | Para iadesi tamamlandı - #${orderNumber}`,
          data: {
            orderNumber,
            customerName: customer.first_name || 'Müşterimiz',
            productName: request.order_items?.name,
            quantity: request.quantity,
            refundAmount: request.refund_amount,
            myReturnsUrl: `${siteUrl}/hesabim/iadelerim`,
          },
          priority: 'medium',
          scheduled_at: new Date().toISOString(),
          status: 'pending',
        })
      }
    } catch (e) {
      console.warn('[completeReturnRefund] email failed', e)
    }
  }

  revalidatePath('/talepler')
  return { ok: true, amount: result.amount, alreadyRefunded: result.alreadyRefunded }
}

// Next.js production'da server action'dan fırlatılan hata mesajını gizler;
// kullanıcı gerçek sebebi görsün diye hatalar değer olarak döndürülür.
type ActionResult<T> = ({ ok: true } & T) | { ok: false; error: string }

async function asResult<T>(run: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, ...(await run()) } as ActionResult<T>
  } catch (e: any) {
    console.error('[talepler action]', e)
    return { ok: false, error: e?.message || 'İşlem başarısız.' }
  }
}

export async function decideReturn(requestId: string, decision: ReturnDecision, note?: string) {
  return asResult(() => decideReturnImpl(requestId, decision, note))
}

export async function refreshReturnShipment(requestId: string) {
  return asResult(() => refreshReturnShipmentImpl(requestId))
}

export async function completeReturnRefund(requestId: string) {
  return asResult(() => completeReturnRefundImpl(requestId))
}
