import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pickDistrict, findMessage, redactedBody, loginToken, fitKolayGelsinLabel, KolayGelsinClient, kolayGelsinEventDate } from './kolay-gelsin'

test('pickDistrict: { cityId, districts[] } biçimi', () => {
  assert.deepEqual(
    pickDistrict({ cityId: 6, districts: [{ districtId: 222813, districtName: 'YENİMAHALLE' }] }, 'Yenimahalle'),
    { cityId: 6, districtId: 222813 },
  )
})

test('pickDistrict: düz dizi ve birden fazla ilçede ad eşleşmesi', () => {
  const rows = [
    { cityId: 34, districtId: 34245, districtName: 'KADIKÖY' },
    { cityId: 34, districtId: 3398015, districtName: 'SANCAKTEPE' },
  ]
  assert.deepEqual(pickDistrict(rows, 'sancaktepe'), { cityId: 34, districtId: 3398015 })
})

test('pickDistrict: belirsiz eşleşmede 0 döner (yanlış ilçeye iş emri açılmaz)', () => {
  const rows = [
    { cityId: 34, districtId: 1, districtName: 'A' },
    { cityId: 34, districtId: 2, districtName: 'B' },
  ]
  assert.deepEqual(pickDistrict(rows, 'C'), { cityId: 0, districtId: 0 })
  assert.deepEqual(pickDistrict(null, 'C'), { cityId: 0, districtId: 0 })
})

test('findMessage iç içe hata metnini bulur', () => {
  assert.equal(findMessage({ isSuccess: false, result: { message: 'Kullanıcı bulunamadı' } }), 'Kullanıcı bulunamadı')
  assert.equal(findMessage({ isSuccess: false, errors: ['Şifre hatalı'] }), 'Şifre hatalı')
  assert.equal(findMessage({ isSuccess: false }), '')
})

test('redactedBody token ve şifreyi maskeler', () => {
  const out = redactedBody('{"isSuccess":false,"accessToken":"abc.def","sifre":"x1","message":"hata"}')
  assert.ok(!out.includes('abc.def') && !out.includes('x1'))
  assert.ok(out.includes('"message":"hata"'))
})

test('loginToken: IsSuccessful=false yanıtındaki token bulunur', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.payload.signature'
  assert.equal(loginToken({ StatusCode: 200, IsSuccessful: false, Token: jwt }), jwt)
  assert.equal(loginToken({ IsSuccessful: false, Result: { Token: jwt } }), jwt)
  assert.equal(loginToken({ isSuccess: true, result: jwt }), jwt)
})

test('loginToken: hata metni veya boş token kabul edilmez', () => {
  assert.equal(loginToken({ IsSuccessful: false, Result: 'Kullanıcı adı veya şifre hatalı' }), '')
  assert.equal(loginToken({ IsSuccessful: false, Token: '' }), '')
  assert.equal(loginToken({ IsSuccessful: false, Token: 'kisa' }), '')
  assert.equal(loginToken(null), '')
})

test('fitKolayGelsinLabel: uzun referans barkodu metne binmeyecek şekilde daraltılır', () => {
  const ref = 'NG-007586A0-D78C-45FB-A090-1312609DC9AE'
  const zpl = `^XA^PW800^FO50,10,^BY2,2,^BC,62,N,N,N,A^FD${ref}^FS^FO520,10^A0,40,40^FDX^FS^XZ`
  const out = fitKolayGelsinLabel(zpl)
  assert.ok(out.includes(`^FO50,10,^BY1,2,^BC,62,N,N,N,A^FD${ref}^FS`))
  assert.ok(out.includes('^FO520,10^A0,40,40^FDX^FS'))
})

test('fitKolayGelsinLabel: sığan kısa referansa dokunmaz', () => {
  const zpl = '^XA^FO50,10,^BY2,2,^BC,62,N,N,N,A^FD2601734273^FS^XZ'
  assert.equal(fitKolayGelsinLabel(zpl), zpl)
})

test('Kolay Gelsin teslim saati Türkiye saatinden UTC’ye çevrilir', () => {
  assert.equal(kolayGelsinEventDate('28/11/2026 13:16:00'), '2026-11-28T10:16:00.000Z')
  assert.equal(kolayGelsinEventDate('2026-11-28T13:16:00+03:00'), '2026-11-28T10:16:00.000Z')
  assert.equal(kolayGelsinEventDate(''), null)
})

test('Kolay Gelsin takip numarasıyla sorgular, iade barkodunu aynı referansla geri alır', async (t) => {
  const saved = { ...process.env }
  Object.assign(process.env, {
    KOLAY_GELSIN_API_URL: 'https://apiintg.kolaygelsin.com',
    KOLAY_GELSIN_API_USERNAME: 'test',
    KOLAY_GELSIN_API_PASSWORD: 'test',
  })
  t.after(() => {
    for (const name of ['KOLAY_GELSIN_API_URL', 'KOLAY_GELSIN_API_USERNAME', 'KOLAY_GELSIN_API_PASSWORD']) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  })

  const dispatches: Array<Record<string, unknown>> = []
  const barcode = 'iVBORw0KGgoAAAAB'
  t.mock.method(globalThis, 'fetch', async (input: URL, options?: RequestInit) => {
    if (input.pathname.endsWith('LoginAES')) return Response.json({ result: 'test-token-long-enough' })
    if (input.pathname.endsWith('TRACKDELIVERY')) {
      assert.equal(input.searchParams.get('referenceNo'), 'NG-test')
      return Response.json({ result: { state: 111, trackingNo: 1234567, referenceNo: 'NG-test', updateDate: '28.11.2026 13:16:00' } })
    }
    if (input.pathname.endsWith('GetCityDistricts')) {
      return Response.json({ result: { cityId: 6, districtId: 123 } })
    }

    const body = JSON.parse(String(options?.body))
    if (input.pathname.endsWith('SETDELIVERY')) dispatches.push(body)
    else {
      assert.equal(input.pathname, '/api/Cargo/GETBARCODE')
      assert.equal(body.referenceNo, 'IADE-test')
    }
    return Response.json({ result: { trackingNumber: '7654321', barcode } })
  })

  const client = new KolayGelsinClient()
  const tracking = await client.trackShipment('1234567', 'NG-test')
  assert.equal(tracking.status, 'delivered')
  const address = {
    senderName: 'Müşteri', senderAddress: 'Örnek Mahalle', senderCity: 'Ankara',
    senderDistrict: 'Yenimahalle', senderPhone: '5551112233',
    receiverCity: 'Ankara', receiverDistrict: 'Sincan', receiverPhone: '3121112233',
  }
  const result = await client.createReturnShipment(address, 'IADE-test', async () => true)
  const recovered = await client.createReturnShipment(address, 'IADE-test', async () => false)
  assert.equal(result.barcode, barcode)
  assert.equal(recovered.trackingNumber, result.trackingNumber)
  assert.equal(dispatches.length, 1)
  assert.equal(dispatches[0].DeliveryType, 2)
  assert.equal(dispatches[0].ReferenceNo, 'IADE-test')
  assert.equal(dispatches[0].CollectionType, 0)
})

test('Kolay Gelsin takip: iş emri numarası farklıysa referansla bulunur, gerçek takip no döner', async (t) => {
  const saved = { ...process.env }
  Object.assign(process.env, {
    KOLAY_GELSIN_API_URL: 'https://apiintg.kolaygelsin.com',
    KOLAY_GELSIN_API_USERNAME: 'test',
    KOLAY_GELSIN_API_PASSWORD: 'test',
  })
  t.after(() => {
    for (const name of ['KOLAY_GELSIN_API_URL', 'KOLAY_GELSIN_API_USERNAME', 'KOLAY_GELSIN_API_PASSWORD']) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  })
  const queries: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: URL) => {
    if (input.pathname.endsWith('LoginAES')) return Response.json({ result: 'test-token-long-enough' })
    queries.push(input.search)
    assert.equal(input.searchParams.get('trackingNumber'), null)
    if (input.searchParams.get('trackingNo')) {
      assert.equal(input.searchParams.get('trackingNo'), '262399881584')
      return Response.json({ result: { state: 111, trackingNo: 269866551070, referenceNo: 'BASKA-REF' } })
    }
    assert.equal(input.searchParams.get('referenceNo'), 'IADE-abc')
    return Response.json({ result: { state: 111, trackingNo: 269866551070, referenceNo: 'IADE-abc', stateText: 'Teslim' } })
  })
  const tracking = await new KolayGelsinClient().trackShipment('262399881584', 'IADE-abc')
  assert.equal(tracking.status, 'delivered')
  assert.equal(tracking.trackingNumber, '269866551070')
  assert.equal(queries.length, 1)
  await assert.rejects(new KolayGelsinClient().trackShipment('262399881584'), /eşleşmedi/)
  assert.equal(queries.length, 2)
})

test('Kolay Gelsin takip: IsSuccessful=false ile dönen geçerli gönderi kaydı kabul edilir', async (t) => {
  const saved = { ...process.env }
  Object.assign(process.env, {
    KOLAY_GELSIN_API_URL: 'https://apiintg.kolaygelsin.com',
    KOLAY_GELSIN_API_USERNAME: 'test',
    KOLAY_GELSIN_API_PASSWORD: 'test',
  })
  t.after(() => {
    for (const name of ['KOLAY_GELSIN_API_URL', 'KOLAY_GELSIN_API_USERNAME', 'KOLAY_GELSIN_API_PASSWORD']) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  })
  let mode: 'record' | 'error' = 'record'
  t.mock.method(globalThis, 'fetch', async (input: URL) => {
    if (input.pathname.endsWith('LoginAES')) return Response.json({ result: 'test-token-long-enough' })
    if (mode === 'error') {
      return Response.json({ IsSuccessful: false, exceptionMessage: 'Kayıt bulunamadı', result: null })
    }
    return Response.json({
      IsSuccessful: false,
      exceptionMessage: '',
      result: { TrackingNo: 269866551070, ReferenceNo: 'IADE-abc', State: 111, StateText: 'Teslim Edildi', UpdateDate: '09/12/2026 13:18:18' },
    })
  })
  const tracking = await new KolayGelsinClient().trackShipment('262399881584', 'IADE-abc')
  assert.equal(tracking.status, 'delivered')
  assert.equal(tracking.trackingNumber, '269866551070')
  mode = 'error'
  await assert.rejects(new KolayGelsinClient().trackShipment('262399881584', 'IADE-abc'), /kabul etmedi/)
})
