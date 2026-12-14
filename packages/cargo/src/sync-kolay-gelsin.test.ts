import { test } from 'node:test'
import assert from 'node:assert/strict'
import { syncKolayGelsinReturnShipment } from './sync-kolay-gelsin'

test('İade kargosu mağazaya teslim edilince iade RPC’si delivered ile çağrılır', async (t) => {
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

  t.mock.method(globalThis, 'fetch', async (input: URL) => {
    if (input.pathname.endsWith('LoginAES')) return Response.json({ result: 'test-token-long-enough' })
    assert.ok(input.pathname.endsWith('TRACKDELIVERY'))
    assert.equal(input.searchParams.get('referenceNo'), 'IADE-req-1')
    return Response.json({
      result: {
        referenceNo: 'IADE-req-1',
        state: 111,
        stateText: 'Teslim Edildi',
        trackingNo: 262399881584,
        updateDate: '10.12.2026 14:05:00',
        statusHistories: [
          { statusId: 104, statusDate: '08.12.2026 10:00:00', description: 'Transferde' },
          { statusId: 111, statusDate: '10.12.2026 14:05:00', description: 'Teslim Edildi' },
        ],
      },
    })
  })

  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const service = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args })
      return { data: true, error: null }
    },
  }

  const result = await syncKolayGelsinReturnShipment(service, {
    id: 'req-1',
    return_tracking_number: '262399881584',
  })
  assert.equal(result.status, 'delivered')
  assert.equal(result.changed, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'sync_kolay_gelsin_return_shipment')
  assert.equal(calls[0].args.p_request_id, 'req-1')
  assert.equal(calls[0].args.p_status, 'delivered')
  assert.equal(calls[0].args.p_event_at, '2026-12-10T11:05:00.000Z')
  assert.equal(calls[0].args.p_shipped_at, '2026-12-08T07:00:00.000Z')
})
