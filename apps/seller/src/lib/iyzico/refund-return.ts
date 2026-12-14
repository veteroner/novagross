/**
 * Onaylanmış bir iade talebinin parasını iyzico üzerinden kartına iade eder.
 * Admin `/api/iyzico/refund` ile aynı akış: refund.create → mark_return_refunded.
 * `service` service-role Supabase client olmalı. Çağıran yetki kontrolünü yapar.
 *
 * Çift tıklamaya karşı: iyzico_refund_attempted_at son 5 dk içinde set edildiyse
 * ikinci deneme reddedilir (aynı kalem için iki kez para iadesi yapılmasın).
 */
export async function refundReturnRequest(
  service: any,
  requestId: string,
  ip: string
): Promise<{ alreadyRefunded?: boolean; amount: number; iyzicoPaymentId: string | null }> {
  const { data: req, error } = await service
    .from('return_requests')
    .select('id, status, refund_amount, order_items ( iyzico_payment_transaction_id )')
    .eq('id', requestId)
    .maybeSingle()
  if (error || !req) throw new Error('İade talebi bulunamadı.')
  if (req.status === 'refunded') {
    return { alreadyRefunded: true, amount: Number(req.refund_amount), iyzicoPaymentId: null }
  }
  if (req.status !== 'approved') throw new Error('Para iadesi için talep onaylanmış olmalı.')

  const paymentTransactionId = req.order_items?.iyzico_payment_transaction_id
  if (!paymentTransactionId) {
    throw new Error('Bu ürün için iyzico ödeme kaydı yok. Para iadesini Novagross destek ekibi yapacak.')
  }
  const refundAmount = Number(req.refund_amount)
  if (!refundAmount || refundAmount <= 0) throw new Error('Geçersiz iade tutarı.')

  const apiKey = process.env.IYZICO_API_KEY
  const secretKey = process.env.IYZICO_SECRET_KEY
  const baseUrl = process.env.IYZICO_BASE_URL || 'https://api.iyzipay.com'
  if (!apiKey || !secretKey) throw new Error('Ödeme sağlayıcı yapılandırması eksik.')

  const now = new Date()
  const staleBefore = new Date(now.getTime() - 5 * 60 * 1000).toISOString()
  const { data: claimed, error: claimError } = await service
    .from('return_requests')
    .update({ iyzico_refund_attempted_at: now.toISOString() })
    .eq('id', requestId)
    .eq('status', 'approved')
    .or(`iyzico_refund_attempted_at.is.null,iyzico_refund_attempted_at.lt.${staleBefore}`)
    .select('id')
    .maybeSingle()
  if (claimError) throw new Error(claimError.message)
  if (!claimed) throw new Error('Bu iade için para iadesi zaten işleniyor. Birkaç dakika sonra tekrar kontrol edin.')

  const IyzipayModule: any = await import(/* webpackIgnore: true */ 'iyzipay')
  const Iyzipay = IyzipayModule?.default || IyzipayModule
  const iyzipay = new Iyzipay({ apiKey, secretKey, uri: baseUrl })

  const result: any = await new Promise((resolve, reject) => {
    iyzipay.refund.create(
      {
        locale: 'tr',
        conversationId: `refund_${requestId.slice(0, 8)}_${Date.now()}`,
        paymentTransactionId,
        price: refundAmount.toFixed(2),
        currency: 'TRY',
        ip,
      },
      (err: any, res: any) => (err ? reject(err) : resolve(res))
    )
  })

  if (result?.status !== 'success') {
    console.error('[seller refund] iyzico failed', {
      requestId,
      errorCode: result?.errorCode,
      errorMessage: result?.errorMessage,
    })
    await service
      .from('return_requests')
      .update({
        iyzico_refund_error_code: result?.errorCode || 'unknown',
        iyzico_refund_error_message: result?.errorMessage || 'iyzico hata mesajı dönmedi',
        iyzico_refund_attempted_at: null,
      })
      .eq('id', requestId)
    throw new Error(`Para iadesi yapılamadı: ${result?.errorMessage || 'iyzico hatası'}`)
  }

  const iyzicoPaymentId = result.paymentId || result.payment_id || null
  const { error: rpcError } = await service.rpc('mark_return_refunded', {
    p_request_id: requestId,
    p_iyzico_refund_id: iyzicoPaymentId,
  })
  if (rpcError) {
    console.error('[seller refund] iyzico OK but DB mark failed', rpcError)
    throw new Error('Para iadesi yapıldı ancak kayıt güncellenemedi. Lütfen destek ile iletişime geçin.')
  }
  await service
    .from('return_requests')
    .update({
      iyzico_refund_payment_id: iyzicoPaymentId,
      iyzico_refund_error_code: null,
      iyzico_refund_error_message: null,
    })
    .eq('id', requestId)

  return { amount: refundAmount, iyzicoPaymentId }
}
